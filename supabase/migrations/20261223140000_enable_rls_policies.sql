-- Hoppr production-readiness: enable Row-Level Security on every table and add
-- least-privilege policies for the anon/authenticated roles.
--
-- DESIGN NOTES (read before changing anything here)
-- ------------------------------------------------
-- 1. Tables covered: orders, active_walks, order_messages, order_reports,
--    profiles, restaurants, campus_nodes, campus_verifications, and (guarded)
--    deliveries. The first eight are confirmed by types/database.ts and the
--    earlier migrations; `deliveries` is only referenced as a fallback insert
--    in app/(tabs)/index.tsx and components/SafetySheetModal.tsx (used only
--    when the pickup_photo_url / dropoff_photo_url columns are missing, which
--    they are not), and has no CREATE TABLE in this repo, so it is handled
--    by a guarded DO block that no-ops when the table does not exist.
-- 2. Grants are set explicitly per table. Supabase's default privileges give
--    anon/authenticated broad table access, so every table below first
--    REVOKEs from anon/authenticated and then GRANTs exactly what the client
--    flows need. RLS policies alone do not grant access; both layers apply.
--    service_role keeps GRANT ALL (Edge Functions use it and bypass RLS).
-- 3. `find_orders_within_detour` is switched to SECURITY DEFINER (ALTER
--    FUNCTION only; the body and signature are unchanged). It was SECURITY
--    INVOKER, which means its SELECT on orders would have been filtered by
--    the caller's RLS policies and matching would have returned zero rows
--    for every walker. As DEFINER it runs as the function owner, so the
--    match result no longer depends on the caller's row visibility. It keeps
--    `set search_path = public`, EXECUTE is revoked from PUBLIC and granted
--    only to authenticated.
-- 4. Walkers still need to SEE pending orders: the walker tab subscribes to
--    unfiltered INSERT/UPDATE events on orders (channels
--    `walker-order-matches-*` / `walker-pending-orders-*` in
--    app/(tabs)/index.tsx) and uses those events purely as a trigger to
--    re-run the matching RPC. Supabase Realtime only delivers a
--    postgres_changes event when the subscriber can SELECT the row, so the
--    orders SELECT policy includes `status = 'pending_match'` for any
--    authenticated user. TRADE-OFF, accepted deliberately: any signed-in
--    user can read any pending order, including its 4-digit pickup_code,
--    requester_id, restaurant and dropoff. Seeing the code alone does not
--    let anyone complete a delivery (see note 6), but this is broader than
--    ideal. Follow-up: move discovery to a trigger that does not need row
--    visibility (e.g. poll the RPC on an interval, or a public pending-order
--    view without pickup_code), then drop the pending_match arm of the
--    SELECT policy.
-- 5. Profiles: SELECT is self + counterparties of a shared order (needed by
--    OrderHistoryModal for the walker's display name, and by the push-token
--    lookup in lib/orderNotifications.ts). UPDATE is restricted by
--    column-level grants to full_name, default_dorm_id,
--    notifications_enabled and push_token, so a client can never flip its
--    own is_verified / student_id_verified / campus_email / stripe_account_id
--    / rating_avg. INSERT is likewise column-restricted, and the trigger
--    below forces the verification fields to their unverified values on
--    every INSERT, because lib/auth.ts upserts `is_verified: false` and a
--    crafted client could otherwise create its profile pre-verified.
--    The verification gate itself is only ever set by the service-role Edge
--    Function verify-campus-code (UPDATE, bypasses RLS).
-- 6. KNOWN GAPS RLS CANNOT CLOSE (need server-side enforcement, not fixed
--    here): (a) the 4-digit handoff PIN is verified client-side only
--    (app/(tabs)/index.tsx compares the entered code and adds
--    `.eq('pickup_code', entered)` to the update). Any matched walker can
--    issue the same UPDATE without the PIN and mark an order delivered.
--    Enforce the PIN in an Edge Function or a trigger before this is
--    treated as secure. (b) Order fees (base/detour/platform) are set by
--    the client at insert (app/(tabs)/two.tsx); a crafted client can insert
--    an order with zero fees. Fees must be computed server-side, ideally in
--    the payment Edge Function. (c) Cross-user push notifications read the
--    other party's push_token from the client (lib/orderNotifications.ts
--    pushTokenForUser). That read is only possible because the profiles
--    SELECT policy exposes counterparties' full rows, including push_token,
--    email and stripe_account_id. Move push sending into an Edge Function
--    and the profiles policy can be tightened to self-only plus a
--    public (id, full_name) view. (d) Column-level grants below assume the
--    client never writes orders.stripe_payment_intent_id / payment_status;
--    those are written by the Payments Edge Functions with the service role
--    (see supabase/functions/create-payment-intent and stripe-webhook,
--    which reference a `payment_status` column that does not exist in any
--    migration yet). If a future client flow writes those columns, add them
--    to the grant deliberately -- do not widen it silently.
-- 7. Storage buckets (deliveries / receipts / dropoff-photos) have their own
--    storage policies and are NOT covered by this migration.
-- 8. Deliberate behaviour notes: lib/healthCheck.ts probes writes with
--    `insert({})` on orders / active_walks / order_messages; under these
--    policies an empty insert fails WITH CHECK (42501) and the diagnostics
--    screen will report the database check as failed. That probe needs a
--    small client update (insert a valid-shaped row, or treat the RLS
--    rejection as "auth OK"). lib/seedTestData.ts writes restaurants /
--    campus_nodes from the client; those writes are now denied by design
--    (seed data lives in migrations) and the seed falls back to existing
--    rows, or throws if the tables are empty. seedDemoScenario also
--    inserts `stripe_payment_intent_id: 'dev_seed'` on its demo order; that
--    column is deliberately excluded from the client INSERT grant
--    (server-managed, see note 6d), so the seed needs that one field
--    removed to run again. resetDevData still works: it only deletes the
--    user's own orders / messages / walks.

