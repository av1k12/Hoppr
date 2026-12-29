/**
 * Shared Stripe helpers for Hoppr Edge Functions.
 *
 * Stripe is called over plain HTTPS (fetch) with the secret key, so the
 * functions stay dependency-light. All money is integer cents, never
 * floating-point dollars.
 */

// ---------------------------------------------------------------------------
// Fee split — the single obvious place that defines who gets what.
// ---------------------------------------------------------------------------
//
// An order's charge is base_delivery_fee + detour_fee + platform_fee
// (all integer cents, stored on the orders row).
//
//   WALKER_SHARE_CENTS = base_delivery_fee + detour_fee (+ tip, if set)
//   PLATFORM_KEEP_CENTS = platform_fee
//
// The walker is not known when the requester pays (matching happens after
// payment), so the charge cannot be a destination charge. Instead the
// PaymentIntent charges the platform account in full, and payout-walker
// transfers the walker share to the walker's Stripe Connect account once
// the order is delivered. Tips are set by the requester after delivery;
// if a tip is already on the order when payout runs it is included, and
// any tip added later is NOT transferred by this payout — see payout-walker.

export const FEE_SPLIT = {
  /** The walker keeps the delivery fee and any detour fee. */
  walkerKeeps: ['base_delivery_fee', 'detour_fee'] as const,
  /** The platform keeps the service fee. */
  platformKeeps: ['platform_fee'] as const,
} as const;

/** Largest single order charge allowed (integer cents). Guards typos and abuse. */
export const MAX_ORDER_TOTAL_CENTS = 10000; // $100.00

// ---------------------------------------------------------------------------
// Fee schedule — the single source of truth for what an order costs.
// ---------------------------------------------------------------------------
//
// The app shows these same numbers at checkout (lib/fees.ts), but the client
// copy is display-only: the charge is always derived here. An order whose
// stored fees do not match this schedule is rejected by create-payment-intent
// (and by the orders_fee_schedule CHECK constraint on insert), so a crafted
// client cannot insert a zero-fee order and pay less than the real total.
// A price change must update this schedule, lib/fees.ts, and the CHECK
// constraint together — never one of them alone.
export const ORDER_FEE_SCHEDULE_CENTS = {
  /** Flat delivery fee the walker keeps. */
  base_delivery_fee: 249,
  /** Detour fee the walker keeps (currently unused — matching is flat-rate). */
  detour_fee: 0,
  /** Service fee the platform keeps. */
  platform_fee: 99,
} as const;

/** The total every order must charge (integer cents). */
export const EXPECTED_ORDER_TOTAL_CENTS =
  ORDER_FEE_SCHEDULE_CENTS.base_delivery_fee +
  ORDER_FEE_SCHEDULE_CENTS.detour_fee +
  ORDER_FEE_SCHEDULE_CENTS.platform_fee;

/** Whether an order row's stored fees are exactly the published schedule. */
export function orderFeesMatchSchedule(order: OrderPricingRow): boolean {
  return (
    order.base_delivery_fee === ORDER_FEE_SCHEDULE_CENTS.base_delivery_fee &&
    order.detour_fee === ORDER_FEE_SCHEDULE_CENTS.detour_fee &&
    order.platform_fee === ORDER_FEE_SCHEDULE_CENTS.platform_fee
  );
}

export type OrderPricingRow = {
  base_delivery_fee: number | null;
  detour_fee: number | null;
  platform_fee: number | null;
  tip_amount?: number | null;
};

/**
 * Derive the chargeable total for an order from its own stored fee columns.
 * Never trust an amount sent by the client. Returns null when the stored
 * fees are missing or invalid.
 */
export function computeOrderTotalCents(order: OrderPricingRow): number | null {
  const base = order.base_delivery_fee;
  const detour = order.detour_fee;
  const platform = order.platform_fee;
  if (
    typeof base !== 'number' ||
    typeof detour !== 'number' ||
    typeof platform !== 'number' ||
    !Number.isInteger(base) ||
    !Number.isInteger(detour) ||
    !Number.isInteger(platform) ||
    base < 0 ||
    detour < 0 ||
    platform < 0
  ) {
    return null;
  }
  const total = base + detour + platform;
  if (total <= 0 || total > MAX_ORDER_TOTAL_CENTS) return null;
  return total;
}

