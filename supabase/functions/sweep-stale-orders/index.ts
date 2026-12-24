import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { sendExpoPushToUser } from '../_shared/push.ts';

/**
 * POST /sweep-stale-orders
 *
 * DoorDash-style clocks for live orders (pure decision logic in
 * lib/orderSweeper.ts — thresholds live there and here, keep in sync):
 *
 * (a) arrived 5+ min with no handoff: nudge once — prompt the walker to
 *     leave-at-door / contact the requester, and tell the requester the
 *     walker is waiting. `arrived_nudge_sent_at` makes it once-only.
 * (b) matched 10+ min with no pickup: auto-release to pending_match,
 *     record a no-show strike on the walker (profiles.no_show_strikes),
 *     notify the requester.
 * (c) picked_up / arrived with no walker location update for 5+ min:
 *     flag the order walker-offline (walker_offline_at) so the requester
 *     sees it and gets a cancel-WITH-refund offer (the stalled-walker
 *     exception in refund-order). A walker with no live walk row is
 *     "cannot judge", not stalled.
 *
 * Auth: verify_jwt is FALSE for this function (pg_cron has no user JWT).
 * The caller must EITHER pass the x-hoppr-sweeper-key header matching
 * the random key in the service-role-only sweeper_config table (the
 * pg_cron path — the key, not the service key, is what the cron job
 * holds), OR present a valid user JWT (the app poll-cycle path — any
 * signed-in user may trigger a sweep; every action is time-gated and
 * idempotent, so a repeated call is a no-op). Anything else is 401.
 *
 * Scheduled by pg_cron (job hoppr-sweep-stale-orders, every 5 minutes)
 * and also invoked from the requester poll cycle in app/(tabs)/two.tsx
 * as a backstop.
 *
 * Body: {} — no input.
 * Returns: { swept: { arrived_nudges, no_shows, stale_walkers } }
 */

const ARRIVED_NUDGE_AFTER_MS = 5 * 60 * 1000;
const MATCHED_NO_SHOW_AFTER_MS = 10 * 60 * 1000;
const WALKER_STALE_AFTER_MS = 5 * 60 * 1000;