-- =====================================================================
-- Legacy dashboard policies (created outside migrations)
-- =====================================================================
-- The live database already has permissive dashboard-created policies
-- (e.g. "Enable all operations for authenticated users on orders").
-- RLS policies are permissive and OR together, so leaving them in place
-- would silently defeat every policy below. Drop them first; the
-- policies in this file recreate the intended access.
drop policy if exists "Enable all operations for authenticated users on active_walks" on public.active_walks;
drop policy if exists "Users can modify their own active walks" on public.active_walks;
drop policy if exists "Anyone can read campus nodes" on public.campus_nodes;
drop policy if exists "Enable all operations for authenticated users on order_messages" on public.order_messages;
drop policy if exists "Participants can send messages" on public.order_messages;
drop policy if exists "Users can read messages for their active orders" on public.order_messages;
drop policy if exists "Users can insert reports for their orders" on public.order_reports;
drop policy if exists "Enable all operations for authenticated users on orders" on public.orders;
drop policy if exists "Users can view active orders they belong to" on public.orders;
drop policy if exists "Enable all operations for authenticated users on profiles" on public.profiles;
drop policy if exists "Anyone can read restaurants" on public.restaurants;

-- =====================================================================
-- orders
-- =====================================================================
alter table public.orders enable row level security;

revoke all on table public.orders from anon, authenticated;
grant select, insert, update, delete on table public.orders to authenticated;
grant all on table public.orders to service_role;

-- Fees and payment fields are server-managed: the client may only write the
-- columns its flows actually set (see note 6d). stripe_payment_intent_id
-- and payment_status are deliberately absent.
revoke update on table public.orders from authenticated;
grant update (
  status,
  walker_id,
  matched_at,
  declined_by,
  pickup_photo_url,
  dropoff_photo_url,
  unattended_dropoff,
  rating,
  review_comment,
  tip_amount
) on table public.orders to authenticated;
revoke insert on table public.orders from authenticated;
grant insert (
  requester_id,
  walker_id,
  restaurant_id,
  dropoff_node_id,
  restaurant_name,
  restaurant_place_id,
  restaurant_lat,
  restaurant_lng,
  dropoff_name,
  dropoff_place_id,
  dropoff_lat,
  dropoff_lng,
  pickup_code,
  pickup_name,
  dropoff_instructions,
  status,
  base_delivery_fee,
  detour_fee,
  platform_fee,
  pickup_photo_url,
  dropoff_photo_url,
  unattended_dropoff,
  receipt_photo_url,
  matched_at,
  declined_by,
  rating,
  review_comment,
  tip_amount,
  created_at
) on table public.orders to authenticated;

