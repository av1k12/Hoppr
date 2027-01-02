import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { authenticateRequest } from '../_shared/auth.ts';
import { checkGlobalUserLimit } from '../_shared/rateLimit.ts';
import { getStripeSecretKey, stripeRequest } from '../_shared/stripe.ts';
import { sendExpoPushToUser } from '../_shared/push.ts';

/**
 * POST /fail-delivery
 *
 * The walker's "I can't complete this delivery" action and the "problem
 * at the restaurant" action. Only the matched walker may call it.
 *
 * DoorDash-style defaults (owner decisions, flagged in the launch report):
 *
 * - cant_complete from `matched`: the food never left the restaurant, so
 *   the order returns to the match pool (pending_match) for another
 *   walker, and the walker is recorded in declined_by. NO refund — the
 *   order is still fulfillable, and the requester can still cancel with
 *   a refund through the existing path.
 * - cant_complete from `picked_up` / `arrived`: the food is with the
 *   walker, so the walker is unassigned and the order is flagged for
 *   support review (flagged_for_support + support_flag). NO auto-refund
 *   post-pickup — that is a support decision, not an automatic one. The
 *   order keeps its status; the requester can cancel (no refund) or wait
 *   for support.
 * - restaurant_problem from `matched`: the restaurant cannot fulfil the
 *   order, so it is cancelled AND refunded automatically (the same
 *   Stripe refund path as refund-order, pre-pickup only, idempotent on
 *   stripe_refund_id). From picked_up / arrived the food is already out
 *   the door: 409, use cant_complete instead.
 *
 * The requester is always notified by push (server-side, so the walker
 * going offline cannot drop it).
 *
 * Body: { order_id, kind: 'cant_complete' | 'restaurant_problem',
 *         reason?: string }
 * Returns: { order_id, status, outcome: 'released_to_pool' |
 *   'flagged_for_support' | 'cancelled_and_refunded', refund_id? }
 */