/** Walker payout for a delivered order: delivery + detour fees, plus tip if set. */
export function computeWalkerPayoutCents(order: OrderPricingRow): number | null {
  const base = order.base_delivery_fee;
  const detour = order.detour_fee;
  const tip = order.tip_amount ?? 0;
  if (
    typeof base !== 'number' ||
    typeof detour !== 'number' ||
    typeof tip !== 'number' ||
    !Number.isInteger(base) ||
    !Number.isInteger(detour) ||
    !Number.isInteger(tip) ||
    base < 0 ||
    detour < 0 ||
    tip < 0
  ) {
    return null;
  }
  const payout = base + detour + tip;
  if (payout <= 0) return null;
  return payout;
}

// ---------------------------------------------------------------------------
// Minimal Stripe REST client (secret-key calls only — never from the app).
// ---------------------------------------------------------------------------

export function getStripeSecretKey(): string | null {
  return Deno.env.get('STRIPE_SECRET_KEY') ?? null;
}

export type StripeResult =
  | { ok: true; status: number; json: Record<string, unknown> }
  | { ok: false; status: number; message: string };

function toFormBody(params: Record<string, string | undefined>): string {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) body.append(key, value);
  }
  return body.toString();
}

/**
 * Call the Stripe API. `params` are sent as application/x-www-form-urlencoded,
 * which is how Stripe expects nested fields (e.g. 'metadata[order_id]').
 * Pass an Idempotency-Key for create calls so client retries cannot double-charge.
 * DELETE is used by delete-account to deactivate a Connect account; it
 * sends no body.
 */
export async function stripeRequest(
  secretKey: string,
  path: string,
  method: 'GET' | 'POST' | 'DELETE',
  params: Record<string, string | undefined> = {},
  idempotencyKey?: string,
): Promise<StripeResult> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${secretKey}`,
  };
  let url = `https://api.stripe.com${path}`;
  let body: string | undefined;
  if (method === 'POST') {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = toFormBody(params);
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  } else {
    const query = toFormBody(params);
    if (query) url += `?${query}`;
  }

  let res: Response;
  try {
    res = await fetch(url, { method, headers, body });
  } catch (err) {
    console.error('stripe request failed', path, err);
    return { ok: false, status: 0, message: 'Could not reach Stripe.' };
  }

  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    const stripeError = json?.error as { message?: string } | undefined;
    return {
      ok: false,
      status: res.status,
      message: stripeError?.message ?? `Stripe request failed (${res.status}).`,
    };
  }
  return { ok: true, status: res.status, json: json ?? {} };
}

// ---------------------------------------------------------------------------
// Webhook signature verification (Stripe sends `t=...,v1=...`).
// ---------------------------------------------------------------------------

const WEBHOOK_TOLERANCE_SECONDS = 300;

function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Verify a Stripe webhook signature per Stripe's docs: HMAC-SHA256 of
 * `${timestamp}.${rawBody}` with the webhook secret, compared against any
 * v1 signature in the header, with a 5-minute timestamp tolerance.
 */
export async function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
): Promise<boolean> {
  if (!signatureHeader) return false;
  const parts = Object.fromEntries(
    signatureHeader.split(',').map((part) => {
      const [key, ...rest] = part.split('=');
      return [key, rest.join('=')];
    }),
  );
  const timestamp = Number(parts.t ?? '');
  const signatures = signatureHeader
    .split(',')
    .filter((part) => part.startsWith('v1='))
    .map((part) => part.slice(3));
  if (!Number.isFinite(timestamp) || signatures.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - timestamp) > WEBHOOK_TOLERANCE_SECONDS) return false;

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const digest = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${timestamp}.${rawBody}`),
  );
  const expected = toHex(digest);
  return signatures.some((signature) => constantTimeEqual(signature, expected));
}