drop policy if exists orders_select_party_or_pending on public.orders;
create policy orders_select_party_or_pending
  on public.orders for select to authenticated
  using (
    requester_id = auth.uid()
    or walker_id = auth.uid()
    -- Pending orders must be discoverable: the walker tab's Realtime
    -- channels only fire for rows the walker can SELECT, and the match
    -- offer is triggered off those events. See header note 4.
    or status = 'pending_match'
  );

drop policy if exists orders_insert_own on public.orders;
create policy orders_insert_own
  on public.orders for insert to authenticated
  with check (requester_id = auth.uid());

drop policy if exists orders_update_party on public.orders;
create policy orders_update_party
  on public.orders for update to authenticated
  using (requester_id = auth.uid() or walker_id = auth.uid())
  -- A release returns the order to the pool (walker_id -> null), so the
  -- new row may be a pending order with neither party set yet.
  with check (
    requester_id = auth.uid()
    or walker_id = auth.uid()
    or status = 'pending_match'
  );

drop policy if exists orders_update_accept_pending on public.orders;
create policy orders_update_accept_pending
  on public.orders for update to authenticated
  using (status = 'pending_match')
  with check (status = 'matched' and walker_id = auth.uid());
-- NOTE: the accept policy is what makes lib/matching.ts acceptPendingOrder
-- work: the walker is not a party to the order until the update lands, so
-- the party policy alone would reject it.

drop policy if exists orders_delete_party on public.orders;
create policy orders_delete_party
  on public.orders for delete to authenticated
  using (requester_id = auth.uid() or walker_id = auth.uid());

-- =====================================================================
-- active_walks
-- =====================================================================
alter table public.active_walks enable row level security;

revoke all on table public.active_walks from anon, authenticated;
grant select, insert, update, delete on table public.active_walks to authenticated;
grant all on table public.active_walks to service_role;

drop policy if exists active_walks_select_owner_or_requester on public.active_walks;
create policy active_walks_select_owner_or_requester
  on public.active_walks for select to authenticated
  using (
    walker_id = auth.uid()
    -- The requester tracks their courier's live GPS through
    -- hooks/useWalkerLiveLocation.ts, which selects the walker's
    -- active_walks row by walker_id. Only while an order between the two
    -- is live (matched / picked_up / arrived).
    or exists (
      select 1
      from public.orders o
      where o.walker_id = active_walks.walker_id
        and o.requester_id = auth.uid()
        and o.status in ('matched', 'picked_up', 'arrived')
    )
  );

drop policy if exists active_walks_insert_own on public.active_walks;
create policy active_walks_insert_own
  on public.active_walks for insert to authenticated
  with check (walker_id = auth.uid());

drop policy if exists active_walks_update_own on public.active_walks;
create policy active_walks_update_own
  on public.active_walks for update to authenticated
  using (walker_id = auth.uid())
  with check (walker_id = auth.uid());

drop policy if exists active_walks_delete_own on public.active_walks;
create policy active_walks_delete_own
  on public.active_walks for delete to authenticated
  using (walker_id = auth.uid());

-- =====================================================================
-- order_messages
-- =====================================================================
alter table public.order_messages enable row level security;

revoke all on table public.order_messages from anon, authenticated;
grant select, insert, delete on table public.order_messages to authenticated;
grant all on table public.order_messages to service_role;

