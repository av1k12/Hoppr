import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { authenticateRequest } from '../_shared/auth.ts';
import { getStripeSecretKey, stripeRequest } from '../_shared/stripe.ts';
import { checkGlobalUserLimit } from '../_shared/rateLimit.ts';

/** Order statuses that can still be refunded (before the food is picked up). */
const REFUNDABLE_STATUSES = ['pending_match', 'matched'] as const;
/**
 * Stalled-walker exception (sweep-stale-orders): when the sweeper has
 * flagged the walker offline (walker_offline_at set), the requester may
 * cancel WITH a refund even after pickup — the walker is not moving and
 * the order is not progressing. Without the flag, picked_up / arrived
 * stays non-refundable.
 */
const STALLED_REFUNDABLE_STATUSES = ['picked_up', 'arrived'] as const;

/**
 * POST /refund-order
 *
 * Refunds a cancelled order's PaymentIntent in full. Only the requester can
 * call it, only for their own order, and only while the order is still in
 * `pending_match` or `matched` — once the walker has picked the food up,
 * the order is no longer refundable (the app says so at cancel time).
 * Exception: when the sweeper has flagged the walker offline
 * (walker_offline_at set), a picked_up / arrived order IS refundable —
 * the walker is not moving and the order is not progressing.
 *
 * The function also flips the order to `cancelled` when it is still in a
 * refundable status, so a single call both cancels and refunds. If the order
 * was already cancelled by the app first, the refund still goes through.
 *
 * Idempotent: if a refund already exists for the order, its id is returned
 * instead of creating a second refund (guarded by stripe_refund_id plus a
 * Stripe Idempotency-Key).
 *
 * Returns: { refund_id, amount_cents }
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
      order_id?: string;
    } | null;
    const orderId = body?.order_id?.trim() ?? '';
    if (!orderId) {
      return jsonResponse({ error: 'order_id is required.' }, 400);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const globalLimit = await checkGlobalUserLimit(admin, user.id);
    if (!globalLimit.allowed) {
      return jsonResponse({ error: 'Too many requests. Try again in a few minutes.' }, 429);
    }
    const { data: order, error: orderError } = await admin
      .from('orders')
      .select(
        'id, requester_id, status, payment_status, stripe_payment_intent_id, stripe_refund_id, base_delivery_fee, detour_fee, platform_fee, walker_offline_at',
      )
      .eq('id', orderId)
      .maybeSingle();

    if (orderError) {
      console.error('refund-order order lookup failed', orderError);
      return jsonResponse({ error: 'Could not load the order.' }, 500);
    }
    if (!order) {
      return jsonResponse({ error: 'Order not found.' }, 404);
    }
    if (order.requester_id !== user.id) {
      return jsonResponse({ error: 'This order belongs to someone else.' }, 403);
    }
    if (order.stripe_refund_id) {
      return jsonResponse({
        refund_id: order.stripe_refund_id,
        amount_cents: null,
        already_refunded: true,
      });
    }
    if (order.payment_status !== 'paid' || !order.stripe_payment_intent_id) {
      return jsonResponse({ error: 'This order has no completed payment to refund.' }, 409);
    }
    if (
      order.status !== 'cancelled' &&
      !(REFUNDABLE_STATUSES as readonly string[]).includes(order.status) &&
      !(
        order.walker_offline_at &&
        (STALLED_REFUNDABLE_STATUSES as readonly string[]).includes(order.status)
      )
    ) {
      return jsonResponse(
        { error: `An order that is ${order.status} can no longer be refunded.` },
        409,
      );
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
      console.error('refund-order stripe refund failed', refund);
      return jsonResponse({ error: 'Could not process the refund. Try again.' }, 502);
    }

    const refundId = String(refund.json.id ?? '');
    const refundedCents = Number(refund.json.amount ?? NaN);
    if (!refundId) {
      console.error('refund-order stripe returned no refund', refund.json);
      return jsonResponse({ error: 'Could not process the refund. Try again.' }, 502);
    }

    const { error: updateError } = await admin
      .from('orders')
      .update({
        payment_status: 'refunded',
        stripe_refund_id: refundId,
        // Cancel the order too when it is still in a refundable state.
        ...(order.status !== 'cancelled' ? { status: 'cancelled' } : {}),
      })
      .eq('id', order.id)
      .is('stripe_refund_id', null);

    if (updateError) {
      // The refund already went out; log loudly so it can be reconciled
      // instead of refunding twice on a retry.
      console.error(
        'refund-order refund issued but order update failed',
        { refundId, orderId },
        updateError,
      );
      return jsonResponse(
        { error: 'Refund issued but could not be recorded. Contact support.', refund_id: refundId },
        500,
      );
    }

    return jsonResponse({
      refund_id: refundId,
      amount_cents: Number.isFinite(refundedCents) ? refundedCents : null,
    });
  } catch (err) {
    console.error('refund-order error', err);
    return jsonResponse({ error: 'Unexpected error processing the refund.' }, 500);
  }
});
