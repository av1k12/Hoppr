/**
 * Rate limiting + attempt limits for the 4-digit email-code endpoints
 * (send-campus-code, verify-campus-code, send-password-reset-code,
 * reset-password-with-code).
 *
 * Edge Functions are stateless, so limit state lives in Postgres
 * (table `email_code_rate_limits`, service-role only — see migration
 * 20261223150000_email_code_rate_limits.sql), never in memory.
 *
 * This module is intentionally dependency-free (no Deno or supabase-js
 * imports) so the pure decision logic can be unit-tested in plain Node.
 * Edge Functions use the async helpers with a `RateLimitStore` built from
 * the service-role client via `createSupabaseRateLimitStore`.
 */

// --- Clearly-marked limits (change these to tune the policy) ----------------

/** Max verification-code emails sent to one address in one hour. */
export const MAX_SENDS_PER_EMAIL_PER_HOUR = 5;
/** Rolling window for the send limit. */
export const SEND_WINDOW_MS = 60 * 60 * 1000;
/** Max wrong-code guesses against a single issued code. */
export const MAX_VERIFY_ATTEMPTS_PER_CODE = 5;
/** Verify attempts are counted within the code's own lifetime (10 min). */
export const VERIFY_WINDOW_MS = 10 * 60 * 1000;

export type EmailCodePurpose = 'campus' | 'password_reset';

export type RateLimitRow = {
  sendCount: number;
  /** ISO timestamp of the first send in the current send window, or null. */
  sendWindowStart: string | null;
  failedVerifyAttempts: number;
  /** ISO timestamp the current code was issued, or null. */
  verifyWindowStart: string | null;
};

export type RateLimitStore = {
  load(email: string, purpose: EmailCodePurpose): Promise<RateLimitRow | null>;
  save(email: string, purpose: EmailCodePurpose, row: RateLimitRow): Promise<void>;
  remove(email: string, purpose: EmailCodePurpose): Promise<void>;
};

// --- Pure decision logic (unit-tested, no I/O) ------------------------------

