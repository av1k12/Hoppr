/**
 * Pure logic for supabase/functions/release-order/index.ts.
 *
 * A matched order returns to the match pool (matched -> pending_match) and
 * the releasing walker is recorded in declined_by so the order is never
 * offered to them again (see lib/matchingSelection.ts). Only the matched
 * walker may release their own order, and only while it is still matched
 * — once the walker has picked up, the order can no longer be released.
 *
 * This module mirrors the function's checks so they are unit-testable in
 * plain Node; the Edge Function is the live enforcement point.
 */

import type { OrderStatus } from '../types/database.ts';

export type ReleaseDecision =
  | { ok: true }
  | { ok: false; status: 403 | 409; error: string };

export function canReleaseOrder(input: {
  orderStatus: OrderStatus;
  walkerId: string | null | undefined;
  callerId: string;
}): ReleaseDecision {
  if (input.walkerId !== input.callerId) {
    return { ok: false, status: 403, error: 'Only the matched walker can release this order.' };
  }
  if (input.orderStatus !== 'matched') {
    return {
      ok: false,
      status: 409,
      error: `Order is ${input.orderStatus} and cannot be released.`,
    };
  }
  return { ok: true };
}

/**
 * Append a walker to declined_by without duplicates, preserving the
 * existing order. A null/undefined prior list starts a fresh list.
 */
export function appendDeclinedWalker(
  prior: readonly string[] | null | undefined,
  walkerId: string
): string[] {
  const list = Array.isArray(prior) ? [...prior] : [];
  if (!list.includes(walkerId)) list.push(walkerId);
  return list;
}
