import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { authenticateRequest } from '../_shared/auth.ts';
import { checkGlobalUserLimit } from '../_shared/rateLimit.ts';
import {
  computeOrderTotalCents,
  getStripeSecretKey,
  orderFeesMatchSchedule,
  stripeRequest,
} from '../_shared/stripe.ts';

/**
 * POST /create-payment-intent
 *
 * Creates a Stripe PaymentIntent for an order that is waiting on payment.
 *
 * Pricing: the order has no price until it is created. The requester creates
 * the order with status `awaiting_payment` and its fee columns set
 * (base_delivery_fee + detour_fee + platform_fee, all integer cents — the
 * flat delivery price shown at checkout). This function derives the charge
 * amount from the order row itself; a client-sent amount is never trusted.
 * The stored fees must also match the published schedule in
 * _shared/stripe.ts exactly — a tampered order is rejected here, so it can
 * never be paid for less than the real total.
 * If the client sends `amount_cents` it must match the server-derived total
 * exactly, otherwise the request is rejected.
 *
 * The order must belong to the caller and be in `awaiting_payment`. If the
 * order already has a usable PaymentIntent, its client secret is returned
 * instead of creating a duplicate charge.
 *
 * Returns: { client_secret, payment_intent_id, amount_cents }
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
      amount_cents?: number;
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
      console.error('create-payment-intent order lookup failed', orderError);
      return jsonResponse({ error: 'Could not load the order.' }, 500);
    }
    if (!order) {
      return jsonResponse({ error: 'Order not found.' }, 404);
    }
    if (order.requester_id !== user.id) {
      return jsonResponse({ error: 'This order belongs to someone else.' }, 403);
    }
    if (order.status !== 'awaiting_payment') {
      return jsonResponse(
        { error: `Order is ${order.status} and cannot take a new payment.` },
        409,
      );
    }
    if (order.payment_status === 'paid') {
      return jsonResponse({ error: 'This order is already paid.' }, 409);
    }

    const amountCents = computeOrderTotalCents(order as never);
    if (amountCents === null) {
      return jsonResponse(
        { error: 'This order has no valid price yet. Place the order again.' },
        422,
      );
    }
    // The stored fees must be exactly the published schedule. A crafted
    // client can insert any fee values it likes, so the charge is never
    // derived from untrusted columns without this check.
    if (!orderFeesMatchSchedule(order as never)) {
      return jsonResponse(
        { error: 'This order has an invalid price. Place the order again.' },
        422,
      );
    }
    if (
      body?.amount_cents !== undefined &&
      body.amount_cents !== amountCents
    ) {
      return jsonResponse(
        { error: 'The amount does not match the order total.' },
        400,
      );
    }

    // Reuse an existing PaymentIntent when one is still awaiting payment,
    // so a retried tap cannot create a second charge for the same order.
    const existingIntentId =
      typeof order.stripe_payment_intent_id === 'string'
        ? order.stripe_payment_intent_id
        : '';
    if (existingIntentId) {
      const existing = await stripeRequest(
        secretKey,
        `/v1/payment_intents/${existingIntentId}`,
        'GET',
      );
      if (existing.ok) {
        const status = String(existing.json.status ?? '');
        const existingAmount = Number(existing.json.amount ?? NaN);
        const clientSecret = String(existing.json.client_secret ?? '');
        if (
          clientSecret &&
          existingAmount === amountCents &&
          (status === 'requires_payment_method' ||
            status === 'requires_confirmation' ||
            status === 'requires_action')
        ) {
          return jsonResponse({
            client_secret: clientSecret,
            payment_intent_id: existingIntentId,
            amount_cents: amountCents,
          });
        }
      } else {
        console.error('create-payment-intent existing intent lookup failed', existing);
      }
    }

    const created = await stripeRequest(
      secretKey,
      '/v1/payment_intents',
      'POST',
      {
        amount: String(amountCents),
        currency: 'usd',
        'metadata[order_id]': order.id,
        'metadata[requester_id]': user.id,
        description: `Hoppr delivery order ${order.id}`,
      },
      `hoppr-order-${order.id}`,
    );

    if (!created.ok) {
      console.error('create-payment-intent stripe create failed', created);
      return jsonResponse({ error: 'Could not start the payment. Try again.' }, 502);
    }

    const paymentIntentId = String(created.json.id ?? '');
    const clientSecret = String(created.json.client_secret ?? '');
    if (!paymentIntentId || !clientSecret) {
      console.error('create-payment-intent stripe returned no intent', created.json);
      return jsonResponse({ error: 'Could not start the payment. Try again.' }, 502);
    }

    const { error: updateError } = await admin
      .from('orders')
      .update({
        stripe_payment_intent_id: paymentIntentId,
        payment_status: 'requires_payment',
      })
      .eq('id', order.id)
      .eq('status', 'awaiting_payment');

    if (updateError) {
      console.error('create-payment-intent order update failed', updateError);
      return jsonResponse({ error: 'Could not start the payment. Try again.' }, 500);
    }

    return jsonResponse({
      client_secret: clientSecret,
      payment_intent_id: paymentIntentId,
      amount_cents: amountCents,
    });
  } catch (err) {
    console.error('create-payment-intent error', err);
    return jsonResponse({ error: 'Unexpected error starting the payment.' }, 500);
  }
});
