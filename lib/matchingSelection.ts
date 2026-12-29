/**
 * Client-side order selection for matching.
 *
 * Pure logic only — no React Native, Supabase, or network access — so it can
 * be unit-tested in plain Node.
 *
 * The Postgres RPC `find_orders_within_detour` returns pending orders
 * within the walker's detour tolerance, oldest first. This module covers
 * the client-side half of matching: filter that list down to what this
 * walker may still be shown, cap it so the list stays scrollable instead
 * of spamming the walker, and sort it by detour so the closest drops
 * sit at the top.
 */
import type { Order } from '@/types/database';

/** How many eligible orders the walker ever sees at once. */
export const ELIGIBLE_ORDERS_LIMIT = 20;

/** One row of the walker's eligible-orders list. */
export type EligibleOrderRow = {
  order: Order;
  restaurantName: string;
  dropoffName: string;
  payoutCents: number;
  /** Metres from the walker's destination to the dropoff; null when unknown. */
  detourMeters: number | null;
  /** Whole minutes the order has waited since it was placed. */
  waitingMinutes: number;
};

/**
 * Keep the candidate orders this walker may still be shown: not in the
 * walker's excluded set (already seen / dismissed) and not previously
 * declined by this walker. Capped so a busy campus never hands the
 * walker a hundred-row list. RPC order (oldest first) is preserved.
 */
export function selectEligibleOrdersForWalker(
  candidates: readonly Order[],
  excludeIds: readonly string[] = [],
  walkerId?: string | null,
  limit: number = ELIGIBLE_ORDERS_LIMIT
): Order[] {
  const excluded = new Set(excludeIds);
  const kept: Order[] = [];
  for (const order of candidates) {
    if (kept.length >= limit) break;
    if (excluded.has(order.id)) continue;
    if (walkerId && order.declined_by?.includes(walkerId)) continue;
    kept.push(order);
  }
  return kept;
}

/**
 * Sort list rows for the walker: smallest detour first (best fit for
 * their route), then oldest first so a far drop that has waited longest
 * is not starved. Rows with an unknown detour sort last.
 */
export function sortEligibleOrders(rows: readonly EligibleOrderRow[]): EligibleOrderRow[] {
  return [...rows].sort((a, b) => {
    if (a.detourMeters !== null && b.detourMeters !== null) {
      if (a.detourMeters !== b.detourMeters) return a.detourMeters - b.detourMeters;
    } else if (a.detourMeters !== null) {
      return -1;
    } else if (b.detourMeters !== null) {
      return 1;
    }
    return Date.parse(a.order.created_at) - Date.parse(b.order.created_at);
  });
}
