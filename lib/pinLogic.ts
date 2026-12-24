/**
 * Pure handoff-PIN logic for the delivery handoff.
 *
 * This module is a faithful, dependency-free extraction of the PIN rules
 * enforced by supabase/functions/complete-delivery/index.ts, so they can be
 * unit-tested in plain Node without HTTP, Deno, or a live database:
 *
 * - the PIN is exactly 4 digits (the function rejects anything else with
 *   400 before it ever compares);
 * - the entered PIN is compared to the stored pickup_code in constant
 *   time, so a wrong guess leaks nothing about which digit differs;
 * - 5 wrong guesses within 10 minutes lock the order out (429) until the
 *   window passes; a correct PIN clears the counter.
 *
 * The Edge Function is the live enforcement point and currently carries
 * its own inline copy of this logic (it cannot import from lib/ — the
 * functions directory deploys standalone). Keep the two in sync: if a
 * constant or rule changes here, change it there too, and vice versa.
 */

import type { OrderStatus } from '../types/database.ts';

/** Max wrong-PIN guesses per order before the function locks out. */
export const MAX_PIN_ATTEMPTS = 5;
/** Rolling window for the wrong-PIN limit. */
export const PIN_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
/** Statuses a PIN handoff may complete from: arrived only. A walker must
 * arrive before delivering — the status trigger only allows
 * arrived -> delivered, so completing from picked_up would fail there. */
export const PIN_DELIVERABLE_STATUSES: readonly OrderStatus[] = ['arrived'];
/** Statuses an unattended door drop may complete from: arrived only, same
 * rule as the PIN handoff. The Edge Function additionally verifies the
 * drop-off photo is a real dropoff-photos upload for the order. */
export const UNATTENDED_STATUSES: readonly OrderStatus[] = ['arrived'];

/**
 * Constant-time string equality: compares every character and only then
 * reports, so the time taken does not reveal how many characters matched.
 * Different lengths fail immediately (length itself is not secret here —
 * the stored code is always 4 digits when set).
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** Trim user input; anything that is not a string becomes ''. */
export function normalizePinInput(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Whether the entered value is a well-formed 4-digit PIN. */
export function isValidPinFormat(pin: string): boolean {
  return /^\d{4}$/.test(pin);
}

/** Whether a PIN handoff may complete an order in this status. */
export function isPinDeliverable(status: OrderStatus): boolean {
  return (PIN_DELIVERABLE_STATUSES as readonly OrderStatus[]).includes(status);
}

/** Whether an unattended door drop may complete an order in this status. */
export function isUnattendedDeliverable(status: OrderStatus): boolean {
  return (UNATTENDED_STATUSES as readonly OrderStatus[]).includes(status);
}

/**
 * Whether the entered PIN matches the stored pickup code. The stored code
 * is coerced the same way the Edge Function does (`String(order.pickup_code
 * ?? '')`): a missing/empty stored code never matches, and a stored code
 * that is not 4 digits can never match a well-formed entered PIN because
 * the lengths differ.
 */
export function pinsMatch(entered: string, storedCode: string | null | undefined): boolean {
  const stored = String(storedCode ?? '');
  return constantTimeEqual(entered, stored);
}

/** One row of the delivery_pin_attempts counter (service-role only). */
export type PinAttemptRow = {
  failedAttempts: number;
  /** Epoch ms the current window started, or null when no window exists. */
  windowStartedAtMs: number | null;
};

/** Whether another wrong guess is currently locked out. */
export function evaluatePinLockout(
  row: PinAttemptRow | null,
  nowMs: number
): { locked: boolean; retryAfterSeconds: number; failedAttempts: number } {
  const start = row?.windowStartedAtMs ?? null;
  const inWindow = start !== null && nowMs - start < PIN_ATTEMPT_WINDOW_MS;
  const failedAttempts = inWindow ? row?.failedAttempts ?? 0 : 0;
  if (failedAttempts < MAX_PIN_ATTEMPTS) {
    return { locked: false, retryAfterSeconds: 0, failedAttempts };
  }
  return {
    locked: true,
    // start is non-null here: inWindow is true whenever failedAttempts >= 5
    // could be counted, so the window start must exist.
    retryAfterSeconds: Math.max(1, Math.ceil((start! + PIN_ATTEMPT_WINDOW_MS - nowMs) / 1000)),
    failedAttempts,
  };
}

/** Next counter row after one more wrong guess. */
export function nextPinAttemptsAfterWrongGuess(
  row: PinAttemptRow | null,
  nowMs: number
): PinAttemptRow {
  const start = row?.windowStartedAtMs ?? null;
  const inWindow = start !== null && nowMs - start < PIN_ATTEMPT_WINDOW_MS;
  return {
    failedAttempts: inWindow ? (row?.failedAttempts ?? 0) + 1 : 1,
    windowStartedAtMs: inWindow ? start : nowMs,
  };
}
