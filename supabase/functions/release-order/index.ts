import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { authenticateRequest } from '../_shared/auth.ts';
import { checkGlobalUserLimit } from '../_shared/rateLimit.ts';

/**
 * POST /release-order
 *
 * Returns a matched order to the match pool (matched -> pending_match) and
 * records the walker in declined_by so the order is not offered to them
 * again. Only the matched walker may release their own order.
 *
 * The release cannot be a direct client UPDATE: the orders RLS policy
 * requires the new row to still satisfy the party check, and a released
 * order has walker_id NULL and a requester who is not the caller, so the
 * policy rejects it (the `OR status = 'pending_match'` in the policy's
 * WITH CHECK does not save it — PostgreSQL also enforces the policy's
 * USING clause on the new row). The service role performs the update
 * here, after this function verifies the caller is the matched walker;
 * the status-transition trigger still enforces the matched ->
 * pending_match edge for the service role too.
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
      .select('id, walker_id, status, declined_by')
      .eq('id', orderId)
      .maybeSingle();

    if (orderError) {
      console.error('release-order order lookup failed', orderError);
      return jsonResponse({ error: 'Could not load the order.' }, 500);
    }
    if (!order) {
      return jsonResponse({ error: 'Order not found.' }, 404);
    }
    if (order.walker_id !== user.id) {
      return jsonResponse({ error: 'Only the matched walker can release this order.' }, 403);
    }
    if (order.status !== 'matched') {
      return jsonResponse(
        { error: `Order is ${order.status} and cannot be released.` },
        409,
      );
    }

    const prior = Array.isArray(order.declined_by) ? order.declined_by : [];
    const updatedDeclines = prior.includes(user.id) ? prior : [...prior, user.id];

    const { error: updateError } = await admin
      .from('orders')
      .update({
        status: 'pending_match',
        walker_id: null,
        matched_at: null,
        declined_by: updatedDeclines,
      })
      .eq('id', order.id)
      .eq('status', 'matched');

    if (updateError) {
      console.error('release-order update failed', updateError);
      return jsonResponse({ error: 'Could not release the order.' }, 500);
    }

    return jsonResponse({ order_id: order.id, status: 'pending_match' });
  } catch (err) {
    console.error('release-order error', err);
    return jsonResponse({ error: 'Unexpected error releasing the order.' }, 500);
  }
});
