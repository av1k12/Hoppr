/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canTransitionOrder,
  isOrderActive,
  isOrderMatchable,
  isOrderTerminal,
  nextOrderStatuses,
} from '../lib/orderStateMachine.ts';
import type { OrderStatus } from '../types/database.ts';

describe('order state machine', () => {
  it('follows the happy path awaiting_payment -> pending_match -> matched -> picked_up -> arrived -> delivered', () => {
    const path: OrderStatus[] = [
      'awaiting_payment',
      'pending_match',
      'matched',
      'picked_up',
      'arrived',
      'delivered',
    ];
    for (let i = 0; i < path.length - 1; i++) {
      assert.equal(canTransitionOrder(path[i], path[i + 1]), true, `${path[i]} -> ${path[i + 1]}`);
    }
  });

  it('allows cancellation from every non-terminal status except delivered', () => {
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

  it('rejects skips, backwards moves, and exits from terminal states', () => {
    assert.equal(canTransitionOrder('pending_match', 'picked_up'), false);
    assert.equal(canTransitionOrder('picked_up', 'delivered'), false);
    assert.equal(canTransitionOrder('arrived', 'picked_up'), false);
    assert.equal(canTransitionOrder('delivered', 'pending_match'), false);
    assert.equal(canTransitionOrder('cancelled', 'pending_match'), false);
    assert.equal(canTransitionOrder('awaiting_payment', 'matched'), false);
    assert.equal(canTransitionOrder('awaiting_payment', 'delivered'), false);
  });

  it('allows the walker release matched -> pending_match (back to the pool)', () => {
    assert.equal(canTransitionOrder('matched', 'pending_match'), true);
    assert.equal(canTransitionOrder('picked_up', 'pending_match'), false);
    assert.equal(canTransitionOrder('arrived', 'pending_match'), false);
  });

  it('reports the exact legal next statuses', () => {
    assert.deepEqual(nextOrderStatuses('awaiting_payment'), ['pending_match', 'cancelled']);
    assert.deepEqual(nextOrderStatuses('matched'), ['picked_up', 'pending_match', 'cancelled']);
    assert.deepEqual(nextOrderStatuses('arrived'), ['delivered', 'cancelled']);
    assert.deepEqual(nextOrderStatuses('delivered'), []);
    assert.deepEqual(nextOrderStatuses('cancelled'), []);
  });

  it('marks delivered and cancelled terminal, and nothing else', () => {
    const all: OrderStatus[] = [
      'awaiting_payment',
      'pending_match',
      'matched',
      'picked_up',
      'arrived',
      'delivered',
      'cancelled',
    ];
    assert.deepEqual(
      all.filter(isOrderTerminal),
      ['delivered', 'cancelled']
    );
  });

  it('marks matched/picked_up/arrived active (walker carrying)', () => {
    assert.deepEqual(
      (['awaiting_payment', 'pending_match', 'matched', 'picked_up', 'arrived'] as OrderStatus[]).filter(
        isOrderActive
      ),
      ['matched', 'picked_up', 'arrived']
    );
  });

  it('only pending_match is matchable', () => {
    const all: OrderStatus[] = [
      'awaiting_payment',
      'pending_match',
      'matched',
      'picked_up',
      'arrived',
      'delivered',
      'cancelled',
    ];
    assert.deepEqual(all.filter(isOrderMatchable), ['pending_match']);
  });
});
