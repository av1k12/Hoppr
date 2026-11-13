import { LatLngPoint, parseGeoPoint } from '@/lib/geo';
import { supabase } from '@/lib/supabase';
import { Order } from '@/types/database';

export type ResolvedPlace = {
  name: string;
  point: LatLngPoint | null;
};

function coordsPoint(lat?: number | null, lng?: number | null): LatLngPoint | null {
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { latitude: lat, longitude: lng };
}

export async function resolveOrderPlaces(order: Order): Promise<{
  restaurant: ResolvedPlace;
  dropoff: ResolvedPlace;
}> {
  const restaurantPoint = coordsPoint(order.restaurant_lat, order.restaurant_lng);
  const dropoffPoint = coordsPoint(order.dropoff_lat, order.dropoff_lng);
  const restaurantName = order.restaurant_name?.trim() || '';
  const dropoffName = order.dropoff_name?.trim() || '';

  if (restaurantPoint && dropoffPoint && restaurantName && dropoffName) {
    return {
      restaurant: { name: restaurantName, point: restaurantPoint },
      dropoff: { name: dropoffName, point: dropoffPoint },
    };
  }

  const [restaurantResult, dropoffResult] = await Promise.all([
    order.restaurant_id
      ? supabase.from('restaurants').select('name, location').eq('id', order.restaurant_id).maybeSingle()
      : Promise.resolve({ data: null }),
    order.dropoff_node_id
      ? supabase.from('campus_nodes').select('name, location').eq('id', order.dropoff_node_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  return {
    restaurant: {
      name: restaurantName || restaurantResult.data?.name || 'Restaurant',
      point: restaurantPoint ?? parseGeoPoint(restaurantResult.data?.location),
    },
    dropoff: {
      name: dropoffName || dropoffResult.data?.name || 'Campus dropoff',
      point: dropoffPoint ?? parseGeoPoint(dropoffResult.data?.location),
    },
  };
}