function windowStartMs(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/** Whether another code may be sent to this email right now. */
export function evaluateSendLimit(
  row: RateLimitRow | null,
  nowMs: number
): { allowed: boolean; retryAfterSeconds: number } {
  const start = row ? windowStartMs(row.sendWindowStart) : null;
  // No row, no window, or the window has rolled over: fresh window.
  if (!row || start === null || nowMs - start >= SEND_WINDOW_MS) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (row.sendCount < MAX_SENDS_PER_EMAIL_PER_HOUR) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  return {
    allowed: false,
    retryAfterSeconds: Math.max(1, Math.ceil((start + SEND_WINDOW_MS - nowMs) / 1000)),
  };
}

/** Next stored row after a code email was successfully sent. */
export function nextRowAfterSend(row: RateLimitRow | null, nowMs: number): RateLimitRow {
  const start = row ? windowStartMs(row.sendWindowStart) : null;
  const inWindow = row !== null && start !== null && nowMs - start < SEND_WINDOW_MS;
  return {
    sendCount: inWindow ? row.sendCount + 1 : 1,
    sendWindowStart: inWindow ? row.sendWindowStart : new Date(nowMs).toISOString(),
    // A fresh code resets the guess counter.
    failedVerifyAttempts: 0,
    verifyWindowStart: new Date(nowMs).toISOString(),
  };
}

/** Whether another verify guess may be attempted against the current code. */
export function evaluateVerifyLimit(
  row: RateLimitRow | null,
  nowMs: number
): { allowed: boolean; remainingAttempts: number } {
  const start = row ? windowStartMs(row.verifyWindowStart) : null;
  // No row, or the code's window has expired: the code is dead anyway, and
  // the next send resets the counter — do not block on stale attempts.
  if (!row || start === null || nowMs - start >= VERIFY_WINDOW_MS) {
    return { allowed: true, remainingAttempts: MAX_VERIFY_ATTEMPTS_PER_CODE };
  }
  const remaining = MAX_VERIFY_ATTEMPTS_PER_CODE - row.failedVerifyAttempts;
  return { allowed: remaining > 0, remainingAttempts: Math.max(0, remaining) };
}

/** Next stored row after a failed verify guess. */
export function nextRowAfterFailedVerify(row: RateLimitRow | null, nowMs: number): RateLimitRow {
  const start = row ? windowStartMs(row.verifyWindowStart) : null;
  const inWindow = row !== null && start !== null && nowMs - start < VERIFY_WINDOW_MS;
  return {
    sendCount: row?.sendCount ?? 0,
    sendWindowStart: row?.sendWindowStart ?? null,
    failedVerifyAttempts: inWindow ? row.failedVerifyAttempts + 1 : 1,
    verifyWindowStart: inWindow ? row.verifyWindowStart : new Date(nowMs).toISOString(),
  };
}

// --- Async helpers over a RateLimitStore ------------------------------------

/** Check the send limit. Does not mutate state. */
export async function checkSendLimit(
  store: RateLimitStore,
  email: string,
  purpose: EmailCodePurpose,
  nowMs: number
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const row = await store.load(email, purpose);
  return evaluateSendLimit(row, nowMs);
}

/** Record a code email that was actually delivered. Call after a successful send. */
export async function recordSuccessfulSend(
  store: RateLimitStore,
  email: string,
  purpose: EmailCodePurpose,
  nowMs: number
): Promise<void> {
  const row = await store.load(email, purpose);
  await store.save(email, purpose, nextRowAfterSend(row, nowMs));
}

/** Check the verify-attempt limit. Does not mutate state. */
export async function checkVerifyLimit(
  store: RateLimitStore,
  email: string,
  purpose: EmailCodePurpose,
  nowMs: number
): Promise<{ allowed: boolean; remainingAttempts: number }> {
  const row = await store.load(email, purpose);
  return evaluateVerifyLimit(row, nowMs);
}

/**
 * Record a failed verify guess. Returns whether the code is now exhausted
 * (caller must invalidate the code and tell the user to request a new one).
 */
export async function recordFailedVerifyAttempt(
  store: RateLimitStore,
  email: string,
  purpose: EmailCodePurpose,
  nowMs: number
): Promise<{ attemptsUsed: number; codeExhausted: boolean }> {
  const row = await store.load(email, purpose);
  const next = nextRowAfterFailedVerify(row, nowMs);
  await store.save(email, purpose, next);
  return {
    attemptsUsed: next.failedVerifyAttempts,
    codeExhausted: next.failedVerifyAttempts >= MAX_VERIFY_ATTEMPTS_PER_CODE,
  };
}

/** Clear all limit state for an email/purpose (call after a successful verify). */
export async function clearRateLimit(
  store: RateLimitStore,
  email: string,
  purpose: EmailCodePurpose
): Promise<void> {
  await store.remove(email, purpose);
}

// --- Supabase-backed store (Edge Functions only) ----------------------------

/** Minimal shape of the service-role client this factory needs. */
export type RateLimitDbClient = {
  from(table: string): any; // eslint-disable-line @typescript-eslint/no-explicit-any
};

export function createSupabaseRateLimitStore(admin: RateLimitDbClient): RateLimitStore {
  return {
    async load(email, purpose) {
      const { data, error } = await admin
        .from('email_code_rate_limits')
        .select('send_count, send_window_start, failed_verify_attempts, verify_window_start')
        .eq('email', email)
        .eq('purpose', purpose)
        .maybeSingle();
      if (error || !data) return null;
      return {
        sendCount: data.send_count ?? 0,
        sendWindowStart: data.send_window_start ?? null,
        failedVerifyAttempts: data.failed_verify_attempts ?? 0,
        verifyWindowStart: data.verify_window_start ?? null,
      };
    },
    async save(email, purpose, row) {
      await admin.from('email_code_rate_limits').upsert({
        email,
        purpose,
        send_count: row.sendCount,
        send_window_start: row.sendWindowStart,
        failed_verify_attempts: row.failedVerifyAttempts,
        verify_window_start: row.verifyWindowStart,
        updated_at: new Date().toISOString(),
      });
    },
    async remove(email, purpose) {
      await admin.from('email_code_rate_limits').delete().eq('email', email).eq('purpose', purpose);
    },
  };
}
