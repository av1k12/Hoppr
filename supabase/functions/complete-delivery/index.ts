import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { authenticateRequest } from '../_shared/auth.ts';
import { checkGlobalUserLimit } from '../_shared/rateLimit.ts';

/**
 * POST /complete-delivery
 *
 * Marks an order delivered. This is the ONLY path to `delivered`: the
 * orders status-transition trigger rejects a direct client update to
 * `delivered` from any non-service-role caller, so the 4-digit handoff PIN
 * cannot be bypassed by issuing the same UPDATE without it.
 *
 * Both modes require the caller to be the order's walker AND the order to
 * be `arrived` — a walker must arrive before delivering. The trigger only
 * allows arrived -> delivered, so completing from matched or picked_up
 * used to fail there with a 500; the function now returns a clean 409
 * for any other status instead.
 *
 * - PIN handoff (default): body { order_id, pickup_code }. The order must
 *   be `arrived` and the code must match the stored pickup_code exactly
 *   (constant-time compare). Wrong guesses are counted in
 *   `delivery_pin_attempts` (service-role only): 5 wrong guesses within
 *   10 minutes locks the order out until the window passes, so the 4-digit
 *   code cannot be brute-forced. A correct code clears the counter.
 * - Unattended door drop: body { order_id, unattended: true,
 *   dropoff_photo_url }. For the requester-unresponsive case the app
 *   already offered (SafetySheetModal): the order must be `arrived` and
 *   the photo URL must be a REAL upload for this order — a public
 *   `dropoff-photos` URL for `<order_id>/dropoff_*.jpg` on this project,
 *   confirmed to exist in the bucket through the Storage API. An
 *   arbitrary URL (or a photo uploaded for another order) is rejected
 *   with a clean 400. No PIN is possible here by design — the verified
 *   photo is the evidence, and the requester can dispute it through a
 *   report. Residual risk: the bucket is public, so anyone who obtains a
 *   real photo URL can fetch it; and a walker can photograph anything,
 *   so the check proves a photo was uploaded for this order, not what
 *   it shows.
 *
 * Returns: { order_id, status: 'delivered' }
 */

