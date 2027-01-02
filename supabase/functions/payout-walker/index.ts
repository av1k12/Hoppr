import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { authenticateRequest } from '../_shared/auth.ts';
import {
  computeWalkerPayoutCents,
  getStripeSecretKey,
  stripeRequest,
} from '../_shared/stripe.ts';
import { checkGlobalUserLimit } from '../_shared/rateLimit.ts';

/**
 * POST /payout-walker
 *
 * Pays the walker their share of a delivered order via a Stripe transfer to
 * their Connect account. Called by the walker right after they mark an
 * order delivered.
 *
 * The payout amount is the walker share from the fee split (see
 * supabase/functions/_shared/stripe.ts): base_delivery_fee + detour_fee,
 * plus the tip if one is already on the order. The platform keeps the
 * platform_fee. A tip added after delivery is NOT included — it needs a
 * separate tip payout, which is not implemented yet.
 *
 * Safety checks, all server-side: the order must be delivered, the caller
 * must be the order's walker, the order must have been paid, the walker
 * must have a Connect account with payouts enabled, and no transfer may
 * already exist for the order (stripe_transfer_id is the idempotency guard,
 * plus a Stripe Idempotency-Key).
 *
 * Returns: { transfer_id, amount_cents }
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
        'id, status, walker_id, payment_status, stripe_payment_intent_id, stripe_transfer_id, base_delivery_fee, detour_fee, tip_amount',
      )
      .eq('id', orderId)
      .maybeSingle();

    if (orderError) {
      console.error('payout-walker order lookup failed', orderError);
      return jsonResponse({ error: 'Could not load the order.' }, 500);
    }
    if (!order) {
      return jsonResponse({ error: 'Order not found.' }, 404);
    }
    if (order.walker_id !== user.id) {
      return jsonResponse({ error: 'Only the walker for this order can claim its payout.' }, 403);
    }
    if (order.status !== 'delivered') {
      return jsonResponse(
        { error: `Order is ${order.status}; payouts run once it is delivered.` },
        409,
      );
    }
    if (order.payment_status !== 'paid') {
      return jsonResponse({ error: 'This order has no completed payment to pay out from.' }, 409);
    }
    if (order.stripe_transfer_id) {
      return jsonResponse({
        transfer_id: order.stripe_transfer_id,
        amount_cents: null,
        already_paid: true,
      });
    }

    const amountCents = computeWalkerPayoutCents(order as never);
    if (amountCents === null) {
      return jsonResponse({ error: 'This order has no valid payout amount.' }, 422);
    }

    const { data: profile, error: profileError } = await admin
      .from('profiles')
      .select('stripe_account_id')
      .eq('id', user.id)
      .maybeSingle();

    if (profileError) {
      console.error('payout-walker profile lookup failed', profileError);
      return jsonResponse({ error: 'Could not load your payout account.' }, 500);
    }
    const accountId =
      typeof profile?.stripe_account_id === 'string' ? profile.stripe_account_id : '';
    if (!accountId) {
      return jsonResponse(
        { error: 'Set up payouts in your profile before claiming earnings.' },
        409,
      );
    }

    const account = await stripeRequest(secretKey, `/v1/accounts/${accountId}`, 'GET');
    if (!account.ok || account.json.payouts_enabled !== true) {
      return jsonResponse(
        { error: 'Finish payout setup in your profile before claiming earnings.' },
        409,
      );
    }

    // Tie the transfer to the original charge when possible so it draws
    // from that charge's funds.
    let sourceTransaction: string | undefined;
    const paymentIntentId =
      typeof order.stripe_payment_intent_id === 'string'
        ? order.stripe_payment_intent_id
        : '';
    if (paymentIntentId) {
      const intent = await stripeRequest(
        secretKey,
        `/v1/payment_intents/${paymentIntentId}`,
        'GET',
      );
      if (intent.ok && typeof intent.json.latest_charge === 'string') {
        sourceTransaction = intent.json.latest_charge;
      }
    }

    const transfer = await stripeRequest(
      secretKey,
      '/v1/transfers',
      'POST',
      {
        amount: String(amountCents),
        currency: 'usd',
        destination: accountId,
        ...(sourceTransaction ? { source_transaction: sourceTransaction } : {}),
        'metadata[order_id]': order.id,
        'metadata[walker_id]': user.id,
        description: `Hoppr walker payout for order ${order.id}`,
      },
      `hoppr-payout-${order.id}`,
    );

    if (!transfer.ok) {
      console.error('payout-walker stripe transfer failed', transfer);
      return jsonResponse({ error: 'Could not send the payout. Try again.' }, 502);
    }

    const transferId = String(transfer.json.id ?? '');
    if (!transferId) {
      console.error('payout-walker stripe returned no transfer', transfer.json);
      return jsonResponse({ error: 'Could not send the payout. Try again.' }, 502);
    }

    const { error: updateError } = await admin
      .from('orders')
      .update({
        stripe_transfer_id: transferId,
        walker_payout_cents: amountCents,
      })
      .eq('id', order.id)
      .is('stripe_transfer_id', null);

    if (updateError) {
      // The transfer already went out; log loudly so it can be reconciled
      // instead of silently paying twice on a retry.
      console.error(
        'payout-walker transfer recorded but order update failed',
        { transferId, orderId },
        updateError,
      );
      return jsonResponse(
        { error: 'Payout sent but could not be recorded. Contact support.', transfer_id: transferId },
        500,
      );
    }

    return jsonResponse({ transfer_id: transferId, amount_cents: amountCents });
  } catch (err) {
    console.error('payout-walker error', err);
    return jsonResponse({ error: 'Unexpected error sending the payout.' }, 500);
  }
});
