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
    created_at: '2026-12-23T12:00:00Z',
    ...overrides,
  } as Order;
}

describe('matching selection — declined walkers are never re-offered', () => {
  it('returns null when the only candidate was declined by this walker', () => {
    const declined = makeOrder('d', { declined_by: ['walker-1'] });
    assert.equal(selectNextOrderForWalker([declined], [], 'walker-1'), null);
  });

  it('returns null when every candidate was declined by this walker', () => {
    const orders = ['a', 'b', 'c'].map((id) => makeOrder(id, { declined_by: ['walker-1'] }));
    assert.equal(selectNextOrderForWalker(orders, [], 'walker-1'), null);
  });

  it('never re-offers a declined order even if it is first and unexcluded', () => {
    const declined = makeOrder('first', { declined_by: ['walker-1'] });
    const other = makeOrder('second');
    // Declined order is first in RPC order; the walker must still skip it.
    assert.equal(selectNextOrderForWalker([declined, other], [], 'walker-1')?.id, 'second');
    // And if the other is excluded too, the answer is null — not the declined one.
    assert.equal(selectNextOrderForWalker([declined, other], ['second'], 'walker-1'), null);
  });

  it('a release records the walker in declined_by, so the released order is not re-offered', () => {
    // This is the release-order flow: matched -> pending_match appends the
    // walker to declined_by; selection must then skip it for that walker.
    const released = makeOrder('released', { declined_by: ['walker-1'] });
    assert.equal(selectNextOrderForWalker([released], [], 'walker-1'), null);
    // ...while another walker may still be offered it.
    assert.equal(selectNextOrderForWalker([released], [], 'walker-2')?.id, 'released');
  });

  it('treats a null or missing declined_by as "never declined"', () => {
    const nullDeclined = makeOrder('a', { declined_by: null });
    const missingDeclined = makeOrder('b', { declined_by: undefined });
    assert.equal(selectNextOrderForWalker([nullDeclined], [], 'walker-1')?.id, 'a');
    assert.equal(selectNextOrderForWalker([missingDeclined], [], 'walker-1')?.id, 'b');
  });

  it('treats an empty declined_by list as "never declined"', () => {
    const order = makeOrder('a', { declined_by: [] });
    assert.equal(selectNextOrderForWalker([order], [], 'walker-1')?.id, 'a');
  });

  it('ignores declines when no walker id is given (anonymous / unidentified walker)', () => {
    const declined = makeOrder('d', { declined_by: ['walker-1'] });
    assert.equal(selectNextOrderForWalker([declined])?.id, 'd');
    assert.equal(selectNextOrderForWalker([declined], [], null)?.id, 'd');
    assert.equal(selectNextOrderForWalker([declined], [], undefined)?.id, 'd');
    assert.equal(selectNextOrderForWalker([declined], [], '')?.id, 'd');
  });

  it('matches the walker id exactly — a prefix or suffix is a different walker', () => {
    const declined = makeOrder('d', { declined_by: ['walker-1'] });
    assert.equal(selectNextOrderForWalker([declined], [], 'walker-10')?.id, 'd');
    assert.equal(selectNextOrderForWalker([declined], [], 'walker-')?.id, 'd');
    assert.equal(selectNextOrderForWalker([declined], [], 'alker-1')?.id, 'd');
  });

  it('applies exclusions and declines together across a long candidate list', () => {
    const orders = [
      makeOrder('a', { declined_by: ['walker-1'] }),
      makeOrder('b'),
      makeOrder('c', { declined_by: ['walker-2'] }),
      makeOrder('d', { declined_by: ['walker-1', 'walker-2'] }),
      makeOrder('e'),
    ];
    assert.equal(selectNextOrderForWalker(orders, ['b'], 'walker-1')?.id, 'c');
    assert.equal(selectNextOrderForWalker(orders, ['b', 'c'], 'walker-1')?.id, 'e');
    assert.equal(selectNextOrderForWalker(orders, [], 'walker-2')?.id, 'a');
  });

  it('does not mutate the candidate list or the declined_by arrays', () => {
    const orders = [makeOrder('a', { declined_by: ['walker-1'] }), makeOrder('b')];
    const snapshot = JSON.stringify(orders);
    selectNextOrderForWalker(orders, ['b'], 'walker-1');
    assert.equal(JSON.stringify(orders), snapshot);
  });
});
