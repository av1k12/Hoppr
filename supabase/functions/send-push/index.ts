import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { authenticateRequest } from '../_shared/auth.ts';
import { checkGlobalUserLimit } from '../_shared/rateLimit.ts';

/**
 * POST /send-push
 *
 * Sends an Expo push notification to the other party of an order. Push
 * tokens live on profiles and are no longer readable from the client (the
 * profiles SELECT policy is self-only), so the token lookup and the post to
 * Expo's push API both happen here with the service role.
 *
 * The caller must be a party to the order (requester or walker) and the
 * recipient is always the other party — a caller cannot push to an
 * arbitrary user. The recipient's notifications_enabled flag is honoured,
 * and a missing token is a quiet no-op (not every user has push set up).
 *
 * Body: { order_id, title, body, data? } — title/body are capped so one
 * call cannot blast a long message, and data is capped at 1 KB.
 *
 * Returns: { sent: true } when Expo accepted the message,
 * { sent: false, reason } when the recipient cannot receive pushes.
 */

const MAX_TITLE_CHARS = 120;
const MAX_BODY_CHARS = 1000;
const MAX_DATA_BYTES = 1024;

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
      title?: string;
      body?: string;
      data?: Record<string, unknown>;
    } | null;
    const orderId = body?.order_id?.trim() ?? '';
    const title = body?.title?.trim() ?? '';
    const messageBody = body?.body?.trim() ?? '';
    if (!orderId) {
      return jsonResponse({ error: 'order_id is required.' }, 400);
    }
    if (!title || !messageBody) {
      return jsonResponse({ error: 'title and body are required.' }, 400);
    }
    if (title.length > MAX_TITLE_CHARS || messageBody.length > MAX_BODY_CHARS) {
      return jsonResponse({ error: 'Notification title or body is too long.' }, 400);
    }
    if (body?.data !== undefined) {
      const dataJson = JSON.stringify(body.data ?? {});
      if (dataJson.length > MAX_DATA_BYTES) {
        return jsonResponse({ error: 'Notification data is too large.' }, 400);
      }
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const globalLimit = await checkGlobalUserLimit(admin, user.id);
    if (!globalLimit.allowed) {
      return jsonResponse({ error: 'Too many requests. Try again in a few minutes.' }, 429);
    }
    const { data: order, error: orderError } = await admin
      .from('orders')
      .select('id, requester_id, walker_id')
      .eq('id', orderId)
      .maybeSingle();

    if (orderError) {
      console.error('send-push order lookup failed', orderError);
      return jsonResponse({ error: 'Could not load the order.' }, 500);
    }
    if (!order) {
      return jsonResponse({ error: 'Order not found.' }, 404);
    }

    let recipientId: string | null = null;
    if (order.requester_id === user.id) recipientId = order.walker_id;
    else if (order.walker_id === user.id) recipientId = order.requester_id;
    if (!recipientId) {
      return jsonResponse({ error: 'You are not a party to this order.' }, 403);
    }

    const { data: recipient, error: recipientError } = await admin
      .from('profiles')
      .select('push_token, notifications_enabled')
      .eq('id', recipientId)
      .maybeSingle();

    if (recipientError) {
      console.error('send-push recipient lookup failed', recipientError);
      return jsonResponse({ error: 'Could not load the recipient.' }, 500);
    }
    const pushToken = String(recipient?.push_token ?? '').trim();
    if (recipient?.notifications_enabled === false || !pushToken) {
      return jsonResponse({ sent: false, reason: 'Recipient cannot receive push notifications.' });
    }

    const res = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        to: pushToken,
        title,
        body: messageBody,
        sound: 'default',
        ...(body?.data !== undefined ? { data: body.data } : {}),
      }),
    });

    if (!res.ok) {
      console.error('send-push expo request failed', res.status, await res.text().catch(() => ''));
      return jsonResponse({ sent: false, reason: 'Push service rejected the message.' });
    }

    return jsonResponse({ sent: true });
  } catch (err) {
    console.error('send-push error', err);
    return jsonResponse({ error: 'Unexpected error sending the push notification.' }, 500);
  }
});
