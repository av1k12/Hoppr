/**
 * Shared server-side Expo push helper for Edge Functions.
 *
 * Reads the recipient's push_token with the service role (profiles SELECT
 * is self-only from the client) and posts to Expo's push API. A missing
 * token or notifications_enabled=false is a quiet no-op, not an error —
 * the order state already changed, and a failed push must never block
 * the flow. Mirrors the recipient rules in send-push/index.ts; that
 * function stays the client-callable path (caller must be a party), while
 * this helper is for service-role flows (fail-delivery, sweep-stale-orders)
 * where the caller is the server, not a party.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export type AdminClient = ReturnType<typeof createClient>;

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

export async function sendExpoPushToUser(
  admin: AdminClient,
  userId: string,
  title: string,
  body: string,
  data?: Record<string, unknown>,
): Promise<{ sent: boolean; reason?: string }> {
  const { data: recipient, error: recipientError } = await admin
    .from('profiles')
    .select('push_token, notifications_enabled')
    .eq('id', userId)
    .maybeSingle();

  if (recipientError) {
    console.error('push helper recipient lookup failed', recipientError);
    return { sent: false, reason: 'Could not load the recipient.' };
  }
  const pushToken = String(recipient?.push_token ?? '').trim();
  if (recipient?.notifications_enabled === false || !pushToken) {
    return { sent: false, reason: 'Recipient cannot receive push notifications.' };
  }

  let res: Response;
  try {
    res = await fetch(EXPO_PUSH_URL, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: pushToken,
        title,
        body,
        sound: 'default',
        ...(data !== undefined ? { data } : {}),
      }),
    });
  } catch (err) {
    console.error('push helper expo request failed', err);
    return { sent: false, reason: 'Push service unreachable.' };
  }
  if (!res.ok) {
    console.error('push helper expo request failed', res.status, await res.text().catch(() => ''));
    return { sent: false, reason: 'Push service rejected the message.' };
  }
  return { sent: true };
}
