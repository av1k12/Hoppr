import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { verifyStripeSignature } from '../_shared/stripe.ts';

/**
 * POST /stripe-webhook
 *
 * Stripe webhook endpoint. No JWT here (Stripe cannot send one) — requests
 * are authenticated by verifying Stripe's signature with
 * STRIPE_WEBHOOK_SECRET instead. Set verify_jwt = false for this function
 * in supabase/config.toml.
 *
 * Handled events:
 * - payment_intent.succeeded: the requester's payment cleared. Marks the
 *   order paid and, if it is still waiting on payment, moves it to
 *   `pending_match` so walkers can be matched. This is the server-side
 *   source of truth for fulfillment — the app also flips the order to
 *   pending_match after the PaymentSheet closes, but the webhook covers
 *   the case where the app is killed before it can.
 * - payment_intent.payment_failed: marks the order's payment failed. The
 *   order stays in `awaiting_payment` so the requester can retry.
 * - charge.refunded: marks the order refunded (or partially refunded).
 *
 * All updates are idempotent: a redelivered event writes the same values.
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET');

    if (!supabaseUrl || !serviceRoleKey || !webhookSecret) {
      console.error('stripe-webhook environment is not configured');
      return jsonResponse({ error: 'Webhook is not configured.' }, 500);
    }

    const rawBody = await req.text();
    const signature = req.headers.get('Stripe-Signature');
    const valid = await verifyStripeSignature(rawBody, signature, webhookSecret);
    if (!valid) {
      return jsonResponse({ error: 'Invalid Stripe signature.' }, 400);
    }

    const event = JSON.parse(rawBody) as {
      type?: string;
      data?: { object?: Record<string, unknown> };
    };
    const type = event.type ?? '';
    const object = event.data?.object ?? {};

    const admin = createClient(supabaseUrl, serviceRoleKey);

    if (type === 'payment_intent.succeeded' || type === 'payment_intent.payment_failed') {
      const metadata = (object.metadata ?? {}) as Record<string, unknown>;
      const orderId = String(metadata.order_id ?? '');
      const paymentIntentId = String(object.id ?? '');
      if (!orderId && !paymentIntentId) {
        return jsonResponse({ received: true });
      }

      const lookup = orderId
        ? admin.from('orders').select('id, status, payment_status').eq('id', orderId)
        : admin
            .from('orders')
            .select('id, status, payment_status')
            .eq('stripe_payment_intent_id', paymentIntentId);
      const { data: order, error: lookupError } = await lookup.maybeSingle();
      if (lookupError) {
        console.error('stripe-webhook order lookup failed', lookupError);
        return jsonResponse({ error: 'Could not load the order.' }, 500);
      }
      if (!order) {
        // Not one of ours (e.g. a test event) — acknowledge so Stripe stops retrying.
        return jsonResponse({ received: true });
      }

      if (type === 'payment_intent.succeeded') {
        if (order.payment_status === 'paid') {
          return jsonResponse({ received: true });
        }
        const { error } = await admin
          .from('orders')
          .update({
            payment_status: 'paid',
            paid_at: new Date().toISOString(),
            // Only promote an order that is still waiting on payment.
            ...(order.status === 'awaiting_payment' ? { status: 'pending_match' } : {}),
          })
          .eq('id', order.id);
        if (error) {
          console.error('stripe-webhook mark-paid failed', error);
          return jsonResponse({ error: 'Could not update the order.' }, 500);
        }
      } else {
        // payment_failed: never overwrite a paid order (e.g. a later retry failed).
        if (order.payment_status === 'paid') {
          return jsonResponse({ received: true });
        }
        const { error } = await admin
          .from('orders')
          .update({ payment_status: 'failed' })
          .eq('id', order.id);
        if (error) {
          console.error('stripe-webhook mark-failed failed', error);
          return jsonResponse({ error: 'Could not update the order.' }, 500);
        }
      }
      return jsonResponse({ received: true });
    }

    if (type === 'charge.refunded') {
      const paymentIntentId = String(object.payment_intent ?? '');
      const refundedAmount = Number(object.amount_refunded ?? 0);
      const chargeAmount = Number(object.amount ?? 0);
      if (!paymentIntentId) {
        return jsonResponse({ received: true });
      }
      const { data: order, error: lookupError } = await admin
        .from('orders')
        .select('id, payment_status')
        .eq('stripe_payment_intent_id', paymentIntentId)
        .maybeSingle();
      if (lookupError) {
        console.error('stripe-webhook refund lookup failed', lookupError);
        return jsonResponse({ error: 'Could not load the order.' }, 500);
      }
      if (!order || order.payment_status === 'refunded') {
        return jsonResponse({ received: true });
      }
      const fullyRefunded = chargeAmount > 0 && refundedAmount >= chargeAmount;
      const { error } = await admin
        .from('orders')
        .update({
          payment_status: fullyRefunded ? 'refunded' : 'partially_refunded',
        })
        .eq('id', order.id);
      if (error) {
        console.error('stripe-webhook mark-refunded failed', error);
        return jsonResponse({ error: 'Could not update the order.' }, 500);
      }
      return jsonResponse({ received: true });
    }

    // Unhandled event types are acknowledged so Stripe stops retrying.
    return jsonResponse({ received: true });
  } catch (err) {
    console.error('stripe-webhook error', err);
    return jsonResponse({ error: 'Unexpected webhook error.' }, 500);
  }
});
