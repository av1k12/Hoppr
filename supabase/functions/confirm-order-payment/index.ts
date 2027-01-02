import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { authenticateRequest } from '../_shared/auth.ts';
import { checkGlobalUserLimit } from '../_shared/rateLimit.ts';
import {
  getStripeSecretKey,
  orderFeesMatchSchedule,
  stripeRequest,
} from '../_shared/stripe.ts';

/**
 * POST /confirm-order-payment
 *
 * Confirms a payment after the PaymentSheet reports success, and moves the
 * order from `awaiting_payment` to `pending_match` so walkers can be
 * matched. This replaces the old client-side flip, which the orders
 * status-transition trigger now rejects for an unpaid order: a crafted
 * client could otherwise move an unpaid order straight into the match
 * pool and get a free delivery.
 *
 * The order is only promoted when Stripe itself says the PaymentIntent
 * succeeded (fetched here with the secret key), or when the order is
 * already marked paid (the stripe-webhook got there first). If the
 * PaymentIntent has not cleared yet, the call returns 409 and the client
 * polls briefly for the webhook to land.
 *
 * Body: { order_id }
 *
 * Returns: { order_id, status: 'pending_match' }
 */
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
        'id, requester_id, status, payment_status, stripe_payment_intent_id, base_delivery_fee, detour_fee, platform_fee',
      )
      .eq('id', orderId)
      .maybeSingle();

    if (orderError) {
      console.error('confirm-order-payment order lookup failed', orderError);
      return jsonResponse({ error: 'Could not load the order.' }, 500);
    }
    if (!order) {
      return jsonResponse({ error: 'Order not found.' }, 404);
    }
    if (order.requester_id !== user.id) {
      return jsonResponse({ error: 'This order belongs to someone else.' }, 403);
    }

    // Already promoted (the webhook got there first): idempotent success.
    if (order.status === 'pending_match') {
      return jsonResponse({ order_id: order.id, status: 'pending_match' });
    }
    if (order.status !== 'awaiting_payment') {
      return jsonResponse(
        { error: `Order is ${order.status} and cannot be confirmed.` },
        409,
      );
    }
    if (!orderFeesMatchSchedule(order as never)) {
      return jsonResponse(
        { error: 'This order has an invalid price. Place the order again.' },
        422,
      );
    }

    // Already marked paid by the webhook: just promote it.
    if (order.payment_status === 'paid') {
      const { error: promoteError } = await admin
        .from('orders')
        .update({ status: 'pending_match' })
        .eq('id', order.id)
        .eq('status', 'awaiting_payment');
      if (promoteError) {
        console.error('confirm-order-payment promote failed', promoteError);
        return jsonResponse({ error: 'Could not confirm the order.' }, 500);
      }
      return jsonResponse({ order_id: order.id, status: 'pending_match' });
    }

    const intentId =
      typeof order.stripe_payment_intent_id === 'string'
        ? order.stripe_payment_intent_id
        : '';
    if (!intentId) {
      return jsonResponse({ error: 'No payment has been started for this order.' }, 409);
    }

    const secretKey = getStripeSecretKey();
    if (!secretKey) {
      return jsonResponse({ error: 'Stripe is not configured on the server.' }, 500);
    }

    const intent = await stripeRequest(secretKey, `/v1/payment_intents/${intentId}`, 'GET');
    if (!intent.ok) {
      console.error('confirm-order-payment intent lookup failed', intent);
      return jsonResponse({ error: 'Could not verify the payment. Try again.' }, 502);
    }
    if (String(intent.json.status ?? '') !== 'succeeded') {
      return jsonResponse(
        {
          error: 'Payment has not cleared yet.',
          payment_intent_status: String(intent.json.status ?? ''),
        },
        409,
      );
    }

    const { error: updateError } = await admin
      .from('orders')
      .update({
        payment_status: 'paid',
        paid_at: new Date().toISOString(),
        status: 'pending_match',
      })
      .eq('id', order.id)
      .eq('status', 'awaiting_payment');

    if (updateError) {
      console.error('confirm-order-payment mark-paid failed', updateError);
      return jsonResponse({ error: 'Could not confirm the order.' }, 500);
    }

    return jsonResponse({ order_id: order.id, status: 'pending_match' });
  } catch (err) {
    console.error('confirm-order-payment error', err);
    return jsonResponse({ error: 'Unexpected error confirming the payment.' }, 500);
  }
});
