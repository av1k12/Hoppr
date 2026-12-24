/**
 * One-tap reorder: turn a past delivered order into a prefilled new one.
 *
 * DoorDash and Uber Eats both put "Order again" one tap away. Hoppr's
 * history had no reorder at all, and the order form started empty every
 * time even though the profile already stores a default dorm. A RecentOrder
 * carries everything the form needs (restaurant + dropoff places and the
 * name on the order); the receipt screenshot is per-order, so it is still
 * collected fresh.
 */
import type { Order } from '../types/database.ts';

export type RecentOrder = {
  restaurantName: string;
  restaurantPlaceId: string | null;
  restaurantLat: number;
  restaurantLng: number;
  dropoffName: string;
  dropoffPlaceId: string | null;
  dropoffLat: number;
  dropoffLng: number;
  pickupName: string;
};

/** Builds a reorder from a past order; null when it lacks usable places. */
export function recentOrderFromOrder(order: Order): RecentOrder | null {
  const restaurantName = order.restaurant_name?.trim() ?? '';
  const dropoffName = order.dropoff_name?.trim() ?? '';
  const restaurantLat = order.restaurant_lat;
  const restaurantLng = order.restaurant_lng;
  const dropoffLat = order.dropoff_lat;
  const dropoffLng = order.dropoff_lng;
  if (!restaurantName || !dropoffName) return null;
  if (
    typeof restaurantLat !== 'number' ||
    typeof restaurantLng !== 'number' ||
    typeof dropoffLat !== 'number' ||
    typeof dropoffLng !== 'number'
  ) {
    return null;
  }
  return {
    restaurantName,
    restaurantPlaceId: order.restaurant_place_id ?? null,
    restaurantLat,
    restaurantLng,
    dropoffName,
    dropoffPlaceId: order.dropoff_place_id ?? null,
    dropoffLat,
    dropoffLng,
    pickupName: order.pickup_name?.trim() ?? '',
  };
}

/** Dedupes recents by restaurant + dropoff, keeping the newest first. */
export function dedupeRecentOrders(orders: RecentOrder[]): RecentOrder[] {
  const seen = new Set<string>();
  const out: RecentOrder[] = [];
  for (const order of orders) {
    const key = `${order.restaurantName.toLowerCase()}|${order.dropoffName.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(order);
  }
  return out;
}

export type OrderFormState = {
  hasRestaurant: boolean;
  hasDropoff: boolean;
  hasPickupName: boolean;
  hasReceipt: boolean;
};

/**
 * Plain-language list of what is still missing on the order form, in form
 * order, so the student sees why the order cannot go through yet instead
 * of tapping a dead button.
 */
export function missingOrderFields(state: OrderFormState): string[] {
  const missing: string[] = [];
  if (!state.hasRestaurant) missing.push('restaurant');
  if (!state.hasDropoff) missing.push('dropoff');
  if (!state.hasPickupName) missing.push('name on the order');
  if (!state.hasReceipt) missing.push('order screenshot');
  return missing;
}
