import { supabase } from '@/lib/supabase';
import { Order } from '@/types/database';

export async function findPendingOrderForDropoff(
  dropoffNodeId: string,
  excludeIds: string[] = []
): Promise<Order | null> {
  const { data, error } = await supabase
    .from('orders')
    .select('*')
    .eq('status', 'pending_match')
    .eq('dropoff_node_id', dropoffNodeId)
    .order('created_at', { ascending: true })
    .limit(20);

  if (error) throw error;

  const excluded = new Set(excludeIds);
  const next = ((data ?? []) as Order[]).find((order) => !excluded.has(order.id));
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
