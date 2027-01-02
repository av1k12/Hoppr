import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { authenticateRequest } from '../_shared/auth.ts';
import { checkGlobalUserLimit } from '../_shared/rateLimit.ts';

/**
 * POST /reset-pickup-code
 *
 * Requester-initiated handoff-PIN reset. Until now the requester had no
 * action at all when the walker was locked out: PATCH pickup_code -> 403
 * and no reset function existed, while the walker was told to "ask the
 * requester". This function generates a new 4-digit code server-side,
 * stores it, and clears the delivery_pin_attempts row so the 5-guess /
 * 10-minute lockout lifts immediately.
 *
 * Only the order's requester may call it, and only while the order is
 * live (matched / picked_up / arrived) — a PIN on a delivered or
 * cancelled order is meaningless. The new code is returned to the
 * requester (they own the PIN; they share it with the walker).
 *
 * Body: { order_id }
 * Returns: { order_id, pickup_code, status }
 */
const RESETTABLE_STATUSES = ['matched', 'picked_up', 'arrived'] as const;

function generatePickupCode(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let code = '';
  for (const byte of bytes) code += String(byte % 10);
  return code;
}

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
      .select('id, requester_id, status')
      .eq('id', orderId)
      .maybeSingle();

    if (orderError) {
      console.error('reset-pickup-code order lookup failed', orderError);
      return jsonResponse({ error: 'Could not load the order.' }, 500);
    }
    if (!order) {
      return jsonResponse({ error: 'Order not found.' }, 404);
    }
    if (order.requester_id !== user.id) {
      return jsonResponse({ error: 'Only the requester can reset the handoff PIN.' }, 403);
    }
    if (!(RESETTABLE_STATUSES as readonly string[]).includes(String(order.status))) {
      return jsonResponse(
        { error: `Order is ${order.status}; the handoff PIN cannot be reset now.` },
        409,
      );
    }

    const newCode = generatePickupCode();
    const { error: updateError } = await admin
      .from('orders')
      .update({ pickup_code: newCode })
      .eq('id', order.id)
      .eq('status', order.status);
    if (updateError) {
      console.error('reset-pickup-code update failed', updateError);
      return jsonResponse({ error: 'Could not reset the PIN.' }, 500);
    }

    // Clear the brute-force counter so the lockout lifts immediately.
    const { error: clearError } = await admin
      .from('delivery_pin_attempts')
      .delete()
      .eq('order_id', order.id);
    if (clearError) {
      console.error('reset-pickup-code could not clear PIN attempts', clearError);
    }

    return jsonResponse({
      order_id: order.id,
      pickup_code: newCode,
      status: order.status,
    });
  } catch (err) {
    console.error('reset-pickup-code error', err);
    return jsonResponse({ error: 'Unexpected error resetting the PIN.' }, 500);
  }
});
