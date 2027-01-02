import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { authenticateRequest } from '../_shared/auth.ts';
import { checkGlobalUserLimit } from '../_shared/rateLimit.ts';
import { getStripeSecretKey, stripeRequest } from '../_shared/stripe.ts';

/**
 * POST /delete-account
 *
 * Deletes the requesting user's account, as Apple requires under
 * Guideline 5.1.1(v): account deletion must be available in the app, not
 * only by contacting support. No body is needed; the caller is the user
 * from the Authorization header.
 *
 * What happens, in order:
 *
 * 1. The profile row is read first (email + Stripe Connect account id),
 *    because it disappears with the auth user in the next step.
 * 2. The auth user is deleted via the admin API. Existing foreign keys
 *    cascade the personal data with it:
 *      - profiles (name, email, push token, Stripe account id, ratings)
 *      - campus_verifications (school email verification)
 *      - order_messages the user sent (their chat lines leave the other
 *        party's chat; the order itself survives, see below)
 *      - order_reports the user filed (reports filed AGAINST them by the
 *        other party survive — the reporter is the other party)
 *    Auth-internal rows (identities, sessions, MFA) cascade the same way.
 * 3. Best-effort cleanup of rows the cascade does not cover. A failure
 *    here is logged but never fails the deletion — the account itself is
 *    already gone, and every leftover is an orphan that expires or is
 *    invisible without the user.
 * 4. The Stripe Connect account is deactivated best-effort (see below).
 *
 * Per-table decisions for rows that reference the user WITHOUT a foreign
 * key (nothing cascades; the function handles each one deliberately):
 *
 * - orders: KEPT. The other party's order history and payout records
 *   must survive — deleting an order would erase the other side's
 *   receipt and, for a walker, their payout. The rows keep the deleted
 *   user's id as a dangling uuid (no FK), and the app never looks up a
 *   profile for the other party, so history still renders. PII on
 *   terminal (delivered/cancelled) orders is anonymized instead:
 *   pickup_name, dropoff_instructions and review_comment are nulled.
 *   Active orders keep those fields — the other party still needs them
 *   to finish the delivery (e.g. the pickup name claims the bag).
 * - orders in status awaiting_payment where the user is the requester:
 *   CANCELLED. No money has moved (payment happens before pending_match),
 *   so no refund is involved, and an unpaid order for a deleted account
 *   could never be paid. The status trigger allows awaiting_payment ->
 *   cancelled.
 * - Paid or active orders are NOT cancelled or refunded here. A matched
 *   order completes normally for the other party (the walker still gets
 *   paid — payout-walker reads the walker's profile, not the requester's),
 *   and a matched order whose walker deleted their account is released
 *   by the existing sweeper check-in flow. The profile UI warns the user
 *   to cancel active paid orders first if they want a refund.
 * - active_walks: DELETED. A deleted walker is not walking; their live
 *   location session ends with the account.
 * - walker_ratings: KEPT, comments anonymized. Stars stay so the rated
 *   walker's rating_avg / rating_count (maintained by an INSERT-only
 *   trigger) does not go stale; comments the deleted user wrote as
 *   requester are nulled. Ratings the user received as a walker are the
 *   other party's review of them and are kept as-is.
 * - email_code_rate_limits: DELETED for the user's email (keyed by email
 *   text, not user id).
 * - blocked_users: DELETED in both directions. A deleted user's blocks
 *   die with them, and blocks of them are moot.
 * - delivery_pin_attempts: nothing to do. Rows are keyed by order_id
 *   only, with no user column — transient per-order counters, not PII.
 *
 * Stripe Connect: payout-walker reads stripe_account_id from profiles,
 * so once the profile row is gone no new payout can ever be issued to
 * the deleted user's Connect account — the payout path is dead. The
 * Connect account object itself lives at Stripe; this function attempts
 * DELETE /v1/accounts/{id} best-effort. Stripe may refuse (e.g. pending
 * payouts), in which case the account stays at Stripe but Hoppr can no
 * longer reach it. The outcome is reported as `stripe_connect` and is
 * never a reason to fail the deletion.
 *
 * Returns: { deleted: true, stripe_connect: 'deleted' | 'none' | 'failed' | 'not_configured' }
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const auth = await authenticateRequest(req);
    if (!auth.ok) return auth.response;
    const { user, supabaseUrl, serviceRoleKey } = auth.auth;

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const globalLimit = await checkGlobalUserLimit(admin, user.id);
    if (!globalLimit.allowed) {
      return jsonResponse({ error: 'Too many requests. Try again in a few minutes.' }, 429);
    }

    // 1. Read what the cascade is about to take away.
    const { data: profile } = await admin
      .from('profiles')
      .select('email, stripe_account_id')
      .eq('id', user.id)
      .maybeSingle();
    const profileRow = profile as { email?: string | null; stripe_account_id?: string | null } | null;
    const email = profileRow?.email ?? user.email ?? null;
    const stripeAccountId = profileRow?.stripe_account_id ?? null;

    // 2. Delete the auth user. Profiles, campus verifications, sent
    // messages and filed reports cascade with it (see header comment).
    const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
    if (deleteError) {
      console.error('delete-account auth delete failed', deleteError);
      return jsonResponse({ error: 'Could not delete your account.' }, 500);
    }

    // 3. Best-effort cleanup of rows the cascade does not cover.
    async function bestEffort(
      label: string,
      work: () => Promise<{ error: unknown }>,
    ): Promise<void> {
      const { error } = await work();
      if (error) {
        console.error(`delete-account ${label} failed`, error);
      }
    }

    // Unpaid orders for a deleted account can never be paid: cancel them.
    await bestEffort('cancel unpaid orders', () =>
      admin
        .from('orders')
        .update({ status: 'cancelled' })
        .eq('requester_id', user.id)
        .eq('status', 'awaiting_payment'),
    );

    // Anonymize PII on finished orders; active orders keep the fields
    // the other party needs to complete the delivery.
    await bestEffort('anonymize finished orders', () =>
      admin
        .from('orders')
        .update({
          pickup_name: null,
          dropoff_instructions: null,
          review_comment: null,
        })
        .eq('requester_id', user.id)
        .in('status', ['delivered', 'cancelled']),
    );

    await bestEffort('delete active walks', () =>
      admin.from('active_walks').delete().eq('walker_id', user.id),
    );

    await bestEffort('delete blocks', () =>
      admin
        .from('blocked_users')
        .delete()
        .or(`blocker_id.eq.${user.id},blocked_id.eq.${user.id}`),
    );

    if (email) {
      await bestEffort('delete rate limits', () =>
        admin.from('email_code_rate_limits').delete().eq('email', email),
      );
    }

    // Keep stars (the aggregates stay correct) but remove the words.
    await bestEffort('anonymize rating comments', () =>
      admin
        .from('walker_ratings')
        .update({ comment: null })
        .eq('requester_id', user.id),
    );

    // 4. Stripe Connect, best-effort. The payout path is already dead:
    // payout-walker reads stripe_account_id from profiles, and that row
    // is gone. This only tries to close the Connect account at Stripe.
    let stripeConnect: 'deleted' | 'none' | 'failed' | 'not_configured' = 'none';
    if (stripeAccountId) {
      const secretKey = getStripeSecretKey();
      if (!secretKey) {
        stripeConnect = 'not_configured';
      } else {
        const res = await stripeRequest(secretKey, `/v1/accounts/${stripeAccountId}`, 'DELETE');
        stripeConnect = res.ok ? 'deleted' : 'failed';
        if (!res.ok) {
          console.error('delete-account stripe deactivation failed', res.message);
        }
      }
    }

    return jsonResponse({ deleted: true, stripe_connect: stripeConnect });
  } catch (err) {
    console.error('delete-account error', err);
    return jsonResponse({ error: 'Unexpected error deleting your account.' }, 500);
  }
});
