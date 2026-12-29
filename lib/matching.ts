import { supabase } from '@/lib/supabase';
import { selectEligibleOrdersForWalker } from '@/lib/matchingSelection';
import { Order } from '@/types/database';

/**
 * All pending orders within the walker's detour tolerance, filtered to
 * what this walker may still be shown and capped at
 * ELIGIBLE_ORDERS_LIMIT. The RPC returns oldest first; the caller sorts
 * the enriched rows by detour before showing them.
 */
export async function findPendingOrdersForDropoff(
  destination: {
    nodeId?: string | null;
    latitude?: number | null;
    longitude?: number | null;
  },
  detourToleranceMeters: number,
  excludeIds: string[] = [],
  walkerId?: string | null
): Promise<Order[]> {
  const { data, error } = await supabase.rpc('find_orders_within_detour', {
    p_destination_id: destination.nodeId ?? null,
    p_detour_meters: detourToleranceMeters,
    p_destination_lat: destination.latitude ?? null,
    p_destination_lng: destination.longitude ?? null,
  });

  if (error) throw error;

  // The RPC already returns only orders within the detour tolerance, in
  // created_at order. The client only filters out orders this walker may
  // no longer be shown (see lib/matchingSelection.ts).
  return selectEligibleOrdersForWalker((data ?? []) as Order[], excludeIds, walkerId);
}

export async function acceptPendingOrder(orderId: string, walkerId: string): Promise<Order | null> {
  // Claiming goes through the SECURITY DEFINER accept_order RPC: a direct
  // REST update cannot claim a pending order (RLS requires the caller to
  // already be a party), so the server claims it atomically for the
  // authenticated caller and locks the row, so concurrent accepts resolve
  // to exactly one walker. The walker is derived from the caller's JWT,
  // never from a client-supplied id; walkerId is verified against the
  // returned row as a sanity check.
  const { data, error } = await supabase.rpc('accept_order', {
    p_order_id: orderId,
  });

  if (error) throw error;
  const order = (Array.isArray(data) ? data[0] : data) as Order | null;
  if (order && order.walker_id !== walkerId) {
    throw new Error('Accept assigned the order to a different walker');
  }
  return order ?? null;
}
