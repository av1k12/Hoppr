/**
 * Pure detour-distance logic for walker matching.
 *
 * This module mirrors the predicate of the Postgres RPC
 * `find_orders_within_detour` (migration 20261113140000_places_locations.sql)
 * so its boundary semantics are unit-testable in plain Node:
 *
 * - only orders with status `pending_match` are offered;
 * - the walker's destination must be known — with no destination the RPC
 *   returns nothing;
 * - an order qualifies when the distance from the walker's destination to
 *   the order's dropoff is <= the detour tolerance (inclusive boundary);
 * - results are ordered by created_at ascending (oldest first), NOT by
 *   distance — the RPC's ORDER BY is created_at, so a farther order
 *   created earlier is offered before a nearer order created later.
 *
 * The distance here is the haversine (great-circle) distance on a
 * spherical earth (mean radius 6371 km). PostGIS ST_Distance on geography
 * uses the WGS84 spheroid, so the two agree to within ~0.5% — close
 * enough to pin the boundary semantics (inclusive vs exclusive, ordering,
 * filters), but NOT a substitute for a live-database check of the exact
 * metre at the boundary. The dropoff point here comes from the order's
 * dropoff_lat/dropoff_lng; the RPC additionally falls back to the seeded
 * campus node's location when an order has no Places coordinates, which
 * needs a node lookup and is therefore SQL-only.
 */

import type { Order } from '../types/database.ts';

export type DetourPoint = { latitude: number; longitude: number };

/** Mean earth radius in metres (haversine). */
export const EARTH_RADIUS_METERS = 6371000;

/** Great-circle distance between two points, in metres. */
export function haversineMeters(a: DetourPoint, b: DetourPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Whether the dropoff is within the walker's detour tolerance.
 * The boundary is inclusive: exactly at the tolerance still qualifies,
 * matching the RPC's `ST_Distance(...) <= p_detour_meters`.
 */
export function isWithinDetour(
  dropoff: DetourPoint | null,
  walkerDestination: DetourPoint | null,
  detourToleranceMeters: number
): boolean {
  if (!dropoff || !walkerDestination) return false;
  return haversineMeters(walkerDestination, dropoff) <= detourToleranceMeters;
}

/** Dropoff point from an order's Places coordinates, or null when unset. */
export function dropoffPointOf(order: Order): DetourPoint | null {
  if (typeof order.dropoff_lat !== 'number' || typeof order.dropoff_lng !== 'number') return null;
  if (!Number.isFinite(order.dropoff_lat) || !Number.isFinite(order.dropoff_lng)) return null;
  return { latitude: order.dropoff_lat, longitude: order.dropoff_lng };
}

/**
 * The orders a walker may be offered: pending_match only, within the
 * detour tolerance of the walker's destination, oldest first. A walker
 * with no destination is offered nothing.
 */
export function filterOrdersWithinDetour(
  orders: readonly Order[],
  walkerDestination: DetourPoint | null,
  detourToleranceMeters: number
): Order[] {
  if (!walkerDestination) return [];
  return orders
    .filter((order) => order.status === 'pending_match')
    .filter((order) => isWithinDetour(dropoffPointOf(order), walkerDestination, detourToleranceMeters))
    .slice()
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
}
