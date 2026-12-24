/**
 * Pure decision logic for supabase/functions/complete-delivery/index.ts.
 *
 * Mirrors the function's request flow exactly — walker check, then the
 * unattended-drop branch, then the PIN-handoff branch — so the security
 * decisions (who may complete, from which statuses, with what proof, and
 * when the brute-force lockout fires) are unit-testable in plain Node
 * without HTTP, Deno, or a live database.
 *
 * This module decides; the Edge Function performs the side effects
 * (recording a wrong guess, clearing the counter, updating the order).
 * The unattended photo is one of those side effects: this module only
 * checks that a photo URL was supplied, and the Edge Function verifies
 * server-side that it is a real dropoff-photos upload for this order
 * before delivering. Keep the two in sync.
 */

import type { OrderStatus } from '../types/database.ts';
import {
  evaluatePinLockout,
  isPinDeliverable,
  isUnattendedDeliverable,
  isValidPinFormat,
  normalizePinInput,
  pinsMatch,
  type PinAttemptRow,
} from './pinLogic.ts';

export type DeliveryDecision =
  | { ok: true; mode: 'pin' | 'unattended' }
  | {
      ok: false;
      /** HTTP status the Edge Function returns for this failure. */
      status: 400 | 403 | 409 | 429;
      error: string;
      /** Seconds until the PIN lockout lifts (429 only). */
      retryAfterSeconds?: number;
    };

export type DeliveryCompletionInput = {
  orderStatus: OrderStatus;
  /** Whether the caller is the order's matched walker. */
  callerIsWalker: boolean;
  /** True when the caller chose the unattended door drop. */
  unattended: boolean;
  dropoffPhotoUrl?: string | null;
  /** Raw pickup_code from the request body (any JSON value). */
  enteredPin?: unknown;
  /** Stored pickup_code from the order row. */
  storedPin?: string | null;
  /** Current wrong-guess counter for this order, if any. */
  pinAttempts: PinAttemptRow | null;
  nowMs: number;
};

export function decideDeliveryCompletion(input: DeliveryCompletionInput): DeliveryDecision {
  if (!input.callerIsWalker) {
    return { ok: false, status: 403, error: 'Only the matched walker can complete this delivery.' };
  }

  // --- Unattended door drop (requester unresponsive, photo proof) ---
  if (input.unattended) {
    if (!isUnattendedDeliverable(input.orderStatus)) {
      return {
        ok: false,
        status: 409,
        error: `Order is ${input.orderStatus}. Mark that you have arrived before leaving the order at the door.`,
      };
    }
    const photoUrl = typeof input.dropoffPhotoUrl === 'string' ? input.dropoffPhotoUrl.trim() : '';
    if (!photoUrl) {
      return {
        ok: false,
        status: 400,
        error: 'A drop-off photo is required to leave an order at the door.',
      };
    }
    return { ok: true, mode: 'unattended' };
  }

  // --- PIN handoff ---
  const entered = normalizePinInput(input.enteredPin);
  if (!isValidPinFormat(entered)) {
    return {
      ok: false,
      status: 400,
      error: 'Enter the 4-digit handoff PIN from the requester.',
    };
  }
  if (!isPinDeliverable(input.orderStatus)) {
    return {
      ok: false,
      status: 409,
      error: `Order is ${input.orderStatus}. Mark that you have arrived before completing the handoff.`,
    };
  }

  const lockout = evaluatePinLockout(input.pinAttempts, input.nowMs);
  if (lockout.locked) {
    return {
      ok: false,
      status: 429,
      error: 'Too many wrong PIN attempts. Ask the requester for the code and try again in a few minutes.',
      retryAfterSeconds: lockout.retryAfterSeconds,
    };
  }

  if (!pinsMatch(entered, input.storedPin)) {
    return {
      ok: false,
      status: 403,
      error: 'That PIN does not match this order. Ask the requester for the 4-digit code.',
    };
  }

  return { ok: true, mode: 'pin' };
}
