/**
 * Pure logic for supabase/functions/send-push/index.ts.
 *
 * Push tokens live on profiles and are no longer readable from the client
 * (the profiles SELECT policy is self-only), so the token lookup and the
 * post to Expo happen server-side. The security rules mirrored here:
 *
 * - the caller must be a party to the order (requester or walker) and the
 *   recipient is always the OTHER party — a caller cannot push to an
 *   arbitrary user, and a stranger to the order reaches nobody;
 * - an order with no walker yet has no recipient for the requester;
 * - the recipient's notifications_enabled flag is honoured, and a missing
 *   token is a quiet no-op;
 * - title/body/data are capped so one call cannot blast a long message.
 *
 * This module decides; the Edge Function performs the lookup and the Expo
 * call. Keep the two in sync.
 */

export const MAX_PUSH_TITLE_CHARS = 120;
export const MAX_PUSH_BODY_CHARS = 1000;
export const MAX_PUSH_DATA_BYTES = 1024;

export type PushOrderParties = {
  requester_id: string;
  walker_id: string | null | undefined;
};

/**
 * The user who should receive the push, or null when the caller is not a
 * party to the order or the other party does not exist yet.
 */
export function resolvePushRecipient(
  order: PushOrderParties,
  callerId: string
): string | null {
  if (order.requester_id === callerId) return order.walker_id ?? null;
  if (order.walker_id === callerId) return order.requester_id;
  return null;
}

/** Whether the recipient can receive a push right now. */
export function canReceivePush(profile: {
  push_token?: string | null;
  notifications_enabled?: boolean | null;
}): boolean {
  if (profile.notifications_enabled === false) return false;
  return String(profile.push_token ?? '').trim().length > 0;
}

export type PushPayloadValidation = { ok: true } | { ok: false; error: string };

/**
 * Validate a send-push request body. Mirrors the function's caps exactly,
 * including measuring the data cap as the JSON string length (not UTF-8
 * byte length) and trimming title/body before measuring.
 */
export function validatePushPayload(input: {
  title?: unknown;
  body?: unknown;
  data?: unknown;
}): PushPayloadValidation {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const body = typeof input.body === 'string' ? input.body.trim() : '';
  if (!title || !body) {
    return { ok: false, error: 'title and body are required.' };
  }
  if (title.length > MAX_PUSH_TITLE_CHARS || body.length > MAX_PUSH_BODY_CHARS) {
    return { ok: false, error: 'Notification title or body is too long.' };
  }
  if (input.data !== undefined) {
    const dataJson = JSON.stringify(input.data ?? {});
    if (dataJson.length > MAX_PUSH_DATA_BYTES) {
      return { ok: false, error: 'Notification data is too large.' };
    }
  }
  return { ok: true };
}
