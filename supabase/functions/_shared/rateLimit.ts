/**
 * Rate limiting + attempt limits for the 4-digit email-code endpoints
 * (send-campus-code, verify-campus-code, send-password-reset-code,
 * reset-password-with-code) AND the global backstop (see "Global rate
 * limit" below): one generous per-user budget shared across every
 * endpoint, plus per-user / per-IP caps on code sends and verify
 * attempts, so a single bot account cannot loop the API thousands of
 * times an hour.
 *
 * Edge Functions are stateless, so limit state lives in Postgres
 * (tables `email_code_rate_limits` and `global_rate_limits`,
 * service-role only — see migrations 20261223150000 and
 * 20270102000000), never in memory.
 *
 * This module is intentionally dependency-free (no Deno or supabase-js
 * imports) so the pure decision logic can be unit-tested in plain Node.
 * Edge Functions use the async helpers with a `RateLimitStore` built from
 * the service-role client via `createSupabaseRateLimitStore`, or call the
 * atomic SQL guard via `checkGlobalRateLimit` with the service-role
 * client directly.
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

// --- Global rate limit (backstop against one bot hammering the API) ------

/**
 * Ceilings — generous on purpose; a real user must never hit them.
 * The hottest normal path is the Deliver poll: one RPC every 15s =
 * 40 requests / 10 min, so the per-user ceiling is 15x the poll rate.
 */
export const MAX_GLOBAL_REQUESTS_PER_USER_PER_10_MIN = 600;
/** Rolling window for the per-user global budget. */
export const GLOBAL_USER_WINDOW_MS = 10 * 60 * 1000;
/** Requests the Deliver poll makes per 10 minutes (one every 15s). */
export const DELIVER_POLL_REQUESTS_PER_10_MIN = 40;
/** Max code emails one signed-in account may request, all addresses. */
export const MAX_CODE_SENDS_PER_USER_PER_HOUR = 20;
/** Rolling window for the per-user code-send cap. */
export const CODE_SEND_USER_WINDOW_MS = 60 * 60 * 1000;
/** Max code emails sent from one IP per hour (account-rotation layer). */
export const MAX_CODE_SENDS_PER_IP_PER_HOUR = 600;
/** Max verify guesses from one IP per hour (across many codes). */
export const MAX_VERIFY_ATTEMPTS_PER_IP_PER_HOUR = 600;
/** Rolling window for the per-IP code caps. */
export const CODE_IP_WINDOW_MS = 60 * 60 * 1000;

/** Bucket key for the shared per-user budget (all endpoints, incl. RPCs). */
export function globalUserLimitKey(userId: string): string {
  return `user:${userId}`;
}

/** Bucket key for one account's code sends, all addresses and purposes. */
export function codeSendUserLimitKey(userId: string): string {
  return `user-send:${userId}`;
}

/** Bucket key for code sends from one IP address. */
export function codeSendIpLimitKey(ip: string): string {
  return `ip-send:${ip}`;
}

/** Bucket key for verify guesses from one IP address. */
export function verifyIpLimitKey(ip: string): string {
  return `ip-verify:${ip}`;
}

/**
 * Best-effort client IP from request headers. Supabase's gateway sets
 * x-forwarded-for (first entry is the caller); cf-connecting-ip is the
 * fallback. Returns null when neither is present — callers then enforce
 * the per-user legs only and skip the per-IP legs.
 */
export function clientIpFromHeaders(headers: {
  get(name: string): string | null;
}): string | null {
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const connecting = headers.get('cf-connecting-ip');
  if (connecting) {
    const trimmed = connecting.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

/**
 * Minimal shape of the service-role client the global-limit helpers
 * need: just the ability to call the atomic SQL guard. A supabase-js
 * client satisfies this structurally.
 */
export type GlobalRateLimitRpcClient = {
  rpc(
    fn: string,
    args: Record<string, unknown>
  ): Promise<{ data: unknown; error: unknown }>;
};

/**
 * Check one global-limit bucket against the atomic SQL guard
 * (`check_global_rate_limit`, migration 20270102000000). The guard
 * returns 0 when allowed, or the retry-after in seconds when limited.
 *
 * Fails OPEN on any guard error (e.g. the migration is not applied yet):
 * a missing limit table must never break real traffic. The error is
 * logged so a missing migration shows up in the function logs.
 */
export async function checkGlobalRateLimit(
  client: GlobalRateLimitRpcClient,
  key: string,
  limit: number,
  windowSeconds: number
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  try {
    const { data, error } = await client.rpc('check_global_rate_limit', {
      p_key: key,
      p_limit: limit,
      p_window_seconds: windowSeconds,
    });
    if (error || typeof data !== 'number') {
      console.error('check_global_rate_limit failed, failing open', error ?? data);
      return { allowed: true, retryAfterSeconds: 0 };
    }
    return { allowed: data === 0, retryAfterSeconds: data };
  } catch (err) {
    console.error('check_global_rate_limit threw, failing open', err);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

/** Check the shared per-user budget (600 requests / 10 min). */
export async function checkGlobalUserLimit(
  client: GlobalRateLimitRpcClient,
  userId: string
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  return checkGlobalRateLimit(
    client,
    globalUserLimitKey(userId),
    MAX_GLOBAL_REQUESTS_PER_USER_PER_10_MIN,
    GLOBAL_USER_WINDOW_MS / 1000
  );
}

/**
 * Check the code-send caps: per account first (20/hr across all
 * addresses), then per IP (600/hr) when the IP is known. Returns the
 * first denial, or allowed. The existing per-email cap (5/hr per
 * address) still applies on top of these, in the calling function.
 */
export async function checkCodeSendLimits(
  client: GlobalRateLimitRpcClient,
  userId: string,
  ip: string | null
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const userLimit = await checkCodeSendUserLimit(client, userId);
  if (!userLimit.allowed) return userLimit;
  if (ip) {
    return checkGlobalRateLimit(
      client,
      codeSendIpLimitKey(ip),
      MAX_CODE_SENDS_PER_IP_PER_HOUR,
      CODE_IP_WINDOW_MS / 1000
    );
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * Check only the per-account code-send leg (20/hr across all addresses).
 * Used by send-password-reset-code: that endpoint resolves the user by
 * email, so its per-IP leg runs before the lookup (unknown addresses
 * must consume IP quota too), and only this leg runs after it — calling
 * checkCodeSendLimits there would count the IP bucket twice per request.
 */
export async function checkCodeSendUserLimit(
  client: GlobalRateLimitRpcClient,
  userId: string
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  return checkGlobalRateLimit(
    client,
    codeSendUserLimitKey(userId),
    MAX_CODE_SENDS_PER_USER_PER_HOUR,
    CODE_SEND_USER_WINDOW_MS / 1000
  );
}

/**
 * Check the per-IP verify-attempt cap (600/hr across many codes). The
 * per-code guess cap (5) still applies on top of this, in the calling
 * function. Returns allowed when the IP is unknown.
 */
export async function checkVerifyIpLimit(
  client: GlobalRateLimitRpcClient,
  ip: string | null
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  if (!ip) return { allowed: true, retryAfterSeconds: 0 };
  return checkGlobalRateLimit(
    client,
    verifyIpLimitKey(ip),
    MAX_VERIFY_ATTEMPTS_PER_IP_PER_HOUR,
    CODE_IP_WINDOW_MS / 1000
  );
}
