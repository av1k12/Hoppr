/**
 * Pure helpers for the handoff-PIN reset and lockout visibility.
 *
 * The lockout itself lives in supabase/functions/complete-delivery
 * (5 wrong guesses in 10 minutes -> 429). What was missing: both sides
 * were blind to it, and the requester had no reset action (PATCH
 * pickup_code -> 403). The reset-pickup-code Edge Function generates a
 * new code server-side and clears the delivery_pin_attempts row; the
 * pin-lockout-status Edge Function reports the lockout state to either
 * party. These helpers format that state for the UI and are unit-tested
 * in plain Node.
 */

import { evaluatePinLockout, PIN_ATTEMPT_WINDOW_MS, type PinAttemptRow } from './pinLogic.ts';

/** A fresh handoff PIN is exactly 4 digits, like the original. */
export function isValidPickupCode(code: string): boolean {
  return /^\d{4}$/.test(code);
}

/** "PIN locked until HH:MM" in the device's local time. */
export function formatLockedUntil(lockedUntilMs: number): string {
  const date = new Date(lockedUntilMs);
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  const ampm = hours < 12 ? 'AM' : 'PM';
  return `${hour12}:${String(minutes).padStart(2, '0')} ${ampm}`;
}

export type PinLockoutDisplay = {
  locked: boolean;
  failedAttempts: number;
  /** Epoch ms the lockout lifts, or null when not locked. */
  lockedUntilMs: number | null;
  /** "PIN locked until 9:41 PM", or null when not locked. */
  lockedMessage: string | null;
};

/** UI-facing lockout state from a delivery_pin_attempts row. */
export function describePinLockout(
  row: PinAttemptRow | null,
  nowMs: number
): PinLockoutDisplay {
  const lockout = evaluatePinLockout(row, nowMs);
  if (!lockout.locked) {
    return {
      locked: false,
      failedAttempts: lockout.failedAttempts,
      lockedUntilMs: null,
      lockedMessage: null,
    };
  }
  const windowStartMs = row?.windowStartedAtMs ?? nowMs;
  const lockedUntilMs = windowStartMs + PIN_ATTEMPT_WINDOW_MS;
  return {
    locked: true,
    failedAttempts: lockout.failedAttempts,
    lockedUntilMs,
    lockedMessage: `PIN locked until ${formatLockedUntil(lockedUntilMs)}`,
  };
}
