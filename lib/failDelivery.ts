/**
 * Pure decision logic for supabase/functions/fail-delivery/index.ts.
 *
 * The walker "I can't complete this delivery" action and the "problem at
 * the restaurant" action. DoorDash-style defaults, chosen for the owner
 * to confirm:
 *
 * - cant_complete from matched: the food never left the restaurant, so
 *   the order goes back to the match pool (pending_match) for another
 *   walker. NO refund — the order is still fulfillable, and the
 *   requester can still cancel with a refund through the existing path.
 * - cant_complete from picked_up / arrived: the food is with the walker,
 *   so the order is unassigned and flagged for support review
 *   (flagged_for_support + support_flag). NO auto-refund post-pickup —
 *   that is a support decision, not an automatic one.
 * - restaurant_problem from matched: the restaurant cannot fulfil the
 *   order, so it is cancelled AND refunded automatically (the existing
 *   refund path, pre-pickup). From picked_up / arrived the food is
 *   already out the door, so this kind is a 409 — use cant_complete.
 *
 * This module decides; the Edge Function performs the side effects
 * (updates, Stripe refund, push to the requester). Keep the two in sync.
 */

import type { OrderStatus } from '../types/database.ts';

export type FailDeliveryKind = 'cant_complete' | 'restaurant_problem';

export type FailDeliveryDecision =
  | {
      ok: true;
      /** What the function does with the order. */
      outcome: 'released_to_pool' | 'flagged_for_support' | 'cancelled_and_refunded';
    }
  | { ok: false; status: 403 | 409; error: string };

export function decideFailDelivery(input: {
  kind: FailDeliveryKind;
  orderStatus: OrderStatus;
  callerIsWalker: boolean;
}): FailDeliveryDecision {
  if (!input.callerIsWalker) {
    return {
      ok: false,
      status: 403,
      error: 'Only the matched walker can report a problem with this delivery.',
    };
  }

  if (input.kind === 'restaurant_problem') {
    if (input.orderStatus === 'matched') {
      return { ok: true, outcome: 'cancelled_and_refunded' };
    }
    return {
      ok: false,
      status: 409,
      error:
        input.orderStatus === 'picked_up' || input.orderStatus === 'arrived'
          ? 'The food is already picked up. Use "I can\'t complete this delivery" instead — support will review it.'
          : `Order is ${input.orderStatus} and has no restaurant problem to report.`,
    };
  }

  // cant_complete
  switch (input.orderStatus) {
    case 'matched':
      return { ok: true, outcome: 'released_to_pool' };
    case 'picked_up':
    case 'arrived':
      return { ok: true, outcome: 'flagged_for_support' };
    default:
      return {
        ok: false,
        status: 409,
        error: `Order is ${input.orderStatus} and cannot be failed.`,
      };
  }
}
