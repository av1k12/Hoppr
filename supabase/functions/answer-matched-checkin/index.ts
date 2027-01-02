import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { authenticateRequest } from '../_shared/auth.ts';
import { checkGlobalUserLimit } from '../_shared/rateLimit.ts';

/**
 * POST /answer-matched-checkin
 *
 * The walker taps "I'm here" on the "Are you still there?" check-in the
 * sweeper sends 10 minutes after a match with no pickup. Answering
 * clears the check-in and records the answer time, so the next check-in
 * comes 10 minutes after the answer instead of releasing the order.
 * Only the matched walker may answer, only while the order is still
 * matched and a check-in is outstanding.
 *
 * The answer cannot be a direct client UPDATE: the orders RLS policy
 * for walkers is party-scoped and does not permit writing these
 * sweeper-owned timestamps. The service role performs the update here,
 * after this function verifies the caller is the matched walker.
 *
 * Body: { order_id }
 *
 * Returns: { order_id, status: 'matched' }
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
      .select('id, walker_id, status, matched_checkin_sent_at')
      .eq('id', orderId)
      .maybeSingle();

    if (orderError) {
      console.error('answer-matched-checkin order lookup failed', orderError);
      return jsonResponse({ error: 'Could not load the order.' }, 500);
    }
    if (!order) {
      return jsonResponse({ error: 'Order not found.' }, 404);
    }
    if (order.walker_id !== user.id) {
      return jsonResponse({ error: 'Only the matched walker can answer this check-in.' }, 403);
    }
    if (order.status !== 'matched') {
      return jsonResponse(
        { error: `Order is ${order.status} and has no check-in to answer.` },
        409,
      );
    }
    if (!order.matched_checkin_sent_at) {
      return jsonResponse({ error: 'No check-in is waiting for an answer.' }, 409);
    }

    const nowIso = new Date().toISOString();
    const { error: updateError } = await admin
      .from('orders')
      .update({
        matched_checkin_sent_at: null,
        matched_checkin_answered_at: nowIso,
      })
      .eq('id', order.id)
      .eq('status', 'matched')
      .eq('matched_checkin_sent_at', order.matched_checkin_sent_at);

    if (updateError) {
      console.error('answer-matched-checkin update failed', updateError);
      return jsonResponse({ error: 'Could not record your answer.' }, 500);
    }

    return jsonResponse({ order_id: order.id, status: 'matched' });
  } catch (err) {
    console.error('answer-matched-checkin error', err);
    return jsonResponse({ error: 'Unexpected error answering the check-in.' }, 500);
  }
});