type FailKind = 'cant_complete' | 'restaurant_problem';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const auth = await authenticateRequest(req);
    if (!auth.ok) return auth.response;
    const { user, supabaseUrl, serviceRoleKey } = auth.auth;

    const body = (await req.json().catch(() => null)) as {
      order_id?: string;
      kind?: string;
      reason?: string;
    } | null;
    const orderId = body?.order_id?.trim() ?? '';
    const kind = body?.kind?.trim() ?? '';
    const reason = body?.reason?.trim().slice(0, 280) ?? '';
    if (!orderId) {
      return jsonResponse({ error: 'order_id is required.' }, 400);
    }
    if (kind !== 'cant_complete' && kind !== 'restaurant_problem') {
      return jsonResponse(
        { error: "kind must be 'cant_complete' or 'restaurant_problem'." },
        400,
      );
    }
    const failKind = kind as FailKind;

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const globalLimit = await checkGlobalUserLimit(admin, user.id);
    if (!globalLimit.allowed) {
      return jsonResponse({ error: 'Too many requests. Try again in a few minutes.' }, 429);
    }
    const { data: order, error: orderError } = await admin
      .from('orders')
      .select(
        'id, requester_id, walker_id, status, payment_status, stripe_payment_intent_id, stripe_refund_id, declined_by',
      )
      .eq('id', orderId)
      .maybeSingle();

    if (orderError) {
      console.error('fail-delivery order lookup failed', orderError);
      return jsonResponse({ error: 'Could not load the order.' }, 500);
    }
    if (!order) {
      return jsonResponse({ error: 'Order not found.' }, 404);
    }
    if (order.walker_id !== user.id) {
      return jsonResponse(
        { error: 'Only the matched walker can report a problem with this delivery.' },
        403,
      );
    }

    const status = String(order.status ?? '');
    const priorDeclined: string[] = Array.isArray(order.declined_by)
      ? order.declined_by
      : [];
    const declined = priorDeclined.includes(user.id)
      ? priorDeclined
      : [...priorDeclined, user.id];

    // --- restaurant_problem: cancel + refund, pre-pickup only ---
    if (failKind === 'restaurant_problem') {
      if (status !== 'matched') {
        return jsonResponse(
          {
            error:
              status === 'picked_up' || status === 'arrived'
                ? "The food is already picked up. Use \"I can't complete this delivery\" instead — support will review it."
                : `Order is ${status} and has no restaurant problem to report.`,
          },
          409,
        );
      }

      // Same refund path as refund-order: idempotent on stripe_refund_id
      // plus a Stripe Idempotency-Key, full refund of the paid intent.
      let refundId: string | null = typeof order.stripe_refund_id === 'string'
        ? order.stripe_refund_id
        : null;
      if (!refundId && order.payment_status === 'paid' && order.stripe_payment_intent_id) {
        const secretKey = getStripeSecretKey();
        if (!secretKey) {
          return jsonResponse({ error: 'Stripe is not configured on the server.' }, 500);
        }
        const refund = await stripeRequest(
          secretKey,
          '/v1/refunds',
          'POST',
          {
            payment_intent: String(order.stripe_payment_intent_id),
            reason: 'requested_by_customer',
            'metadata[order_id]': order.id,
          },
          `hoppr-refund-${order.id}`,
        );
        if (!refund.ok) {
          console.error('fail-delivery stripe refund failed', refund);
          return jsonResponse({ error: 'Could not process the refund. Try again.' }, 502);
        }
        refundId = String(refund.json.id ?? '');
        if (!refundId) {
          console.error('fail-delivery stripe returned no refund', refund.json);
          return jsonResponse({ error: 'Could not process the refund. Try again.' }, 502);
        }
      }

      const { error: updateError } = await admin
        .from('orders')
        .update({
          status: 'cancelled',
          payment_status: refundId ? 'refunded' : order.payment_status,
          stripe_refund_id: refundId,
          flagged_for_support: true,
          support_flag: `restaurant_problem${reason ? `: ${reason}` : ''}`,
        })
        .eq('id', order.id)
        .eq('status', 'matched');
      if (updateError) {
        console.error('fail-delivery restaurant-problem update failed', updateError);
        return jsonResponse({ error: 'Could not cancel the order.' }, 500);
      }

      // The cancel trigger clears walker_id; notify the requester.
      await sendExpoPushToUser(
        admin,
        order.requester_id,
        'Restaurant problem — order refunded',
        `Your Hopper reported a problem at the restaurant${reason ? `: ${reason}` : ''}. The order was cancelled and your payment refunded in full.`,
        { order_id: order.id, type: 'restaurant_problem' },
      );
      return jsonResponse({
        order_id: order.id,
        status: 'cancelled',
        outcome: 'cancelled_and_refunded',
        refund_id: refundId,
      });
    }

    // --- cant_complete ---
    if (status === 'matched') {
      const { error: updateError } = await admin
        .from('orders')
        .update({
          status: 'pending_match',
          walker_id: null,
          matched_at: null,
          declined_by: declined,
        })
        .eq('id', order.id)
        .eq('status', 'matched');
      if (updateError) {
        console.error('fail-delivery release update failed', updateError);
        return jsonResponse({ error: 'Could not release the order.' }, 500);
      }
      await sendExpoPushToUser(
        admin,
        order.requester_id,
        'Looking for a new Hopper',
        "Your Hopper couldn't complete this delivery. We are pinging other nearby Hoppers now!",
        { order_id: order.id, type: 'walker_failed' },
      );
      return jsonResponse({
        order_id: order.id,
        status: 'pending_match',
        outcome: 'released_to_pool',
      });
    }

    if (status === 'picked_up' || status === 'arrived') {
      const { error: updateError } = await admin
        .from('orders')
        .update({
          walker_id: null,
          flagged_for_support: true,
          support_flag: `walker_cant_complete${reason ? `: ${reason}` : ''}`,
        })
        .eq('id', order.id)
        .eq('status', status);
      if (updateError) {
        console.error('fail-delivery flag update failed', updateError);
        return jsonResponse({ error: 'Could not flag the order for support.' }, 500);
      }
      await sendExpoPushToUser(
        admin,
        order.requester_id,
        'Delivery problem — flagged for support',
        "Your Hopper couldn't complete this delivery. We've flagged it for support review — no refund has been issued automatically.",
        { order_id: order.id, type: 'walker_failed' },
      );
      return jsonResponse({
        order_id: order.id,
        status,
        outcome: 'flagged_for_support',
      });
    }

    return jsonResponse(
      { error: `Order is ${status} and cannot be failed.` },
      409,
    );
  } catch (err) {
    console.error('fail-delivery error', err);
    return jsonResponse({ error: 'Unexpected error reporting the delivery problem.' }, 500);
  }
});
