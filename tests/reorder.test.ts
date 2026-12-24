/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  dedupeRecentOrders,
  missingOrderFields,
  recentOrderFromOrder,
  type RecentOrder,
} from '../lib/reorder.ts';
import type { Order } from '../types/database.ts';

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'order-1',
    restaurant_name: 'Chipotle',
    restaurant_place_id: 'place-chip',
    restaurant_lat: 40.42,
    restaurant_lng: -86.92,
    dropoff_name: 'Wiley Hall',
    dropoff_place_id: 'place-wiley',
    dropoff_lat: 40.43,
    dropoff_lng: -86.91,
    pickup_name: 'Alex',
    ...overrides,
  } as Order;
}

describe('recentOrderFromOrder', () => {
  it('builds a reorder from a complete delivered order', () => {
    const recent = recentOrderFromOrder(makeOrder());
    assert.ok(recent);
    assert.equal(recent?.restaurantName, 'Chipotle');
    assert.equal(recent?.dropoffName, 'Wiley Hall');
    assert.equal(recent?.pickupName, 'Alex');
    assert.equal(recent?.restaurantPlaceId, 'place-chip');
    assert.equal(recent?.dropoffLat, 40.43);
  });

  it('returns null when a place name or coordinates are missing', () => {
    assert.equal(recentOrderFromOrder(makeOrder({ restaurant_name: '' })), null);
    assert.equal(recentOrderFromOrder(makeOrder({ dropoff_name: null })), null);
    assert.equal(recentOrderFromOrder(makeOrder({ restaurant_lat: null })), null);
    assert.equal(recentOrderFromOrder(makeOrder({ dropoff_lng: undefined })), null);
  });

  it('keeps an empty pickup name instead of failing', () => {
    const recent = recentOrderFromOrder(makeOrder({ pickup_name: '' }));
    assert.ok(recent);
    assert.equal(recent?.pickupName, '');
  });
});

describe('dedupeRecentOrders', () => {
  it('keeps the newest of each restaurant + dropoff pair', () => {
    const first = recentOrderFromOrder(makeOrder()) as RecentOrder;
    const dup = recentOrderFromOrder(makeOrder({ id: 'order-2' })) as RecentOrder;
    const other = recentOrderFromOrder(
      makeOrder({ id: 'order-3', restaurant_name: 'Qdoba' })
    ) as RecentOrder;
    const deduped = dedupeRecentOrders([first, dup, other]);
    assert.equal(deduped.length, 2);
    assert.equal(deduped[0], first);
    assert.equal(deduped[1], other);
  });
});

describe('missingOrderFields', () => {
  it('lists every missing field in form order', () => {
    assert.deepEqual(
      missingOrderFields({
        hasRestaurant: false,
        hasDropoff: false,
        hasPickupName: false,
        hasReceipt: false,
      }),
      ['restaurant', 'dropoff', 'name on the order', 'order screenshot']
    );
  });

  it('returns an empty list when the form is complete', () => {
    assert.deepEqual(
      missingOrderFields({
        hasRestaurant: true,
        hasDropoff: true,
        hasPickupName: true,
        hasReceipt: true,
      }),
      []
    );
  });

  it('names only the fields that are actually missing', () => {
    assert.deepEqual(
      missingOrderFields({
        hasRestaurant: true,
        hasDropoff: true,
        hasPickupName: true,
        hasReceipt: false,
      }),
      ['order screenshot']
    );
  });
});
