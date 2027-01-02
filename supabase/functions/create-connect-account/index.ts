import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { authenticateRequest } from '../_shared/auth.ts';
import { checkGlobalUserLimit } from '../_shared/rateLimit.ts';
import { getStripeSecretKey, stripeRequest } from '../_shared/stripe.ts';

const DEFAULT_RETURN_URL = 'campusdelivery://profile?connect=return';
const DEFAULT_REFRESH_URL = 'campusdelivery://profile?connect=refresh';

/**
 * POST /create-connect-account
 *
 * Sets a walker up to receive payouts through Stripe Connect (Express).
 * Creates an Express connected account on first call, stores its id on the
 * caller's profile (`stripe_account_id`), and returns a Stripe-hosted
 * onboarding link the app opens in the browser. Calling again for a walker
 * who already has an account reuses that account and returns a fresh link.
 *
 * The walker completes identity verification and bank details on Stripe's
 * hosted page; Hoppr never sees or stores that information.
 *
 * Body (all optional): { return_url, refresh_url } — deep links Stripe
 * sends the walker back to. Defaults come from STRIPE_CONNECT_RETURN_URL /
 * STRIPE_CONNECT_REFRESH_URL env vars, then the campusdelivery:// links.
 *
 * Returns: { account_id, onboarding_url, onboarding_complete }
 * `onboarding_complete` is true once Stripe reports payouts enabled.
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const auth = await authenticateRequest(req);
    if (!auth.ok) return auth.response;
    const { user, supabaseUrl, serviceRoleKey } = auth.auth;

    const secretKey = getStripeSecretKey();
    if (!secretKey) {
      return jsonResponse({ error: 'Stripe is not configured on the server.' }, 500);
    }

    const body = (await req.json().catch(() => null)) as {
      return_url?: string;
      refresh_url?: string;
    } | null;
    const returnUrl =
      body?.return_url?.trim() ||
      Deno.env.get('STRIPE_CONNECT_RETURN_URL') ||
      DEFAULT_RETURN_URL;
    const refreshUrl =
      body?.refresh_url?.trim() ||
      Deno.env.get('STRIPE_CONNECT_REFRESH_URL') ||
      DEFAULT_REFRESH_URL;

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const globalLimit = await checkGlobalUserLimit(admin, user.id);
    if (!globalLimit.allowed) {
      return jsonResponse({ error: 'Too many requests. Try again in a few minutes.' }, 429);
    }
    const { data: profile, error: profileError } = await admin
      .from('profiles')
      .select('id, email, stripe_account_id, stripe_onboarding_complete')
      .eq('id', user.id)
      .maybeSingle();

    if (profileError) {
      console.error('create-connect-account profile lookup failed', profileError);
      return jsonResponse({ error: 'Could not load your profile.' }, 500);
    }
    if (!profile) {
      return jsonResponse({ error: 'Complete your profile first.' }, 404);
    }

    let accountId =
      typeof profile.stripe_account_id === 'string' ? profile.stripe_account_id : '';

    if (!accountId) {
      const created = await stripeRequest(secretKey, '/v1/accounts', 'POST', {
        type: 'express',
        country: 'US',
        email: user.email ?? String(profile.email ?? ''),
        business_type: 'individual',
        'capabilities[transfers][requested]': 'true',
        'metadata[user_id]': user.id,
      });
      if (!created.ok) {
        console.error('create-connect-account stripe create failed', created);
        return jsonResponse({ error: 'Could not create a payout account. Try again.' }, 502);
      }
      accountId = String(created.json.id ?? '');
      if (!accountId) {
        console.error('create-connect-account stripe returned no account', created.json);
        return jsonResponse({ error: 'Could not create a payout account. Try again.' }, 502);
      }

      const { error: saveError } = await admin
        .from('profiles')
        .update({ stripe_account_id: accountId })
        .eq('id', user.id);
      if (saveError) {
        console.error('create-connect-account profile save failed', saveError);
        return jsonResponse({ error: 'Could not save your payout account. Try again.' }, 500);
      }
    }

    // Check whether onboarding is already done, so the app can show the
    // right state without sending the walker through onboarding again.
    const account = await stripeRequest(secretKey, `/v1/accounts/${accountId}`, 'GET');
    const payoutsEnabled =
      account.ok && (account.json.payouts_enabled as boolean | undefined) === true;
    const detailsSubmitted =
      account.ok && (account.json.details_submitted as boolean | undefined) === true;

    if (payoutsEnabled) {
      await admin
        .from('profiles')
        .update({ stripe_onboarding_complete: true })
        .eq('id', user.id);
      return jsonResponse({
        account_id: accountId,
        onboarding_url: null,
        onboarding_complete: true,
      });
    }

    const link = await stripeRequest(secretKey, '/v1/account_links', 'POST', {
      account: accountId,
      refresh_url: refreshUrl,
      return_url: returnUrl,
      type: detailsSubmitted ? 'account_update' : 'account_onboarding',
    });
    if (!link.ok) {
      console.error('create-connect-account account link failed', link);
      return jsonResponse({ error: 'Could not open payout setup. Try again.' }, 502);
    }

    return jsonResponse({
      account_id: accountId,
      onboarding_url: String(link.json.url ?? ''),
      onboarding_complete: false,
    });
  } catch (err) {
    console.error('create-connect-account error', err);
    return jsonResponse({ error: 'Unexpected error setting up payouts.' }, 500);
  }
});
