import { supabase } from '@/lib/supabase';
import { Order } from '@/types/database';

export async function findPendingOrderForDropoff(
  destination: {
    nodeId?: string | null;
    latitude?: number | null;
    longitude?: number | null;
  },
  detourToleranceMeters: number,
  excludeIds: string[] = [],
  walkerId?: string | null
): Promise<Order | null> {
  const { data, error } = await supabase.rpc('find_orders_within_detour', {
    p_destination_id: destination.nodeId ?? null,
    p_detour_meters: detourToleranceMeters,
    p_destination_lat: destination.latitude ?? null,
    p_destination_lng: destination.longitude ?? null,
  });

  if (error) throw error;

  const excluded = new Set(excludeIds);
  const next = ((data ?? []) as Order[]).find((order) => {
    if (excluded.has(order.id)) return false;
    if (walkerId && order.declined_by?.includes(walkerId)) return false;
    return true;
  });
  return next ?? null;
}

export async function acceptPendingOrder(orderId: string, walkerId: string): Promise<Order | null> {
  const { data, error } = await supabase
    .from('orders')
    .update({
      status: 'matched',
      walker_id: walkerId,
      matched_at: new Date().toISOString(),
    })
    .eq('id', orderId)
    .eq('status', 'pending_match')
    .select('*')
    .maybeSingle();

  if (error) throw error;
  return (data as Order | null) ?? null;
}
