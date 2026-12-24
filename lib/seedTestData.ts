import { ensureAuthenticatedUser } from '@/lib/auth';
import { toEwktPoint } from '@/lib/geo';
import { supabase } from '@/lib/supabase';

/** Dev-only seed logging: silent in production builds. */
function seedLog(message: string, detail?: unknown) {
  if (__DEV__) {
    // eslint-disable-next-line no-console
    console.log(message, detail);
  }
}

const CAMPUS_RESTAURANTS = [
  { name: 'Ford Dining Court', longitude: -86.9196, latitude: 40.4323 },
];

const CAMPUS_NODES = [
  { name: 'Cary Quadrangle', longitude: -86.9183, latitude: 40.43 },
  { name: 'Earhart Hall', longitude: -86.9239, latitude: 40.4267 },
  { name: 'First Street Towers', longitude: -86.9248, latitude: 40.4276 },
  { name: 'Frieda Parker Hall', longitude: -86.921, latitude: 40.4274 },
  { name: 'Griffin Hall North', longitude: -86.9213, latitude: 40.4295 },
  { name: 'Griffin Hall South', longitude: -86.923, latitude: 40.427 },
  { name: 'Harrison Hall', longitude: -86.9255, latitude: 40.4255 },
  { name: 'Hawkins Hall', longitude: -86.9137, latitude: 40.4233 },
  { name: 'Hillenbrand Hall', longitude: -86.9273, latitude: 40.4267 },
  { name: 'Honors College', longitude: -86.9196, latitude: 40.4271 },
  { name: 'McCutcheon Hall', longitude: -86.9272, latitude: 40.4256 },
  { name: 'Meredith Hall', longitude: -86.9213, latitude: 40.4263 },
  { name: 'Meredith South', longitude: -86.9213, latitude: 40.4253 },
  { name: 'Owen Hall', longitude: -86.9248, latitude: 40.4285 },
  { name: 'Shreve Hall', longitude: -86.9238, latitude: 40.4256 },
  { name: 'Tarkington Hall', longitude: -86.921, latitude: 40.4285 },
  { name: 'Wiley Hall', longitude: -86.921, latitude: 40.4295 },
  { name: 'Winifred Parker Hall', longitude: -86.921, latitude: 40.4265 },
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
    seedLog(`[seed] inserted ${table}`, payload);
    return data;
  } catch (error) {
    seedLog(`[seed] insert failed for table "${table}"`, {
      table,
      columns: Object.keys(payload),
      payload,
      error,
    });
    throw error;
  }
}

async function renameLegacyEarhartNode() {
  const { data: existing, error } = await supabase.from('campus_nodes').select('id, name');
  if (error) throw error;

  const earhart = (existing ?? []).find((row) => row.name.toLowerCase() === 'earhart');
  const earhartHall = (existing ?? []).find((row) => row.name.toLowerCase() === 'earhart hall');
  if (!earhart || earhartHall) return;

  const { error: renameError } = await supabase
    .from('campus_nodes')
    .update({ name: 'Earhart Hall' })
    .eq('id', earhart.id);
  if (renameError) throw renameError;
  seedLog('[seed] renamed campus_nodes Earhart → Earhart Hall');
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
    const location = toEwktPoint(row.longitude, row.latitude);
    const known = byName.get(row.name.toLowerCase());

    if (known) {
      const { error: updateError } = await supabase
        .from(table)
        .update({ location, ...extras })
        .eq('id', known);
      if (updateError) {
        seedLog(`[seed] location update failed for ${table} "${row.name}"`, updateError);
      } else {
        seedLog(`[seed] updated ${table} location`, { name: row.name, location });
      }
      ids.push(known);
      continue;
    }

    const payload = {
      name: row.name,
      location,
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
      seedLog(`[seed] falling back to existing ${table} row after insert failure`, {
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

  await renameLegacyEarhartNode();

  const [restaurantIds, nodeIds] = await Promise.all([
    ensureNamedRows('restaurants', CAMPUS_RESTAURANTS, { is_active: true }),
    ensureNamedRows('campus_nodes', CAMPUS_NODES),
  ]);

  const restaurantId = restaurantIds[0];
  const wileyIndex = CAMPUS_NODES.findIndex((node) => node.name === 'Wiley Hall');
  const earhartIndex = CAMPUS_NODES.findIndex((node) => node.name === 'Earhart Hall');
  const wileyId = nodeIds[wileyIndex] ?? nodeIds[0];
  const earhartId = nodeIds[earhartIndex] ?? nodeIds[0];

  // Dev demo order: created as 'awaiting_payment', the only status a
  // client may insert (see supabase/migrations/
  // 20261223180000_orders_insert_status_guard.sql). It cannot be seeded
  // as 'delivered' -- delivery is service-role only -- so the demo order
  // now starts unpaid, as a real order does.
  const orderPayload = {
    requester_id: user.id,
    restaurant_id: restaurantId,
    dropoff_node_id: wileyId,
    pickup_code: '4242',
    pickup_name: 'John D.',
    status: 'awaiting_payment',
    base_delivery_fee: 249,
    detour_fee: 0,
    platform_fee: 99,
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
