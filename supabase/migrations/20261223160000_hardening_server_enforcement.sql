-- Hoppr hardening sprint, workstream 1: close the gaps the RLS migration
-- (20261223140000_enable_rls_policies.sql, header notes 4 and 6a-6d)
-- documents as unfixed. Every change here is server-side enforcement; the
-- client changes that go with it are in the same working tree.
--
-- 1. ORDER FEES (gap 6b): a CHECK constraint binds every NEW order's fees
--    to the published schedule (base 249, detour 0, platform 99). It is
--    NOT VALID on purpose: live history includes base-300 rows from before
--    the 249 schedule, and rewriting history would be wrong. New inserts
--    are checked; the old rows are untouched, and updates that do not touch
--    a fee column are not re-validated. create-payment-intent also rejects
--    a tampered order (see supabase/functions/_shared/stripe.ts).
-- 2. STATUS TRANSITIONS (gap 6d / note 4 follow-up): a BEFORE UPDATE
--    trigger enforces the state machine from lib/orderStateMachine.ts
--    (plus the walker release, matched -> pending_match) and who may make
--    each move. `delivered` is service-role only, so the PIN check in the
--    complete-delivery Edge Function cannot be bypassed with a direct
--    client UPDATE. awaiting_payment -> pending_match needs either the
--    service role (webhook / confirm-order-payment) or the requester on an
--    order Stripe has already marked paid.
-- 3. HANDOFF PIN (gap 6a): table delivery_pin_attempts (service-role only)
--    counts wrong guesses for complete-delivery's brute-force lockout.
-- 4. PUSH NOTIFICATIONS (gap 6c): profiles SELECT is now self-only; the
--    counterparty display name survives through the SECURITY DEFINER
--    get_profile_names() function, which only returns names the caller
--    shares an order with (or their own).
-- 5. PENDING-ORDER VISIBILITY (note 4): the pending_match arm of the
--    orders SELECT policy is dropped. Walker discovery now polls the
--    SECURITY DEFINER matching RPC (app/(tabs)/index.tsx), which returns
--    only orders within the walker's detour and never exposes pickup codes
--    to strangers.
-- 6. STORAGE (note 7): the only bucket that exists is `dropoff-photos`
--    (public). `deliveries` and `receipts` do not exist — the client falls
--    through to dropoff-photos for every photo kind, so nothing is
--    invented here. The open "any authenticated user may upload" policy is
--    replaced with party-scoped INSERT / SELECT / DELETE: the first path
--    segment must be the caller's own id (receipts, health probe) or an
--    order id where the caller is requester or walker (pickup/dropoff
--    photos). Residual risk, documented: the bucket stays public, so a
--    photo URL itself is still fetchable by anyone who obtains it; making
--    the bucket private would break every stored public URL and needs
--    signed-URL display plumbing first.

-- =====================================================================
-- 1. Order fees: bind new inserts to the published schedule
-- =====================================================================
alter table public.orders
  add constraint orders_fee_schedule
  check (base_delivery_fee = 249 and detour_fee = 0 and platform_fee = 99)
  not valid;

-- =====================================================================
-- 2. Order status transitions: enforce the state machine + actor rules
-- =====================================================================
create or replace function public.orders_enforce_status_transition()
returns trigger
language plpgsql
as $$
declare
  v_is_service boolean := current_user in ('service_role', 'postgres');
  v_uid uuid := auth.uid();
begin
  -- Non-status updates (tip, rating, photos) pass straight through.
  if old.status is not distinct from new.status then
    return new;
  end if;

  -- Legal transitions. Mirrors lib/orderStateMachine.ts, plus the walker
  -- release (matched -> pending_match) that returns an order to the pool.
  if not (
    (old.status = 'awaiting_payment' and new.status in ('pending_match', 'cancelled'))
    or (old.status = 'pending_match' and new.status in ('matched', 'cancelled'))
    or (old.status = 'matched' and new.status in ('picked_up', 'pending_match', 'cancelled'))
    or (old.status = 'picked_up' and new.status in ('arrived', 'cancelled'))
    or (old.status = 'arrived' and new.status in ('delivered', 'cancelled'))
  ) then
    raise exception 'illegal order status transition % -> %', old.status, new.status;
  end if;

  -- `delivered` is only ever written by the service role, i.e. the
  -- complete-delivery Edge Function after it verifies the handoff PIN (or
  -- the unattended drop-off photo). A direct client UPDATE to delivered
  -- is rejected even though arrived -> delivered is a legal edge.
  if new.status = 'delivered' and not v_is_service then
    raise exception 'delivered may only be set by the complete-delivery Edge Function';
  end if;

  -- Service-role callers (webhook, confirm-order-payment, refund-order,
  -- complete-delivery) have already proven the move server-side; the
  -- transition map above is the only check they need.
  if v_is_service then
    return new;
  end if;

  -- Authenticated callers: the actor must be the right party for the move.
  if new.status = 'cancelled' then
    if old.requester_id is distinct from v_uid then
      raise exception 'only the requester may cancel an order';
    end if;
  elsif old.status = 'awaiting_payment' and new.status = 'pending_match' then
    -- The old client fast path after PaymentSheet success: only the
    -- requester, and only once Stripe has actually marked the order paid
    -- (the webhook sets payment_status = 'paid'). An unpaid order can
    -- never be flipped into the match pool this way.
    if old.requester_id is distinct from v_uid or old.payment_status is distinct from 'paid' then
      raise exception 'only a paid order may enter the match pool';
    end if;
  elsif old.status = 'pending_match' and new.status = 'matched' then
    if new.walker_id is distinct from v_uid then
      raise exception 'only the accepting walker may match an order';
    end if;
  elsif old.status = 'matched' and new.status = 'pending_match' then
    -- Walker release: the walker gives the order back to the pool.
    if old.walker_id is distinct from v_uid or new.walker_id is not null then
      raise exception 'only the matched walker may release an order';
    end if;
  elsif new.status in ('picked_up', 'arrived') then
    if old.walker_id is distinct from v_uid then
      raise exception 'only the matched walker may advance an order';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists orders_enforce_status_transition on public.orders;
