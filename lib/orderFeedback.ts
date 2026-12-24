/**
 * Pure rules for post-delivery feedback and pre-pickup dropoff edits.
 *
 * Mirrors the database enforcement in migration
 * 20261223220000_delivery_edge_cases.sql, so the app can refuse bad input
 * before it ever talks to Supabase and the rules are unit-testable in
 * plain Node:
 *
 * - tip_amount is integer cents, 0..5000 ($50 MAX_CUSTOM_TIP_CENTS in
 *   app/(tabs)/two.tsx). The column is numeric(7,2); a tip is stored as
 *   the cent count (200 = 200c), the same unit payout-walker adds to the
 *   walker share. A tip set AFTER payout is NOT paid out (unchanged).
 * - rating / review_comment / a nonzero tip may only be SET on a
 *   delivered order. A tip of 0 is the column default, not a set tip.
 * - dropoff_name / dropoff_place_id / dropoff_lat / dropoff_lng may only
 *   change while the order is pending_match or matched. Post-pickup
 *   edits need walker consent — deliberately NOT implemented (owner
 *   decision).
 *
 * The trigger is the live enforcement point; this module exists for the
 * UI and for unit tests. Keep the two in sync.
 */

import type { OrderStatus } from '../types/database.ts';

/** Largest tip the UI offers, in cents ($50). Matches MAX_CUSTOM_TIP_CENTS. */
export const MAX_TIP_CENTS = 5000;
/** Smallest tip that counts as "set" (0 is the column default). */
export const MIN_TIP_CENTS = 0;

/** Whether a tip amount (integer cents) is submittable. */
export function isValidTipCents(tipCents: unknown): tipCents is number {
  return (
    typeof tipCents === 'number' &&
    Number.isInteger(tipCents) &&
    tipCents >= MIN_TIP_CENTS &&
    tipCents <= MAX_TIP_CENTS
  );
}

/** Statuses a feedback update (rating / review / tip) may be set on. */
export const FEEDBACK_STATUSES: readonly OrderStatus[] = ['delivered'];

/** Statuses a dropoff edit is allowed on (pre-pickup only). */
export const DROPOFF_EDIT_STATUSES: readonly OrderStatus[] = ['pending_match', 'matched'];

export type FeedbackWindowDecision =
  | { ok: true }
  | { ok: false; error: string };

/**
 * Whether setting feedback fields is allowed for an order in this status.
 * `feedbackChanged` is false when the update does not touch rating /
 * review_comment / tip_amount at all (or only writes tip 0, the default)
 * — those updates pass straight through, exactly like the trigger.
 */
export function canSetFeedback(input: {
  orderStatus: OrderStatus;
  feedbackChanged: boolean;
}): FeedbackWindowDecision {
  if (!input.feedbackChanged) return { ok: true };
  if (input.orderStatus === 'delivered') return { ok: true };
  return {
    ok: false,
    error: `Rating, review and tip can only be set on a delivered order (order is ${input.orderStatus}).`,
  };
}

/** Whether a feedback payload actually changes any feedback field. */
export function feedbackFieldsChanged(input: {
  oldTipCents: number | null | undefined;
  newTipCents: number | null | undefined;
  oldRating: number | null | undefined;
  newRating: number | null | undefined;
  oldReview: string | null | undefined;
  newReview: string | null | undefined;
}): boolean {
  const oldTip = input.oldTipCents ?? 0;
  const newTip = input.newTipCents ?? 0;
  // Clearing a tip back to 0 is not "setting" feedback (the trigger only
  // fires when the NEW row carries a nonzero tip, a rating, or a review).
  const tipSet = newTip !== oldTip && newTip !== 0;
  return (
    tipSet ||
    (input.newRating ?? null) !== (input.oldRating ?? null) ||
    (input.newReview ?? null) !== (input.oldReview ?? null)
  );
}

export type DropoffEditDecision =
  | { ok: true }
  | { ok: false; error: string };

/** Whether the dropoff may be edited for an order in this status. */
export function canEditDropoff(orderStatus: OrderStatus): DropoffEditDecision {
  if ((DROPOFF_EDIT_STATUSES as readonly OrderStatus[]).includes(orderStatus)) {
    return { ok: true };
  }
  return {
    ok: false,
    error: `Dropoff can only be changed before pickup (order is ${orderStatus}).`,
  };
}

export type DropoffEditInput = {
  name: string;
  lat: number | null;
  lng: number | null;
};

/** Validate a new dropoff (name required, coordinates finite when given). */
export function validateDropoffEdit(input: DropoffEditInput): DropoffEditDecision {
  if (!input.name.trim()) {
    return { ok: false, error: 'Enter a dropoff name.' };
  }
  for (const value of [input.lat, input.lng]) {
    if (value !== null && !Number.isFinite(value)) {
      return { ok: false, error: 'Dropoff coordinates are invalid.' };
    }
  }
  if (input.lat !== null && (input.lat < -90 || input.lat > 90)) {
    return { ok: false, error: 'Dropoff latitude is out of range.' };
  }
  if (input.lng !== null && (input.lng < -180 || input.lng > 180)) {
    return { ok: false, error: 'Dropoff longitude is out of range.' };
  }
  return { ok: true };
}
