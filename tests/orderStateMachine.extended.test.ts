/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canTransitionOrder,
  isOrderActive,
  isOrderMatchable,
  isOrderTerminal,
  nextOrderStatuses,
  ORDER_ACTIVE_STATUSES,
  ORDER_TERMINAL_STATUSES,
} from '../lib/orderStateMachine.ts';
import type { OrderStatus } from '../types/database.ts';

const ALL_STATUSES: OrderStatus[] = [
  'awaiting_payment',
  'pending_match',
  'matched',
  'picked_up',
  'arrived',
  'delivered',
  'cancelled',
];

/** The full legal edge map — the single source of truth the DB trigger mirrors. */
const LEGAL: Record<OrderStatus, OrderStatus[]> = {
  awaiting_payment: ['pending_match', 'cancelled'],
  pending_match: ['matched', 'cancelled'],
  matched: ['picked_up', 'pending_match', 'cancelled'],
  picked_up: ['arrived', 'cancelled'],
  arrived: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

describe('order state machine — exhaustive transition matrix', () => {
  it('allows exactly the legal edges, and nothing else, across all 49 pairs', () => {
    for (const from of ALL_STATUSES) {
      for (const to of ALL_STATUSES) {
        const expected = LEGAL[from].includes(to);
        assert.equal(
          canTransitionOrder(from, to),
          expected,
          `${from} -> ${to} should be ${expected ? 'legal' : 'illegal'}`
        );
      }
    }
  });

  it('has no self-transitions: an order never moves to its own status', () => {
    for (const status of ALL_STATUSES) {
      assert.equal(canTransitionOrder(status, status), false, status);
    }
  });

  it('reports the exact legal next statuses for every status', () => {
    for (const status of ALL_STATUSES) {
      assert.deepEqual(nextOrderStatuses(status), LEGAL[status], status);
    }
  });

  it('never lets a delivered order move again, to any status', () => {
    for (const to of ALL_STATUSES) {
      assert.equal(canTransitionOrder('delivered', to), false, `delivered -> ${to}`);
    }
    assert.deepEqual(nextOrderStatuses('delivered'), []);
    assert.equal(isOrderTerminal('delivered'), true);
  });

  it('never lets a cancelled order move again, to any status', () => {
    for (const to of ALL_STATUSES) {
      assert.equal(canTransitionOrder('cancelled', to), false, `cancelled -> ${to}`);
    }
    assert.deepEqual(nextOrderStatuses('cancelled'), []);
    assert.equal(isOrderTerminal('cancelled'), true);
  });

  it('rejects every skip forward in the happy path', () => {
    const skips: [OrderStatus, OrderStatus][] = [
      ['awaiting_payment', 'matched'],
      ['awaiting_payment', 'picked_up'],
      ['awaiting_payment', 'arrived'],
      ['awaiting_payment', 'delivered'],
      ['pending_match', 'picked_up'],
      ['pending_match', 'arrived'],
      ['pending_match', 'delivered'],
      ['matched', 'arrived'],
      ['matched', 'delivered'],
      ['picked_up', 'delivered'],
    ];
    for (const [from, to] of skips) {
      assert.equal(canTransitionOrder(from, to), false, `${from} -> ${to}`);
    }
  });

  it('rejects every backwards move except the walker release', () => {
    const backwards: [OrderStatus, OrderStatus][] = [
      ['pending_match', 'awaiting_payment'],
      ['matched', 'awaiting_payment'],
      ['picked_up', 'matched'],
      ['picked_up', 'pending_match'],
      ['arrived', 'picked_up'],
      ['arrived', 'matched'],
      ['arrived', 'pending_match'],
      ['arrived', 'awaiting_payment'],
    ];
    for (const [from, to] of backwards) {
      assert.equal(canTransitionOrder(from, to), false, `${from} -> ${to}`);
    }
    // The one backwards move that exists: the walker release.
    assert.equal(canTransitionOrder('matched', 'pending_match'), true);
  });

  it('allows cancellation from every pre-terminal status and from no terminal one', () => {
    const cancellable: OrderStatus[] = [
      'awaiting_payment',
      'pending_match',
      'matched',
      'picked_up',
      'arrived',
    ];
    for (const status of cancellable) {
      assert.equal(canTransitionOrder(status, 'cancelled'), true, status);
    }
    assert.equal(canTransitionOrder('delivered', 'cancelled'), false);
    assert.equal(canTransitionOrder('cancelled', 'cancelled'), false);
  });

  it('exposes terminal and active sets that agree with the helpers', () => {
    assert.deepEqual([...ORDER_TERMINAL_STATUSES].sort(), ['cancelled', 'delivered']);
    assert.deepEqual([...ORDER_ACTIVE_STATUSES].sort(), ['arrived', 'matched', 'picked_up']);
    assert.deepEqual(ALL_STATUSES.filter(isOrderTerminal), ['delivered', 'cancelled']);
    assert.deepEqual(ALL_STATUSES.filter(isOrderActive), ['matched', 'picked_up', 'arrived']);
    assert.deepEqual(ALL_STATUSES.filter(isOrderMatchable), ['pending_match']);
  });

  it('a released order re-enters the match pool and can be matched again', () => {
    // matched -> pending_match -> matched is a full release-and-rematch loop.
    assert.equal(canTransitionOrder('matched', 'pending_match'), true);
    assert.equal(canTransitionOrder('pending_match', 'matched'), true);
    assert.equal(isOrderMatchable('pending_match'), true);
    // But a picked-up order can never go back to the pool.
    assert.equal(canTransitionOrder('picked_up', 'pending_match'), false);
    assert.equal(canTransitionOrder('arrived', 'pending_match'), false);
  });

  it('the happy path is the only route to delivered', () => {
    // delivered has exactly one inbound edge: arrived -> delivered.
    const inbound = ALL_STATUSES.filter((from) => canTransitionOrder(from, 'delivered'));
    assert.deepEqual(inbound, ['arrived']);
  });

  it('the match pool has exactly one inbound payment edge and one release edge', () => {
    const inbound = ALL_STATUSES.filter((from) => canTransitionOrder(from, 'pending_match'));
    assert.deepEqual(inbound, ['awaiting_payment', 'matched']);
  });
});
