import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { authenticateRequest } from '../_shared/auth.ts';
import { checkGlobalUserLimit } from '../_shared/rateLimit.ts';

/**
 * POST /pin-lockout-status
 *
 * Surfaces the handoff-PIN lockout state to either party of an order.
 * The lockout itself (5 wrong guesses in 10 minutes -> 429) already
 * worked in complete-delivery, but both sides were blind to it: the
 * requester could not see the lockout and the walker was told to "ask
 * the requester" who had no action to take. The app polls this while an
 * order is arrived and shows "PIN locked until HH:MM" plus a reset
 * action (reset-pickup-code) to the requester.
 *
 * Either party (requester or walker) may call it; anyone else gets 403.
 * The attempts row is service-role only, so the count is read here and
 * only the derived state is returned — never the stored PIN.
 *
 * Body: { order_id }
 * Returns: { order_id, locked, failed_attempts, retry_after_seconds,
 *   locked_until }
 */
const MAX_PIN_ATTEMPTS = 5;
const PIN_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;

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
      .select('id, requester_id, walker_id, status')
      .eq('id', orderId)
      .maybeSingle();

    if (orderError) {
      console.error('pin-lockout-status order lookup failed', orderError);
      return jsonResponse({ error: 'Could not load the order.' }, 500);
    }
    if (!order) {
      return jsonResponse({ error: 'Order not found.' }, 404);
    }
    if (order.requester_id !== user.id && order.walker_id !== user.id) {
      return jsonResponse({ error: 'You are not a party to this order.' }, 403);
    }

    const { data: attempts } = await admin
      .from('delivery_pin_attempts')
      .select('failed_attempts, window_started_at')
      .eq('order_id', order.id)
      .maybeSingle();

    const nowMs = Date.now();
    const windowStartMs = attempts?.window_started_at
      ? Date.parse(attempts.window_started_at)
      : NaN;
    const inWindow = Number.isFinite(windowStartMs) && nowMs - windowStartMs < PIN_ATTEMPT_WINDOW_MS;
    const failedAttempts = inWindow ? Number(attempts?.failed_attempts ?? 0) : 0;
    const locked = failedAttempts >= MAX_PIN_ATTEMPTS;
    const retryAfterSeconds = locked
      ? Math.max(1, Math.ceil((windowStartMs + PIN_ATTEMPT_WINDOW_MS - nowMs) / 1000))
      : 0;

    return jsonResponse({
      order_id: order.id,
      locked,
      failed_attempts: failedAttempts,
      retry_after_seconds: retryAfterSeconds,
      locked_until: locked
        ? new Date(windowStartMs + PIN_ATTEMPT_WINDOW_MS).toISOString()
        : null,
    });
  } catch (err) {
    console.error('pin-lockout-status error', err);
    return jsonResponse({ error: 'Unexpected error reading the PIN lockout.' }, 500);
  }
});