drop policy if exists order_messages_select_party on public.order_messages;
create policy order_messages_select_party
  on public.order_messages for select to authenticated
  using (
    exists (
      select 1
      from public.orders o
      where o.id = order_messages.order_id
        and (o.requester_id = auth.uid() or o.walker_id = auth.uid())
    )
  );

drop policy if exists order_messages_insert_party on public.order_messages;
create policy order_messages_insert_party
  on public.order_messages for insert to authenticated
  with check (
    sender_id = auth.uid()
    and exists (
      select 1
      from public.orders o
      where o.id = order_messages.order_id
        and (o.requester_id = auth.uid() or o.walker_id = auth.uid())
    )
  );

-- No UPDATE policy: chat is append-only in the app.
-- DELETE is kept only so the dev reset in lib/seedTestData.ts
-- (resetDevData) can wipe a user's own order threads.
drop policy if exists order_messages_delete_party on public.order_messages;
create policy order_messages_delete_party
  on public.order_messages for delete to authenticated
  using (
    exists (
      select 1
      from public.orders o
      where o.id = order_messages.order_id
        and (o.requester_id = auth.uid() or o.walker_id = auth.uid())
    )
  );

-- =====================================================================
-- order_reports
-- =====================================================================
alter table public.order_reports enable row level security;

revoke all on table public.order_reports from anon, authenticated;
grant insert on table public.order_reports to authenticated;
grant all on table public.order_reports to service_role;

-- Reports are write-only from the client (components/SafetySheetModal.tsx);
-- support reads them with the service role. No SELECT / UPDATE / DELETE
-- policies for authenticated users.
drop policy if exists order_reports_insert_party on public.order_reports;
create policy order_reports_insert_party
  on public.order_reports for insert to authenticated
  with check (
    reporter_id = auth.uid()
    and exists (
      select 1
      from public.orders o
      where o.id = order_reports.order_id
        and (o.requester_id = auth.uid() or o.walker_id = auth.uid())
    )
  );

-- =====================================================================
-- profiles
-- =====================================================================
alter table public.profiles enable row level security;

revoke all on table public.profiles from anon, authenticated;
grant select on table public.profiles to authenticated;
grant insert (id, email, full_name, is_verified) on table public.profiles to authenticated;
grant update (full_name, default_dorm_id, notifications_enabled, push_token)
  on table public.profiles to authenticated;
grant all on table public.profiles to service_role;

drop policy if exists profiles_select_self_or_counterparty on public.profiles;
create policy profiles_select_self_or_counterparty
  on public.profiles for select to authenticated
  using (
    id = auth.uid()
    -- The other party of a shared order: OrderHistoryModal shows the
    -- walker's display name for past orders, and
    -- lib/orderNotifications.ts reads the other party's push_token.
    -- See header note 6c: this intentionally exposes the counterparty's
    -- full row until push sending moves server-side.
    or exists (
      select 1
      from public.orders o
      where (o.requester_id = auth.uid() and o.walker_id = profiles.id)
         or (o.walker_id = auth.uid() and o.requester_id = profiles.id)
    )
  );

drop policy if exists profiles_insert_self on public.profiles;
create policy profiles_insert_self
  on public.profiles for insert to authenticated
  with check (id = auth.uid());

drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self
  on public.profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- Campus verification may only ever be granted by the service-role Edge
-- Function verify-campus-code (UPDATE). Force the verification fields to
-- their unverified values on every INSERT so a crafted client cannot
-- create its profile pre-verified. This trigger fires for service_role
-- inserts too, which is safe: no legitimate flow inserts a verified
-- profile; verification is always applied afterwards via UPDATE.
create or replace function public.profiles_force_unverified_on_insert()
returns trigger
language plpgsql
as $$
begin
  new.is_verified := false;
  new.student_id_verified := false;
  new.campus_email := null;
  return new;
end;
$$;

drop trigger if exists profiles_force_unverified_on_insert on public.profiles;
create trigger profiles_force_unverified_on_insert
  before insert on public.profiles
  for each row execute function public.profiles_force_unverified_on_insert();

