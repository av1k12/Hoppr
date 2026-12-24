/**
 * Pure decision logic for supabase/functions/sweep-stale-orders/index.ts.
 *
 * DoorDash-style clocks for live orders (migration
 * 20261223220000_delivery_edge_cases.sql added the timestamps this reads):
 *
 * - arrived, 5+ min with no handoff: nudge once — prompt the walker to
 *   leave-at-door / contact the requester, and tell the requester the
 *   walker is waiting. `arrived_nudge_sent_at` makes it once-only.
 * - matched, 10+ min with no pickup: auto-release to pending_match,
 *   record a no-show strike on the walker, notify the requester.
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
/** Minutes a matched order may sit before the walker is no-showed. */
export const MATCHED_NO_SHOW_AFTER_MINUTES = 10;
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

/** (b) Whether a matched order is a no-show (auto-release + strike). */
export function shouldNoShowMatched(input: {
  orderStatus: OrderStatus;
  matchedAtMs: number | null;
  nowMs: number;
}): boolean {
  if (input.orderStatus !== 'matched') return false;
  if (input.matchedAtMs === null) return false;
  return (
    minutesBetweenMs(input.matchedAtMs, input.nowMs) >= MATCHED_NO_SHOW_AFTER_MINUTES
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
