import { ensureAuthenticatedUser } from '@/lib/auth';
import { toEwktPoint } from '@/lib/geo';
import { supabase } from '@/lib/supabase';

const SEED_PAYMENT_REF = 'dev_seed';
const PLACEHOLDER_DROPOFF_PHOTO =
  'https://images.unsplash.com/photo-1522708323590-d24dbb6b0267?auto=format&fit=crop&w=1200&q=70';

const CAMPUS_RESTAURANTS = [
  { name: 'Ford Dining Court', longitude: -86.9196, latitude: 40.4323 },
];

const CAMPUS_NODES = [
  { name: 'Wiley Hall', longitude: -86.9215, latitude: 40.4266 },
  { name: 'Earhart', longitude: -86.9254, latitude: 40.4308 },
  { name: 'PMU', longitude: -86.9109, latitude: 40.4247 },
];

const SEED_CHAT_MESSAGE = "I'm heading over now!";

async function requireUser() {
  return ensureAuthenticatedUser();
}

async function insertSeedRow<T extends Record<string, unknown>>(
  table: string,
  payload: T,
  select?: string
) {
  try {
    const query = supabase.from(table).insert(payload);
    const { data, error } = select
      ? await query.select(select).single()
      : await query.select().maybeSingle();

    if (error) throw error;
    console.log(`[seed] inserted ${table}`, payload);
    return data;
  } catch (error) {
    console.log(`[seed] insert failed for table "${table}"`, {
      table,
      columns: Object.keys(payload),
      payload,
      error,
    });
    throw error;
  }
}

async function ensureNamedRows(
  table: 'restaurants' | 'campus_nodes',
  rows: Array<{ name: string; longitude: number; latitude: number }>,
  extras: Record<string, unknown> = {}
) {
  const { data: existing, error: loadError } = await supabase.from(table).select('id, name');
  if (loadError) throw loadError;

  const byName = new Map((existing ?? []).map((row) => [row.name.toLowerCase(), row.id]));
  const ids: string[] = [];

  for (const row of rows) {
    const known = byName.get(row.name.toLowerCase());
    if (known) {
      ids.push(known);
      continue;
    }

    const payload = {
      name: row.name,
      location: toEwktPoint(row.longitude, row.latitude),
      ...extras,
    };

    try {
      const data = (await insertSeedRow(table, payload, 'id, name')) as {
        id: string;
        name: string;
      } | null;

      if (!data) {
        throw new Error(`No row returned from ${table} insert.`);
      }

      byName.set(data.name.toLowerCase(), data.id);
      ids.push(data.id);
    } catch (error) {
      const fallback = existing?.[0]?.id;
      if (!fallback) {
        throw new Error(
          `Could not create ${row.name} in ${table}. Add campus locations in Supabase or relax insert policies.`
        );
      }
      console.log(`[seed] falling back to existing ${table} row after insert failure`, {
        table,
        payload,
        error,
      });
      ids.push(fallback);
    }
  }

  return ids;
}

async function deleteUserOrdersAndWalks(userId: string) {
  const { data: orders, error: ordersError } = await supabase
    .from('orders')
    .select('id')
    .or(`requester_id.eq.${userId},walker_id.eq.${userId}`);

  if (ordersError) throw ordersError;

  const orderIds = (orders ?? []).map((order) => order.id);
  if (orderIds.length > 0) {
    const { error: messagesError } = await supabase
      .from('order_messages')
      .delete()
      .in('order_id', orderIds);
    if (messagesError) throw messagesError;

    const { error: deleteOrdersError } = await supabase.from('orders').delete().in('id', orderIds);
    if (deleteOrdersError) throw deleteOrdersError;
  }

  const { error: walksError } = await supabase.from('active_walks').delete().eq('walker_id', userId);
  if (walksError) throw walksError;
}

export async function seedDemoScenario() {
  const user = await requireUser();

  const [restaurantIds, nodeIds] = await Promise.all([
    ensureNamedRows('restaurants', CAMPUS_RESTAURANTS, { is_active: true }),
    ensureNamedRows('campus_nodes', CAMPUS_NODES),
  ]);

  const restaurantId = restaurantIds[0];
  const wileyId = nodeIds[0];
  const earhartId = nodeIds[1] ?? nodeIds[0];

  const matchedAt = new Date(Date.now() - 45 * 60 * 1000).toISOString();
  const orderPayload = {
    requester_id: user.id,
    walker_id: user.id,
    restaurant_id: restaurantId,
    dropoff_node_id: wileyId,
    pickup_code: '4242',
    pickup_name: 'John D.',
    status: 'delivered',
    base_delivery_fee: 300,
    detour_fee: 0,
    platform_fee: 99,
    stripe_payment_intent_id: SEED_PAYMENT_REF,
    dropoff_photo_url: PLACEHOLDER_DROPOFF_PHOTO,
    matched_at: matchedAt,
    rating: 5,
    review_comment: 'Fast Wiley drop. Demo seed order.',
    tip_amount: 200,
  };

  const order = (await insertSeedRow('orders', orderPayload, 'id')) as { id: string } | null;
  if (!order?.id) {
    throw new Error('Seed order insert did not return an id.');
  }

  const origin = toEwktPoint(-86.9196, 40.4323);
  const walkPayload = {
    walker_id: user.id,
    origin,
    current_location: origin,
    destination_node_id: earhartId,
    detour_tolerance_meters: 300,
    expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    is_matched: false,
  };
  await insertSeedRow('active_walks', walkPayload);

  const messagePayload = {
    order_id: order.id,
    sender_id: user.id,
    content: SEED_CHAT_MESSAGE,
    body: SEED_CHAT_MESSAGE,
  };
  await insertSeedRow('order_messages', messagePayload);

  return {
    restaurantId,
    dropoffNodeId: wileyId,
    walkDestinationId: earhartId,
    orderId: order.id,
  };
}

export async function resetDevData() {
  const user = await requireUser();
  await deleteUserOrdersAndWalks(user.id);
}