-- =====================================================================
-- restaurants / campus_nodes (seed data: read-only for clients)
-- =====================================================================
alter table public.restaurants enable row level security;
alter table public.campus_nodes enable row level security;

revoke all on table public.restaurants from anon, authenticated;
revoke all on table public.campus_nodes from anon, authenticated;
grant select on table public.restaurants to authenticated;
grant select on table public.campus_nodes to authenticated;
grant all on table public.restaurants to service_role;
grant all on table public.campus_nodes to service_role;

drop policy if exists restaurants_select_authenticated on public.restaurants;
create policy restaurants_select_authenticated
  on public.restaurants for select to authenticated
  using (true);

drop policy if exists campus_nodes_select_authenticated on public.campus_nodes;
create policy campus_nodes_select_authenticated
  on public.campus_nodes for select to authenticated
  using (true);
-- No INSERT / UPDATE / DELETE policies: the catalog is seeded by
-- migrations. Note this disables the client-side dev seed in
-- lib/seedTestData.ts (ensureNamedRows / renameLegacyEarhartNode); see
-- header note 8.

-- =====================================================================
-- campus_verifications (keep the existing deny-all-client posture)
-- =====================================================================
alter table public.campus_verifications enable row level security;

revoke all on table public.campus_verifications from anon, authenticated;
grant all on table public.campus_verifications to service_role;
-- No policies: only the service-role Edge Functions
-- (send-campus-code / verify-campus-code) may read or write codes.

-- =====================================================================
-- deliveries (only if the table exists -- see header note 1)
-- =====================================================================
do $$
begin
  if to_regclass('public.deliveries') is not null then
    execute 'alter table public.deliveries enable row level security';
    execute 'revoke all on table public.deliveries from anon, authenticated';
    execute 'grant select, insert on table public.deliveries to authenticated';
    execute 'grant all on table public.deliveries to service_role';
    execute 'drop policy if exists deliveries_select_party on public.deliveries';
    execute $pol$
      create policy deliveries_select_party
        on public.deliveries for select to authenticated
        using (
          exists (
            select 1
            from public.orders o
            where o.id = deliveries.order_id
              and (o.requester_id = auth.uid() or o.walker_id = auth.uid())
          )
        )
    $pol$;
    execute 'drop policy if exists deliveries_insert_walker on public.deliveries';
    execute $pol$
      create policy deliveries_insert_walker
        on public.deliveries for insert to authenticated
        with check (
          walker_id = auth.uid()
          and exists (
            select 1
            from public.orders o
            where o.id = deliveries.order_id
              and o.walker_id = auth.uid()
          )
        )
    $pol$;
  else
    raise notice 'public.deliveries does not exist; skipping RLS for it.';
  end if;
end $$;

-- =====================================================================
-- Matching RPC: SECURITY INVOKER -> SECURITY DEFINER
-- =====================================================================
-- With RLS on orders, a SECURITY INVOKER function runs the query as the
-- caller, so the caller's policies would filter the match pool to zero
-- rows. As DEFINER the function runs as its owner and the match result
-- does not depend on caller visibility. Body, signature and grant scope
-- are otherwise unchanged; search_path stays locked to public.
alter function public.find_orders_within_detour(
  uuid, double precision, double precision, double precision
) security definer;

revoke execute on function public.find_orders_within_detour(
  uuid, double precision, double precision, double precision
) from public;
grant execute on function public.find_orders_within_detour(
  uuid, double precision, double precision, double precision
) to authenticated;

-- =====================================================================
-- Realtime: make sure the tables the app subscribes to are published.
-- Realtime enforces RLS on top of this, so publication alone grants
-- nothing; it only keeps the existing subscriptions working.
-- =====================================================================
do $$
declare
  t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array[
      'orders', 'active_walks', 'order_messages', 'profiles',
      'restaurants', 'campus_nodes', 'order_reports', 'campus_verifications'
    ] loop
      if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = t
      ) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  else
    raise notice 'publication supabase_realtime does not exist; skipping.';
  end if;
end $$;