async function isAuthorizedSweepCall(req: Request): Promise<boolean> {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceRoleKey) return false;

  // Path 1: the pg_cron sweeper key.
  const sweeperKey = req.headers.get('x-hoppr-sweeper-key')?.trim() ?? '';
  if (sweeperKey) {
    const admin = createClient(supabaseUrl, serviceRoleKey);
    const { data } = await admin
      .from('sweeper_config')
      .select('value')
      .eq('key', 'sweeper_key')
      .maybeSingle();
    if (typeof data?.value === 'string' && data.value && sweeperKey === data.value) {
      return true;
    }
    return false;
  }

  // Path 2: a valid user JWT (app poll cycle).
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return false;
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error } = await userClient.auth.getUser();
  return !error && !!user;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: 'Supabase environment is not configured.' }, 500);
    }
    if (!(await isAuthorizedSweepCall(req))) {
      return jsonResponse({ error: 'Unauthorized sweeper call.' }, 401);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const swept = { arrived_nudges: 0, no_shows: 0, stale_walkers: 0 };

    // --- (a) arrived 5+ min, nudge once ---
    const { data: waiting, error: waitingError } = await admin
      .from('orders')
      .select('id, requester_id, walker_id, arrived_at')
      .eq('status', 'arrived')
      .is('arrived_nudge_sent_at', null)
      .not('arrived_at', 'is', null)
      .lt('arrived_at', new Date(nowMs - ARRIVED_NUDGE_AFTER_MS).toISOString());
    if (waitingError) {
      console.error('sweep arrived lookup failed', waitingError);
    } else {
      for (const order of waiting ?? []) {
        const { error } = await admin
          .from('orders')
          .update({ arrived_nudge_sent_at: nowIso })
          .eq('id', order.id)
          .eq('status', 'arrived')
          .is('arrived_nudge_sent_at', null);
        if (error) continue;
        swept.arrived_nudges += 1;
        if (order.walker_id) {
          await sendExpoPushToUser(
            admin,
            order.walker_id,
            'Still waiting at the dorm?',
            'The requester has not shared the handoff PIN yet. Try messaging them, or leave the order at the door with a photo.',
            { order_id: order.id, type: 'arrived_nudge' },
          );
        }
        await sendExpoPushToUser(
          admin,
          order.requester_id,
          'Your Hopper is waiting',
          'Your Hopper has been at the dorm for 5 minutes. Open the app to share your handoff PIN, or ask them to leave it at the door.',
          { order_id: order.id, type: 'arrived_nudge' },
        );
      }
    }

    // --- (b) matched 10+ min, auto-release + no-show strike ---
    const { data: noShows, error: noShowError } = await admin
      .from('orders')
      .select('id, requester_id, walker_id, matched_at, declined_by')
      .eq('status', 'matched')
      .not('matched_at', 'is', null)
      .lt('matched_at', new Date(nowMs - MATCHED_NO_SHOW_AFTER_MS).toISOString());
    if (noShowError) {
      console.error('sweep no-show lookup failed', noShowError);
    } else {
      for (const order of noShows ?? []) {
        const walkerId = order.walker_id as string | null;
        if (!walkerId) continue;
        const prior: string[] = Array.isArray(order.declined_by) ? order.declined_by : [];
        const declined = prior.includes(walkerId) ? prior : [...prior, walkerId];
        const { error } = await admin
          .from('orders')
          .update({
            status: 'pending_match',
            walker_id: null,
            matched_at: null,
            declined_by: declined,
          })
          .eq('id', order.id)
          .eq('status', 'matched')
          .eq('walker_id', walkerId);
        if (error) continue;
        swept.no_shows += 1;
        // Strike on the walker. A separate update so a profile hiccup
        // never blocks the release above.
        const { data: profile } = await admin
          .from('profiles')
          .select('no_show_strikes')
          .eq('id', walkerId)
          .maybeSingle();
        await admin
          .from('profiles')
          .update({ no_show_strikes: (Number(profile?.no_show_strikes) || 0) + 1 })
          .eq('id', walkerId);
        await sendExpoPushToUser(
          admin,
          order.requester_id,
          'Looking for a new Hopper',
          "Your Hopper didn't head to the restaurant in time. We're finding another Hopper now!",
          { order_id: order.id, type: 'walker_no_show' },
        );
      }
    }

    // --- (c) stalled walker: no location update for 5+ min ---
    const { data: carrying, error: carryingError } = await admin
      .from('orders')
      .select('id, requester_id, walker_id')
      .in('status', ['picked_up', 'arrived'])
      .is('walker_offline_at', null)
      .not('walker_id', 'is', null);
    if (carryingError) {
      console.error('sweep stale-walker lookup failed', carryingError);
    } else {
      const walkerIds = [...new Set((carrying ?? []).map((o) => o.walker_id as string))];
      if (walkerIds.length > 0) {
        const { data: walks } = await admin
          .from('active_walks')
          .select('walker_id, last_location_at, created_at')
          .in('walker_id', walkerIds)
          .order('created_at', { ascending: false });
        const latestByWalker = new Map<string, string | null>();
        for (const walk of walks ?? []) {
          if (!latestByWalker.has(walk.walker_id as string)) {
            latestByWalker.set(
              walk.walker_id as string,
              (walk.last_location_at as string | null) ?? null,
            );
          }
        }
        for (const order of carrying ?? []) {
          const walkerId = order.walker_id as string;
          const lastSeen = latestByWalker.get(walkerId);
          if (!lastSeen) continue; // No live walk row: cannot judge.
          if (Date.parse(lastSeen) > nowMs - WALKER_STALE_AFTER_MS) continue;
          const { error } = await admin
            .from('orders')
            .update({ walker_offline_at: nowIso })
            .eq('id', order.id)
            .is('walker_offline_at', null);
          if (error) continue;
          swept.stale_walkers += 1;
          await sendExpoPushToUser(
            admin,
            order.requester_id,
            'Hopper offline?',
            "Your Hopper's location hasn't updated in a while. If you cancel now, you'll get a refund.",
            { order_id: order.id, type: 'walker_offline' },
          );
        }
      }
    }

    return jsonResponse({ swept });
  } catch (err) {
    console.error('sweep-stale-orders error', err);
    return jsonResponse({ error: 'Unexpected error sweeping stale orders.' }, 500);
  }
});
