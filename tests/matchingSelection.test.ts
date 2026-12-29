/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ELIGIBLE_ORDERS_LIMIT,
  selectEligibleOrdersForWalker,
  sortEligibleOrders,
  type EligibleOrderRow,
} from '../lib/matchingSelection.ts';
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

function makeRow(id: string, overrides: Partial<EligibleOrderRow> = {}): EligibleOrderRow {
  return {
    order: makeOrder(id, { created_at: '2026-12-23T12:00:00Z' }),
    restaurantName: 'Restaurant',
    dropoffName: 'Dorm',
    payoutCents: 249,
    detourMeters: 100,
    waitingMinutes: 5,
    ...overrides,
  };
}

describe('matching selection (client-side half of find_orders_within_detour)', () => {
  const a = makeOrder('a');
  const b = makeOrder('b');
  const c = makeOrder('c');

  it('keeps candidates in RPC (oldest-first) order', () => {
    assert.deepEqual(
      selectEligibleOrdersForWalker([a, b, c]).map((o) => o.id),
      ['a', 'b', 'c']
    );
  });

  it('returns an empty list when there are no candidates', () => {
    assert.deepEqual(selectEligibleOrdersForWalker([]), []);
  });

  it('skips excluded ids and keeps the rest', () => {
    assert.deepEqual(
      selectEligibleOrdersForWalker([a, b, c], ['a']).map((o) => o.id),
      ['b', 'c']
    );
    assert.deepEqual(selectEligibleOrdersForWalker([a, b, c], ['a', 'b', 'c']), []);
  });

  it('skips orders this walker already declined', () => {
    const declined = makeOrder('d', { declined_by: ['walker-1', 'walker-2'] });
    assert.deepEqual(
      selectEligibleOrdersForWalker([declined, b], [], 'walker-1').map((o) => o.id),
      ['b']
    );
    // Another walker may still be shown the declined order.
    assert.deepEqual(
      selectEligibleOrdersForWalker([declined, b], [], 'walker-9').map((o) => o.id),
      ['d', 'b']
    );
  });

  it('does not treat a decline by another walker as a decline by this walker', () => {
    const declinedByOther = makeOrder('e', { declined_by: ['walker-2'] });
    assert.deepEqual(
      selectEligibleOrdersForWalker([declinedByOther, b], [], 'walker-1').map((o) => o.id),
      ['e', 'b']
    );
  });

  it('applies exclusions and declines together, in order', () => {
    const declined = makeOrder('f', { declined_by: ['walker-1'] });
    assert.deepEqual(
      selectEligibleOrdersForWalker([a, declined, c], ['a'], 'walker-1').map((o) => o.id),
      ['c']
    );
  });

  it('caps the list so a busy campus never hands the walker a hundred rows', () => {
    const many = Array.from({ length: ELIGIBLE_ORDERS_LIMIT + 10 }, (_, i) =>
      makeOrder(`o${i}`)
    );
    const kept = selectEligibleOrdersForWalker(many);
    assert.equal(kept.length, ELIGIBLE_ORDERS_LIMIT);
    assert.equal(kept[0]?.id, 'o0');
  });
});

describe('eligible-orders sort (closest detour first, then oldest)', () => {
  it('sorts by detour, smallest first', () => {
    const rows = [
      makeRow('far', { detourMeters: 400 }),
      makeRow('near', { detourMeters: 50 }),
      makeRow('mid', { detourMeters: 200 }),
    ];
    assert.deepEqual(
      sortEligibleOrders(rows).map((r) => r.order.id),
      ['near', 'mid', 'far']
    );
  });

  it('breaks detour ties by oldest first', () => {
    const rows = [
      makeRow('new', {
        detourMeters: 100,
        order: makeOrder('new', { created_at: '2026-12-23T12:30:00Z' }),
      }),
      makeRow('old', {
        detourMeters: 100,
        order: makeOrder('old', { created_at: '2026-12-23T12:00:00Z' }),
      }),
    ];
    assert.deepEqual(
      sortEligibleOrders(rows).map((r) => r.order.id),
      ['old', 'new']
    );
  });

  it('sorts rows with an unknown detour last', () => {
    const rows = [
      makeRow('unknown', { detourMeters: null }),
      makeRow('known', { detourMeters: 300 }),
    ];
    assert.deepEqual(
      sortEligibleOrders(rows).map((r) => r.order.id),
      ['known', 'unknown']
    );
  });

  it('does not mutate the input array', () => {
    const rows = [makeRow('far', { detourMeters: 400 }), makeRow('near', { detourMeters: 50 })];
    sortEligibleOrders(rows);
    assert.deepEqual(
      rows.map((r) => r.order.id),
      ['far', 'near']
    );
  });
});
