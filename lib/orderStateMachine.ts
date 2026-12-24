/**
 * Order lifecycle state machine.
 *
 * Pure logic only — no React Native, Supabase, or network access — so it can
 * be unit-tested in plain Node. The transitions mirror what the app and the
 * Stripe webhook actually enforce with guarded `.eq('status', ...)` /
 * `.in('status', ...)` updates:
 *
 *   awaiting_payment -> pending_match  (webhook / confirm-order-payment: PaymentIntent succeeded)
 *   awaiting_payment -> cancelled     (payment sheet cancelled / failed)
 *   pending_match    -> matched       (walker accepts, lib/matching.ts)
 *   pending_match    -> cancelled     (requester cancels)
 *   matched          -> picked_up     (walker confirms pickup)
 *   matched          -> pending_match (walker releases the order back to the pool)
 *   matched          -> cancelled     (requester cancels)
 *   picked_up        -> arrived       (walker arrives at the dropoff)
 *   picked_up        -> cancelled     (requester cancels)
 *   arrived          -> delivered     (complete-delivery Edge Function, after the handoff PIN)
 *   arrived          -> cancelled     (requester cancels)
 *   delivered, cancelled are terminal.
 *
 * The same map is enforced server-side by the
 * orders_enforce_status_transition trigger (migration
 * 20261223160000_hardening_server_enforcement.sql), which additionally
 * requires the service role for `delivered` and checks the actor for each
 * move — keep the two in sync.
 */
import type { OrderStatus } from '@/types/database';

/** Statuses an order can still move out of; delivered/cancelled are terminal. */
export const ORDER_TERMINAL_STATUSES: readonly OrderStatus[] = ['delivered', 'cancelled'];

/** Statuses where a walker is actively carrying (or about to carry) an order. */
export const ORDER_ACTIVE_STATUSES: readonly OrderStatus[] = ['matched', 'picked_up', 'arrived'];

const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  awaiting_payment: ['pending_match', 'cancelled'],
  pending_match: ['matched', 'cancelled'],
  matched: ['picked_up', 'pending_match', 'cancelled'],
  picked_up: ['arrived', 'cancelled'],
  arrived: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

/** The statuses `from` may legally move to next. */
export function nextOrderStatuses(from: OrderStatus): readonly OrderStatus[] {
  return ORDER_TRANSITIONS[from];
}

/** Whether the app/server ever allows a `from` -> `to` transition. */
export function canTransitionOrder(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

/** Whether the order is finished and can never move again. */
export function isOrderTerminal(status: OrderStatus): boolean {
  return (ORDER_TERMINAL_STATUSES as readonly OrderStatus[]).includes(status);
}

/** Whether a walker is actively carrying (or about to carry) the order. */
export function isOrderActive(status: OrderStatus): boolean {
  return (ORDER_ACTIVE_STATUSES as readonly OrderStatus[]).includes(status);
}

/** Whether walkers may be offered this order (only while it waits for a match). */
export function isOrderMatchable(status: OrderStatus): boolean {
  return status === 'pending_match';
}