/** Max wrong-PIN guesses per order before the function locks out. */
const MAX_PIN_ATTEMPTS = 5;
/** Rolling window for the wrong-PIN limit. */
const PIN_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
/** The ONLY status an order may be completed from, in either mode. */
const DELIVERABLE_STATUS = 'arrived';
/** Storage bucket that holds drop-off photos. */
const DROPOFF_BUCKET = 'dropoff-photos';

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Parse a drop-off photo URL into the storage object path it claims, and
 * reject anything that is not a photo the app uploaded for this order.
 *
 * The app uploads to `<order_id>/dropoff_<timestamp>.jpg` in the
 * `dropoff-photos` bucket and stores the public URL
 * `<supabase_url>/storage/v1/object/public/dropoff-photos/<order_id>/dropoff_<ts>.jpg`.
 * So a URL is only accepted when:
 * - it parses and its origin is exactly this project's Supabase URL
 *   (an arbitrary https://example.invalid/... URL can never pass), and
 * - its path is /storage/v1/object/public/dropoff-photos/<order_id>/<file>
 *   with <file> a single `dropoff_*.jpg` name.
 *
 * Returns the object path `<order_id>/<file>` for the Storage API, or
 * null when the URL does not match that shape. Existence is checked
 * separately with the Storage API (a well-shaped URL can still name a
 * file that was never uploaded).
 */
function parseDropoffPhotoPath(
  photoUrl: string,
  supabaseUrl: string,
  orderId: string,
): string | null {
  let parsed: URL;
  try {
    parsed = new URL(photoUrl);
  } catch {
    return null;
  }
  let expectedOrigin: string;
  try {
    expectedOrigin = new URL(supabaseUrl).origin;
  } catch {
    return null;
  }
  if (parsed.origin !== expectedOrigin) return null;
  const segments = parsed.pathname.split('/').map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  // ['', 'storage', 'v1', 'object', 'public', 'dropoff-photos', orderId, file]
  if (segments.length !== 8) return null;
  const [, storage, v1, object, visibility, bucket, folder, file] = segments;
  if (storage !== 'storage' || v1 !== 'v1' || object !== 'object') return null;
  if (visibility !== 'public' || bucket !== DROPOFF_BUCKET) return null;
  if (folder !== orderId) return null;
  if (!/^dropoff_.+\.jpg$/i.test(file)) return null;
  return `${folder}/${file}`;
}

/**
 * Confirm a claimed drop-off photo really exists in the bucket, via the
 * Storage API with the service-role client. The object must be listed
 * under the order's folder with the exact file name, and — when the
 * listing carries a mimetype — it must be an image (the upload sets
 * contentType image/jpeg, so a non-image object parked under a
 * `dropoff_` name is refused). Returns `{ exists: false, error }` when
 * the lookup itself failed, so the caller can answer 500 instead of
 * mistaking a storage outage for a fake photo.
 */
async function dropoffPhotoExists(
  admin: ReturnType<typeof createClient>,
  objectPath: string,
): Promise<{ exists: boolean; error?: unknown }> {
  const [folder, file] = objectPath.split('/');
  const { data: files, error } = await admin.storage
    .from(DROPOFF_BUCKET)
    .list(folder, { limit: 100 });
  if (error) return { exists: false, error };
  const match = (files ?? []).find((f) => f.name === file);
  if (!match) return { exists: false };
  const mimetype = (match.metadata as { mimetype?: string } | null)?.mimetype;
  if (mimetype && !mimetype.startsWith('image/')) return { exists: false };
  return { exists: true };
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
      pickup_code?: string;
      unattended?: boolean;
      dropoff_photo_url?: string;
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
      .select('id, walker_id, status, pickup_code')
      .eq('id', orderId)
      .maybeSingle();

    if (orderError) {
      console.error('complete-delivery order lookup failed', orderError);
      return jsonResponse({ error: 'Could not load the order.' }, 500);
    }
    if (!order) {
      return jsonResponse({ error: 'Order not found.' }, 404);
    }
    if (order.walker_id !== user.id) {
      return jsonResponse({ error: 'Only the matched walker can complete this delivery.' }, 403);
    }

    // --- Unattended door drop (requester unresponsive, photo proof) ---
    if (body?.unattended === true) {
      if (order.status !== DELIVERABLE_STATUS) {
        return jsonResponse(
          { error: `Order is ${order.status}. Mark that you have arrived before leaving the order at the door.` },
          409,
        );
      }
      const photoUrl = body?.dropoff_photo_url?.trim() ?? '';
      if (!photoUrl) {
        return jsonResponse({ error: 'A drop-off photo is required to leave an order at the door.' }, 400);
      }

      // The photo must be a real upload for THIS order, not any URL
      // string: same project, the dropoff-photos bucket, the order's
      // own folder, a dropoff_*.jpg name — and the object must exist.
      const objectPath = parseDropoffPhotoPath(photoUrl, supabaseUrl, order.id);
      if (!objectPath) {
        return jsonResponse(
          { error: 'That drop-off photo is not a photo uploaded for this order. Take a new photo in the app and try again.' },
          400,
        );
      }
      const { exists: photoExists, error: photoError } = await dropoffPhotoExists(admin, objectPath);
      if (photoError) {
        console.error('complete-delivery dropoff photo lookup failed', photoError);
        return jsonResponse({ error: 'Could not verify the drop-off photo. Try again.' }, 500);
      }
      if (!photoExists) {
        return jsonResponse(
          { error: 'That drop-off photo could not be found. Take a new photo in the app and try again.' },
          400,
        );
      }

      const { data: delivered, error: updateError } = await admin
        .from('orders')
        .update({
          status: 'delivered',
          dropoff_photo_url: photoUrl,
          unattended_dropoff: true,
        })
        .eq('id', order.id)
        .eq('status', DELIVERABLE_STATUS)
        .select('id')
        .maybeSingle();

      if (updateError) {
        console.error('complete-delivery unattended update failed', updateError);
        return jsonResponse({ error: 'Could not complete the delivery.' }, 500);
      }
      if (!delivered) {
        return jsonResponse(
          { error: 'The order changed before it could be completed. Refresh and try again.' },
          409,
        );
      }
      return jsonResponse({ order_id: order.id, status: 'delivered' });
    }

    // --- PIN handoff ---
    const entered = body?.pickup_code?.trim() ?? '';
    if (!/^\d{4}$/.test(entered)) {
      return jsonResponse({ error: 'Enter the 4-digit handoff PIN from the requester.' }, 400);
    }
    if (order.status !== DELIVERABLE_STATUS) {
      return jsonResponse(
        { error: `Order is ${order.status}. Mark that you have arrived before completing the handoff.` },
        409,
      );
    }

    // Brute-force guard: too many wrong guesses in the window locks out.
    const nowMs = Date.now();
    const { data: attempts } = await admin
      .from('delivery_pin_attempts')
      .select('failed_attempts, window_started_at')
      .eq('order_id', order.id)
      .maybeSingle();
    const windowStartMs = attempts?.window_started_at
      ? Date.parse(attempts.window_started_at)
      : NaN;
    const inWindow = Number.isFinite(windowStartMs) && nowMs - windowStartMs < PIN_ATTEMPT_WINDOW_MS;
    const failedAttempts = inWindow ? Number(attempts?.failed_attempts ?? 0) : 0;
    if (failedAttempts >= MAX_PIN_ATTEMPTS) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((windowStartMs + PIN_ATTEMPT_WINDOW_MS - nowMs) / 1000),
      );
      return jsonResponse(
        {
          error: 'Too many wrong PIN attempts. Ask the requester for the code and try again in a few minutes.',
          retry_after_seconds: retryAfterSeconds,
        },
        429,
      );
    }

    const storedCode = String(order.pickup_code ?? '');
    if (!constantTimeEqual(entered, storedCode)) {
      const nextCount = failedAttempts + 1;
      const { error: recordError } = await admin.from('delivery_pin_attempts').upsert({
        order_id: order.id,
        failed_attempts: nextCount,
        window_started_at: inWindow
          ? attempts?.window_started_at
          : new Date(nowMs).toISOString(),
      });
      if (recordError) {
        console.error('complete-delivery could not record PIN attempt', recordError);
      }
      return jsonResponse(
        { error: 'That PIN does not match this order. Ask the requester for the 4-digit code.' },
        403,
      );
    }

    // Correct PIN: clear the guess counter and mark the order delivered.
    // The status trigger allows this because the update runs as service_role.
    const { data: delivered, error: updateError } = await admin
      .from('orders')
      .update({ status: 'delivered' })
      .eq('id', order.id)
      .eq('status', DELIVERABLE_STATUS)
      .select('id')
      .maybeSingle();

    if (updateError) {
      console.error('complete-delivery update failed', updateError);
      return jsonResponse({ error: 'Could not complete the delivery.' }, 500);
    }
    if (!delivered) {
      return jsonResponse(
        { error: 'The order changed before it could be completed. Refresh and try again.' },
        409,
      );
    }

    const { error: clearError } = await admin
      .from('delivery_pin_attempts')
      .delete()
      .eq('order_id', order.id);
    if (clearError) {
      console.error('complete-delivery could not clear PIN attempts', clearError);
    }

    return jsonResponse({ order_id: order.id, status: 'delivered' });
  } catch (err) {
    console.error('complete-delivery error', err);
    return jsonResponse({ error: 'Unexpected error completing the delivery.' }, 500);
  }
});
