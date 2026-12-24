/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { selectNextOrderForWalker } from '../lib/matchingSelection.ts';
import type { Order } from '../types/database.ts';

function makeOrder(id: string, overrides: Partial<Order> = {}): Order {
  return {
    id,
    requester_id: 'requester-1',
    pickup_code: '1234',
    status: 'pending_match',
    base_delivery_fee: 249,
    detour_fee: 0,
    platform_fee: 99,
    ...overrides,
  } as Order;
}

describe('matching selection (client-side half of find_orders_within_detour)', () => {
  const a = makeOrder('a');
  const b = makeOrder('b');
  const c = makeOrder('c');

  it('returns the first candidate in RPC (detour) order', () => {
    assert.equal(selectNextOrderForWalker([a, b, c])?.id, 'a');
  });

  it('returns null when there are no candidates', () => {
    assert.equal(selectNextOrderForWalker([]), null);
  });

  it('skips excluded ids and takes the next candidate', () => {
    assert.equal(selectNextOrderForWalker([a, b, c], ['a'])?.id, 'b');
    assert.equal(selectNextOrderForWalker([a, b, c], ['a', 'b'])?.id, 'c');
    assert.equal(selectNextOrderForWalker([a, b, c], ['a', 'b', 'c']), null);
  });

  it('skips orders this walker already declined', () => {
    const declined = makeOrder('d', { declined_by: ['walker-1', 'walker-2'] });
    assert.equal(selectNextOrderForWalker([declined, b], [], 'walker-1'), b);
    // Another walker may still be offered the declined order.
    assert.equal(selectNextOrderForWalker([declined, b], [], 'walker-9')?.id, 'd');
  });

  it('does not treat a decline by another walker as a decline by this walker', () => {
    const declinedByOther = makeOrder('e', { declined_by: ['walker-2'] });
    assert.equal(selectNextOrderForWalker([declinedByOther, b], [], 'walker-1')?.id, 'e');
  });

  it('applies exclusions and declines together, in order', () => {
    const declined = makeOrder('f', { declined_by: ['walker-1'] });
    assert.equal(selectNextOrderForWalker([a, declined, c], ['a'], 'walker-1')?.id, 'c');
  });
});
