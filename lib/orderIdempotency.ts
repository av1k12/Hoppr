/**
 * Client-generated idempotency keys for order creation.
 *
 * A double-tap on "place order" used to create two orders (two 201s,
 * two charges). The fix is two halves: the database has a unique index
 * on (requester_id, idempotency_key) (migration
 * 20261223220000_delivery_edge_cases.sql), and the app generates one key
 * per place-order tap, sends it with the insert, and reuses it on retry.
 * A second insert with the same key conflicts with 23505, and the app
 * then re-reads the existing order instead of creating a second one.
 *
 * The StripePayButton already disables itself while a payment is in
 * flight; the key is the server-side backstop for the double-submit the
 * button cannot see (two taps racing before the disabled state lands, or
 * a retry after a dropped response).
 */

const IDEMPOTENCY_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One fresh key per place-order attempt (a UUID). */
export function generateIdempotencyKey(): string {
  const cryptoObj =
    typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : null;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  // Fallback for runtimes without crypto.randomUUID (same shape, weaker).
  const hex = (length: number): string => {
    let out = '';
    for (let i = 0; i < length; i++) {
      out += Math.floor(Math.random() * 16).toString(16);
    }
    return out;
  };
  return `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`;
}

/** Whether a value looks like a key this module generated. */
export function isIdempotencyKey(value: unknown): value is string {
  return typeof value === 'string' && IDEMPOTENCY_KEY_PATTERN.test(value);
}

/**
 * True when a Supabase/PostgREST error is the idempotency unique-index
 * violation — a second insert with a key that already created an order.
 * The caller should then re-read the existing order by key instead of
 * treating it as a failure.
 */
export function isIdempotencyConflictError(error: { code?: string } | null | undefined): boolean {
  return error?.code === '23505';
}
