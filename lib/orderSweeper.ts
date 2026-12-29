/**
 * Pure decision logic for supabase/functions/sweep-stale-orders/index.ts.
 *
 * DoorDash-style clocks for live orders (migration
 * 20261223220000_delivery_edge_cases.sql added the timestamps this reads):
 *
 * - arrived, 5+ min with no handoff: nudge once — prompt the walker to
 *   leave-at-door / contact the requester, and tell the requester the
 *   walker is waiting. `arrived_nudge_sent_at` makes it once-only.
 * - matched, 10+ min with no pickup: send the walker an "Are you still
 *   there?" check-in (`matched_checkin_sent_at`). The walker has 5
 *   minutes to tap "I'm here" in the app; answering clears the check-in
 *   and records `matched_checkin_answered_at`, and the next check-in
 *   comes 10 minutes after the answer. Only if the check-in goes
 *   unanswered for 5 minutes does the order auto-release to
 *   pending_match with a no-show strike on the walker, and the requester
 *   is notified.
 * - picked_up / arrived, no walker location update for 5+ min: flag the
 *   order walker-offline (walker_offline_at) so the requester sees it and
 *   gets a cancel-WITH-refund offer (the stalled-walker exception in
 *   refund-order). A missing location row means "cannot judge", not
 *   "stalled" — the walker may simply have no live walk.
 *
 * This module decides; the Edge Function performs the side effects
 * (updates, strikes, pushes). Thresholds live here and in the function —
 * keep the two in sync.
 */

import type { OrderStatus } from '../types/database.ts';

/** Minutes a walker may wait at the dropoff before the nudge fires. */
export const ARRIVED_NUDGE_AFTER_MINUTES = 5;
/** Minutes a matched order may sit before the walker gets the check-in. */
export const MATCHED_CHECKIN_AFTER_MINUTES = 10;
/** Minutes a walker has to answer the check-in before auto-release. */
export const MATCHED_CHECKIN_GRACE_MINUTES = 5;
/** Minutes without a walker location update before the walker is stale. */
export const WALKER_STALE_AFTER_MINUTES = 5;

export function minutesBetweenMs(earlierMs: number, laterMs: number): number {
  return (laterMs - earlierMs) / 60000;
}

/** (a) Whether an arrived order is due its one-time waiting nudge. */
export function shouldNudgeArrived(input: {
  orderStatus: OrderStatus;
  arrivedAtMs: number | null;
  arrivedNudgeSentAtMs: number | null;
  nowMs: number;
}): boolean {
  if (input.orderStatus !== 'arrived') return false;
  if (input.arrivedNudgeSentAtMs !== null) return false;
  if (input.arrivedAtMs === null) return false;
  return (
    minutesBetweenMs(input.arrivedAtMs, input.nowMs) >= ARRIVED_NUDGE_AFTER_MINUTES
  );
}

/**
 * (b1) Whether a matched order is due its "Are you still there?"
 * check-in: 10+ minutes since matched, no check-in outstanding, and
 * no answer in the last 10 minutes (an answer restarts the clock).
 */
export function shouldSendMatchedCheckin(input: {
  orderStatus: OrderStatus;
  matchedAtMs: number | null;
  checkinSentAtMs: number | null;
  checkinAnsweredAtMs: number | null;
  nowMs: number;
}): boolean {
  if (input.orderStatus !== 'matched') return false;
  if (input.matchedAtMs === null) return false;
  if (input.checkinSentAtMs !== null) return false;
  if (
    input.checkinAnsweredAtMs !== null &&
    minutesBetweenMs(input.checkinAnsweredAtMs, input.nowMs) < MATCHED_CHECKIN_AFTER_MINUTES
  ) {
    return false;
  }
  return (
    minutesBetweenMs(input.matchedAtMs, input.nowMs) >= MATCHED_CHECKIN_AFTER_MINUTES
  );
}

/**
 * (b2) Whether a matched order is a no-show (auto-release + strike):
 * the check-in was sent and went unanswered for 5+ minutes. Answering
 * clears the check-in, so an answered check-in can never release.
 */
export function shouldNoShowMatched(input: {
  orderStatus: OrderStatus;
  checkinSentAtMs: number | null;
  nowMs: number;
}): boolean {
  if (input.orderStatus !== 'matched') return false;
  if (input.checkinSentAtMs === null) return false;
  return (
    minutesBetweenMs(input.checkinSentAtMs, input.nowMs) >= MATCHED_CHECKIN_GRACE_MINUTES
  );
}

/**
 * (c) Whether a walker carrying an order is stale. `lastLocationAtMs`
 * is null when the walker has no live walk row at all — that is
 * "cannot judge", not stalled.
 */
export function shouldFlagWalkerStale(input: {
  orderStatus: OrderStatus;
  lastLocationAtMs: number | null;
  walkerOfflineAtMs: number | null;
  nowMs: number;
}): boolean {
  if (input.orderStatus !== 'picked_up' && input.orderStatus !== 'arrived') {
    return false;
  }
  if (input.walkerOfflineAtMs !== null) return false;
  if (input.lastLocationAtMs === null) return false;
  return (
    minutesBetweenMs(input.lastLocationAtMs, input.nowMs) >= WALKER_STALE_AFTER_MINUTES
  );
}
