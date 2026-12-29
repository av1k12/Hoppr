/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { selectEligibleOrdersForWalker } from '../lib/matchingSelection.ts';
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
    created_at: '2026-12-23T12:00:00Z',
    ...overrides,
  } as Order;
}

function ids(orders: readonly Order[]): string[] {
  return orders.map((o) => o.id);
}

describe('matching selection — declined walkers are never re-shown', () => {
  it('returns an empty list when the only candidate was declined by this walker', () => {
    const declined = makeOrder('d', { declined_by: ['walker-1'] });
    assert.deepEqual(selectEligibleOrdersForWalker([declined], [], 'walker-1'), []);
  });

  it('returns an empty list when every candidate was declined by this walker', () => {
    const orders = ['a', 'b', 'c'].map((id) => makeOrder(id, { declined_by: ['walker-1'] }));
    assert.deepEqual(selectEligibleOrdersForWalker(orders, [], 'walker-1'), []);
  });

  it('never re-shows a declined order even if it is first and unexcluded', () => {
    const declined = makeOrder('first', { declined_by: ['walker-1'] });
    const other = makeOrder('second');
    // Declined order is first in RPC order; the walker must still skip it.
    assert.deepEqual(ids(selectEligibleOrdersForWalker([declined, other], [], 'walker-1')), [
      'second',
    ]);
    // And if the other is excluded too, the answer is empty — not the declined one.
    assert.deepEqual(
      selectEligibleOrdersForWalker([declined, other], ['second'], 'walker-1'),
      []
    );
  });

  it('a release records the walker in declined_by, so the released order is not re-shown', () => {
    // This is the release-order flow: matched -> pending_match appends the
    // walker to declined_by; selection must then skip it for that walker.
    const released = makeOrder('released', { declined_by: ['walker-1'] });
    assert.deepEqual(selectEligibleOrdersForWalker([released], [], 'walker-1'), []);
    // ...while another walker may still be shown it.
    assert.deepEqual(ids(selectEligibleOrdersForWalker([released], [], 'walker-2')), [
      'released',
    ]);
  });

  it('treats a null or missing declined_by as "never declined"', () => {
    const nullDeclined = makeOrder('a', { declined_by: null });
    const missingDeclined = makeOrder('b', { declined_by: undefined });
    assert.deepEqual(ids(selectEligibleOrdersForWalker([nullDeclined], [], 'walker-1')), ['a']);
    assert.deepEqual(ids(selectEligibleOrdersForWalker([missingDeclined], [], 'walker-1')), [
      'b',
    ]);
  });

  it('treats an empty declined_by list as "never declined"', () => {
    const order = makeOrder('a', { declined_by: [] });
    assert.deepEqual(ids(selectEligibleOrdersForWalker([order], [], 'walker-1')), ['a']);
  });

  it('ignores declines when no walker id is given (anonymous / unidentified walker)', () => {
    const declined = makeOrder('d', { declined_by: ['walker-1'] });
    assert.deepEqual(ids(selectEligibleOrdersForWalker([declined])), ['d']);
    assert.deepEqual(ids(selectEligibleOrdersForWalker([declined], [], null)), ['d']);
    assert.deepEqual(ids(selectEligibleOrdersForWalker([declined], [], undefined)), ['d']);
    assert.deepEqual(ids(selectEligibleOrdersForWalker([declined], [], '')), ['d']);
  });

  it('matches the walker id exactly — a prefix or suffix is a different walker', () => {
    const declined = makeOrder('d', { declined_by: ['walker-1'] });
    assert.deepEqual(ids(selectEligibleOrdersForWalker([declined], [], 'walker-10')), ['d']);
    assert.deepEqual(ids(selectEligibleOrdersForWalker([declined], [], 'walker-')), ['d']);
    assert.deepEqual(ids(selectEligibleOrdersForWalker([declined], [], 'alker-1')), ['d']);
  });

  it('applies exclusions and declines together across a long candidate list', () => {
    const orders = [
      makeOrder('a', { declined_by: ['walker-1'] }),
      makeOrder('b'),
      makeOrder('c', { declined_by: ['walker-2'] }),
      makeOrder('d', { declined_by: ['walker-1', 'walker-2'] }),
      makeOrder('e'),
    ];
    assert.deepEqual(ids(selectEligibleOrdersForWalker(orders, ['b'], 'walker-1')), ['c', 'e']);
    assert.deepEqual(ids(selectEligibleOrdersForWalker(orders, ['b', 'c'], 'walker-1')), ['e']);
    assert.deepEqual(ids(selectEligibleOrdersForWalker(orders, [], 'walker-2')), ['a', 'b', 'e']);
  });

  it('does not mutate the candidate list or the declined_by arrays', () => {
    const orders = [makeOrder('a', { declined_by: ['walker-1'] }), makeOrder('b')];
    const snapshot = JSON.stringify(orders);
    selectEligibleOrdersForWalker(orders, ['b'], 'walker-1');
    assert.equal(JSON.stringify(orders), snapshot);
  });
});