create trigger orders_enforce_status_transition
  before update of status on public.orders
  for each row execute function public.orders_enforce_status_transition();

-- =====================================================================
-- 3. Handoff-PIN brute-force counter (service-role only)
-- =====================================================================
create table if not exists public.delivery_pin_attempts (
  order_id uuid primary key references public.orders(id) on delete cascade,
  failed_attempts integer not null default 0,
  window_started_at timestamptz not null default now()
);

alter table public.delivery_pin_attempts enable row level security;

revoke all on table public.delivery_pin_attempts from anon, authenticated;
grant all on table public.delivery_pin_attempts to service_role;
-- No policies: only the service-role complete-delivery Edge Function
-- reads or writes wrong-guess counts.

-- =====================================================================
-- 4. Profiles: self-only SELECT + a safe display-name path
-- =====================================================================
create or replace function public.get_profile_names(p_ids uuid[])
returns table (id uuid, full_name text)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.full_name
  from public.profiles p
  where p.id = any (p_ids)
    and (
      p.id = auth.uid()
      or exists (
        select 1
        from public.orders o
        where (o.requester_id = auth.uid() and o.walker_id = p.id)
           or (o.walker_id = auth.uid() and o.requester_id = p.id)
      )
    );
$$;

revoke execute on function public.get_profile_names(uuid[]) from public;
grant execute on function public.get_profile_names(uuid[]) to authenticated;

-- Counterparty rows (email, push_token, stripe_account_id) are no longer
-- readable: push sending moved into the send-push Edge Function, and the
-- display name now comes from get_profile_names() above.
drop policy if exists profiles_select_self_or_counterparty on public.profiles;
create policy profiles_select_self
  on public.profiles for select to authenticated
  using (id = auth.uid());

-- =====================================================================
-- 5. Orders: drop the pending_match arm of the SELECT policy
-- =====================================================================
-- Walker discovery no longer needs row visibility (it polls the matching
-- RPC), so a signed-in stranger can no longer read pending orders or
-- their pickup codes. Parties still see their own orders.
drop policy if exists orders_select_party_or_pending on public.orders;
create policy orders_select_party
  on public.orders for select to authenticated
  using (requester_id = auth.uid() or walker_id = auth.uid());

-- =====================================================================
-- 6. Storage: lock dropoff-photos to the parties of the order
-- =====================================================================
-- Photo paths in the app: pickup/dropoff photos are
-- `<order_id>/pickup_<ts>.jpg` / `<order_id>/dropoff_<ts>.jpg`; receipts
-- are `<user_id>/receipt_<ts>.jpg`; the health probe is
-- `<user_id>/preflight_<ts>.jpg`. The first path segment therefore names
-- either the order (party check) or the uploader (owner check).
drop policy if exists "Authenticated users can upload dropoff photos" on storage.objects;

drop policy if exists "Hoppr dropoff-photos insert party or owner" on storage.objects;
create policy "Hoppr dropoff-photos insert party or owner"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'dropoff-photos'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or exists (
        select 1
        from public.orders o
        where o.id::text = (storage.foldername(name))[1]
          and (o.requester_id = auth.uid() or o.walker_id = auth.uid())
      )
    )
  );

drop policy if exists "Hoppr dropoff-photos select party or owner" on storage.objects;
create policy "Hoppr dropoff-photos select party or owner"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'dropoff-photos'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or exists (
        select 1
        from public.orders o
        where o.id::text = (storage.foldername(name))[1]
          and (o.requester_id = auth.uid() or o.walker_id = auth.uid())
      )
    )
  );

drop policy if exists "Hoppr dropoff-photos delete party or owner" on storage.objects;
create policy "Hoppr dropoff-photos delete party or owner"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'dropoff-photos'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or exists (
        select 1
        from public.orders o
        where o.id::text = (storage.foldername(name))[1]
          and (o.requester_id = auth.uid() or o.walker_id = auth.uid())
      )
    )
  );
