/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  dropoffPointOf,
  EARTH_RADIUS_METERS,
  filterOrdersWithinDetour,
  haversineMeters,
  isWithinDetour,
  type DetourPoint,
} from '../lib/detour.ts';
import type { Order } from '../types/database.ts';

// Purdue campus centre (approx): the walker's destination.
const DEST: DetourPoint = { latitude: 40.4242, longitude: -86.9296 };

/** Point exactly `meters` due north of DEST (exact by haversine construction). */
function pointNorth(meters: number): DetourPoint {
  return {
    latitude: DEST.latitude + (meters / EARTH_RADIUS_METERS) * (180 / Math.PI),
    longitude: DEST.longitude,
  };
}

function makeOrder(id: string, overrides: Partial<Order> = {}): Order {
  return {
    id,
    requester_id: 'requester-1',
    pickup_code: '1234',
    status: 'pending_match',
    base_delivery_fee: 249,
    detour_fee: 0,
    platform_fee: 99,
    dropoff_lat: DEST.latitude,
    dropoff_lng: DEST.longitude,
    created_at: '2026-12-23T12:00:00Z',
    ...overrides,
  } as Order;
}

describe('haversine distance', () => {
  it('is zero for the same point', () => {
    assert.equal(haversineMeters(DEST, DEST), 0);
  });

  it('is symmetric', () => {
    const other = pointNorth(500);
    assert.equal(haversineMeters(DEST, other), haversineMeters(other, DEST));
  });

  it('measures 1 degree of latitude as ~111.2 km', () => {
    const oneDegree = haversineMeters(DEST, { latitude: DEST.latitude + 1, longitude: DEST.longitude });
    assert.ok(Math.abs(oneDegree - 111194.9) < 1, String(oneDegree));
  });

  it('matches the constructed northward offsets exactly', () => {
    for (const meters of [0, 1, 100, 300, 1000, 5000]) {
      const d = haversineMeters(DEST, pointNorth(meters));
      assert.ok(Math.abs(d - meters) < 1e-6, `${meters}m -> ${d}`);
    }
  });
});

describe('detour radius boundary (inclusive, mirroring ST_Distance <= tolerance)', () => {
  const TOLERANCE = 300;

  it('includes a dropoff well inside the radius', () => {
    assert.equal(isWithinDetour(pointNorth(100), DEST, TOLERANCE), true);
    assert.equal(isWithinDetour(pointNorth(299), DEST, TOLERANCE), true);
  });

  it('includes a dropoff exactly at the radius (boundary is inclusive)', () => {
    assert.equal(isWithinDetour(pointNorth(300), DEST, TOLERANCE), true);
  });

  it('excludes a dropoff 1 metre outside the radius', () => {
    assert.equal(isWithinDetour(pointNorth(301), DEST, TOLERANCE), false);
  });

  it('excludes a dropoff far outside the radius', () => {
    assert.equal(isWithinDetour(pointNorth(5000), DEST, TOLERANCE), false);
  });

  it('with a zero tolerance, only the exact destination qualifies', () => {
    assert.equal(isWithinDetour(DEST, DEST, 0), true);
    assert.equal(isWithinDetour(pointNorth(1), DEST, 0), false);
  });

  it('with a negative tolerance, nothing qualifies', () => {
    assert.equal(isWithinDetour(DEST, DEST, -1), false);
  });

  it('needs both points: a missing dropoff or destination never qualifies', () => {
    assert.equal(isWithinDetour(null, DEST, TOLERANCE), false);
    assert.equal(isWithinDetour(pointNorth(10), null, TOLERANCE), false);
    assert.equal(isWithinDetour(null, null, TOLERANCE), false);
  });
});

describe('filterOrdersWithinDetour (mirror of find_orders_within_detour)', () => {
  it('returns nothing when the walker has no destination', () => {
    const orders = [makeOrder('a'), makeOrder('b')];
    assert.deepEqual(filterOrdersWithinDetour(orders, null, 300), []);
  });

  it('returns nothing when there are no orders', () => {
    assert.deepEqual(filterOrdersWithinDetour([], DEST, 300), []);
  });

  it('excludes orders already matched, picked up, arrived, delivered, or cancelled', () => {
    const statuses: Order['status'][] = [
      'awaiting_payment',
      'matched',
      'picked_up',
      'arrived',
      'delivered',
      'cancelled',
    ];
    const orders = statuses.map((status, i) => makeOrder(`s-${i}`, { status }));
    assert.deepEqual(filterOrdersWithinDetour(orders, DEST, 300), []);
    // Only pending_match survives the filter.
    assert.deepEqual(
      filterOrdersWithinDetour([makeOrder('ok')], DEST, 300).map((o) => o.id),
      ['ok']
    );
  });

  it('excludes orders outside the detour radius and keeps the boundary', () => {
    const inside = makeOrder('inside', { dropoff_lat: pointNorth(299).latitude, dropoff_lng: pointNorth(299).longitude });
    const boundary = makeOrder('boundary', { dropoff_lat: pointNorth(300).latitude, dropoff_lng: pointNorth(300).longitude });
    const outside = makeOrder('outside', { dropoff_lat: pointNorth(301).latitude, dropoff_lng: pointNorth(301).longitude });
    // Both survivors share a created_at, so stable sort keeps RPC order:
    // boundary was listed before inside in the input.
    assert.deepEqual(
      filterOrdersWithinDetour([outside, boundary, inside], DEST, 300).map((o) => o.id),
      ['boundary', 'inside']
    );
  });

  it('excludes orders with no dropoff coordinates (node fallback is SQL-only)', () => {
    const noCoords = makeOrder('no-coords', { dropoff_lat: null, dropoff_lng: null });
    assert.equal(dropoffPointOf(noCoords), null);
    assert.deepEqual(filterOrdersWithinDetour([noCoords, makeOrder('ok')], DEST, 300).map((o) => o.id), ['ok']);
  });

  it('orders by created_at ascending, not by distance', () => {
    // The near order was created later; the far (but in-radius) order was
    // created earlier. The RPC orders by created_at, so the far one comes first.
    const nearLate = makeOrder('near-late', {
      dropoff_lat: pointNorth(10).latitude,
      dropoff_lng: pointNorth(10).longitude,
      created_at: '2026-12-23T12:05:00Z',
    });
    const farEarly = makeOrder('far-early', {
      dropoff_lat: pointNorth(290).latitude,
      dropoff_lng: pointNorth(290).longitude,
      created_at: '2026-12-23T12:00:00Z',
    });
    assert.deepEqual(
      filterOrdersWithinDetour([nearLate, farEarly], DEST, 300).map((o) => o.id),
      ['far-early', 'near-late']
    );
  });

  it('is a pure tie-break by created_at when distances are equal', () => {
    const first = makeOrder('first', { created_at: '2026-12-23T11:00:00Z' });
    const second = makeOrder('second', { created_at: '2026-12-23T11:30:00Z' });
    const third = makeOrder('third', { created_at: '2026-12-23T12:00:00Z' });
    assert.deepEqual(
      filterOrdersWithinDetour([third, first, second], DEST, 300).map((o) => o.id),
      ['first', 'second', 'third']
    );
  });

  it('does not mutate the input array', () => {
    const orders = [makeOrder('b', { created_at: '2026-12-23T12:05:00Z' }), makeOrder('a', { created_at: '2026-12-23T12:00:00Z' })];
    const copy = [...orders];
    filterOrdersWithinDetour(orders, DEST, 300);
    assert.deepEqual(orders, copy);
  });
});
