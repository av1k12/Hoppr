/**
 * Pure actor-authorization rules for order status transitions.
 *
 * This module mirrors the actor checks in the Postgres trigger
 * `orders_enforce_status_transition` (migration
 * 20261223160000_hardening_server_enforcement.sql), which sits on top of
 * the edge map in lib/orderStateMachine.ts:
 *
 * - `delivered` is service-role only — a direct client UPDATE to delivered
 *   is rejected even though arrived -> delivered is a legal edge, so the
 *   handoff PIN in complete-delivery cannot be bypassed;
 * - the service role (webhook, confirm-order-payment, refund-order,
 *   complete-delivery) has already proven the move server-side, so the
 *   transition map is its only check;
 * - authenticated callers must be the right party for the move: only the
 *   requester may cancel; awaiting_payment -> pending_match needs the
 *   requester on an order Stripe has already marked paid; only the
 *   accepting walker may match; only the matched walker may release (and
 *   the release must clear walker_id); only the matched walker may
 *   advance to picked_up / arrived.
 *
 * The trigger is the live enforcement point; this module exists so the
 * rules are unit-testable in plain Node. Keep the two in sync.
 */

import type { OrderStatus, PaymentStatus } from '../types/database.ts';
import { canTransitionOrder } from './orderStateMachine.ts';

export type TransitionAuthorization =
  | { allowed: true }
  | { allowed: false; reason: string };

export type TransitionActorInput = {
  oldStatus: OrderStatus;
  newStatus: OrderStatus;
  requesterId: string;
  /** walker_id on the order before the update. */
  oldWalkerId: string | null;
  /** walker_id the update would set (undefined when the update does not touch it). */
  newWalkerId?: string | null;
  paymentStatus?: PaymentStatus | null;
  /** Authenticated caller's id; null when there is no authenticated caller. */
  callerId: string | null;
  /** True when the caller is the service role (or postgres). */
  isServiceRole: boolean;
};

export function authorizeOrderTransition(input: TransitionActorInput): TransitionAuthorization {
  const { oldStatus, newStatus } = input;

  // Non-status updates (tip, rating, photos) pass straight through.
  if (oldStatus === newStatus) return { allowed: true };

  // Legal transitions. Mirrors lib/orderStateMachine.ts.
  if (!canTransitionOrder(oldStatus, newStatus)) {
    return { allowed: false, reason: `illegal order status transition ${oldStatus} -> ${newStatus}` };
  }

  // `delivered` is only ever written by the service role.
  if (newStatus === 'delivered' && !input.isServiceRole) {
    return {
      allowed: false,
      reason: 'delivered may only be set by the complete-delivery Edge Function',
    };
  }

  // Service-role callers have already proven the move server-side.
  if (input.isServiceRole) return { allowed: true };

  const callerId = input.callerId;
  if (callerId === null) {
    return { allowed: false, reason: 'an authenticated caller is required' };
  }

  if (newStatus === 'cancelled') {
    if (input.requesterId !== callerId) {
      return { allowed: false, reason: 'only the requester may cancel an order' };
    }
    return { allowed: true };
  }

  if (oldStatus === 'awaiting_payment' && newStatus === 'pending_match') {
    // Only the requester, and only once Stripe has actually marked the
    // order paid. An unpaid order can never be flipped into the match
    // pool this way.
    if (input.requesterId !== callerId || input.paymentStatus !== 'paid') {
      return { allowed: false, reason: 'only a paid order may enter the match pool' };
    }
    return { allowed: true };
  }

  if (oldStatus === 'pending_match' && newStatus === 'matched') {
    if (input.newWalkerId !== callerId) {
      return { allowed: false, reason: 'only the accepting walker may match an order' };
    }
    return { allowed: true };
  }

  if (oldStatus === 'matched' && newStatus === 'pending_match') {
    // Walker release: the walker gives the order back to the pool.
    if (input.oldWalkerId !== callerId || input.newWalkerId !== null) {
      return { allowed: false, reason: 'only the matched walker may release an order' };
    }
    return { allowed: true };
  }

  if (newStatus === 'picked_up' || newStatus === 'arrived') {
    if (input.oldWalkerId !== callerId) {
      return { allowed: false, reason: 'only the matched walker may advance an order' };
    }
    return { allowed: true };
  }

  // No other legal edge reaches here.
  return { allowed: false, reason: `no actor rule allows ${oldStatus} -> ${newStatus}` };
}
