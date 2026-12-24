-- 20261223220000_delivery_edge_cases.sql
--
-- Fixes for the December 23 live-probe findings (Groups A/B). Fee schedule
-- is FROZEN (249 + 0 + 99 = 348c) — nothing here touches it. Security
-- invariants preserved: PIN enforcement, insert-status guard, photo
-- verification, payout idempotency, RLS party-only reads. No SELECT policy
-- is added on order_reports (write-only by design).
--
--  1. Tip / rating guards: tip_amount widened numeric(5,2) -> numeric(7,2)
--     (the $50 / 5000c UI cap could never fit in 999.99) + range CHECK
--     0..5000c + a feedback-window trigger so rating / review_comment /
--     tip_amount can only be SET on a delivered order. A tip of 0 (the
--     column default, present on 31 pre-existing cancelled rows) is not a
--     "set" tip, so the trigger ignores tip_amount = 0 and existing rows
--     validate. Tips set AFTER payout are still not paid out (unchanged).
--  2. Duplicate orders on double-tap: orders.idempotency_key, unique on
--     (requester_id, idempotency_key) where not null. The client generates
--     one key per place-order tap and reuses it on retry; a second insert
--     with the same key conflicts (23505) and the client re-reads the
--     existing order instead of creating a second charge.
--  3. Reports go somewhere: order_reports AFTER INSERT trigger (SECURITY
--     DEFINER, so it can write orders past RLS) sets has_open_report and
--     bumps report_count on the order. The other party is notified by the
--     client calling send-push after the insert (see
--     components/SafetySheetModal.tsx). No auto-refund on reports — owner
--     decision. No support-queue UI exists yet — owner decision.
--  4/8. Walker exit paths: orders.flagged_for_support + support_flag,
--     written by the fail-delivery Edge Function. Pre-pickup restaurant
--     problems cancel + refund (existing refund path); post-pickup
--     failures are flagged for support with NO auto-refund (owner
--     decision, flagged in the report).
--  5. PIN reset + lockout visibility: served by the reset-pickup-code and
--     pin-lockout-status Edge Functions (no schema beyond
--     delivery_pin_attempts, which the reset function clears).
--  6. Clocks on live orders: orders.arrived_at (trigger on transition to
--     arrived), orders.updated_at (trigger), active_walks.last_location_at
--     (trigger on current_location writes), orders.arrived_nudge_sent_at,
--     orders.walker_offline_at, profiles.no_show_strikes. The
--     sweep-stale-orders Edge Function consumes them; it is scheduled by
--     pg_cron every 5 minutes (see the cron job hoppr-sweep-stale-orders)
--     and is also callable from the app poll cycle.
--  7. Dropoff edit: UPDATE grant on the dropoff columns + a trigger that
--     only allows dropoff changes while pending_match / matched.
--     Post-pickup edits need walker consent — NOT implemented (owner
--     decision).
--  9. Cosmetic: a cancelled order's walker_id is cleared by trigger, on
--     every cancel path (client UPDATE and service-role refund-order).
--
-- pg_cron and pg_net were enabled on the live project with this change
-- (create extension pg_cron / pg_net with schema extensions) so the
-- sweeper can be scheduled; the sweeper authenticates with a random key
-- in the service-role-only sweeper_config table, never the service key.

-- =====================================================================
-- New columns
-- =====================================================================
alter table public.orders
  add column if not exists idempotency_key text,
  add column if not exists arrived_at timestamptz,
  add column if not exists updated_at timestamptz not null default now(),
  add column if not exists has_open_report boolean not null default false,
  add column if not exists report_count integer not null default 0,
  add column if not exists flagged_for_support boolean not null default false,
  add column if not exists support_flag text,
  add column if not exists arrived_nudge_sent_at timestamptz,
  add column if not exists walker_offline_at timestamptz;

alter table public.active_walks
  add column if not exists last_location_at timestamptz not null default now();

alter table public.profiles
  add column if not exists no_show_strikes integer not null default 0;

-- =====================================================================
-- 1. Tip range: 0..5000 cents (matches the $50 MAX_CUSTOM_TIP_CENTS cap)
-- =====================================================================
alter table public.orders alter column tip_amount type numeric(7,2);

alter table public.orders
  drop constraint if exists orders_tip_amount_range;
alter table public.orders
  add constraint orders_tip_amount_range
  check (tip_amount is null or (tip_amount >= 0 and tip_amount <= 5000));

-- =====================================================================
-- 1. Feedback window: rating / review_comment / a nonzero tip may only
--    be SET on a delivered order. INSERTs and UPDATEs both checked; a
--    tip of 0 is the column default, not a set tip.
-- =====================================================================
create or replace function public.orders_enforce_feedback_window()
returns trigger
language plpgsql
as $$
declare
  v_status text;
begin
  if tg_op = 'INSERT' then
    v_status := new.status;
  else
    v_status := old.status;
  end if;
  if (new.tip_amount is not null and new.tip_amount <> 0)
     or new.rating is not null
     or new.review_comment is not null
  then
    if tg_op = 'UPDATE'
       and (old.tip_amount is not distinct from new.tip_amount)
       and (old.rating is not distinct from new.rating)
       and (old.review_comment is not distinct from new.review_comment)
    then
      -- Feedback fields untouched by this update; pass through.
      return new;
    end if;
    if v_status is distinct from 'delivered' then
      raise exception 'rating, review and tip can only be set on a delivered order (order is %)', v_status;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists orders_enforce_feedback_window on public.orders;
create trigger orders_enforce_feedback_window
  before insert or update of rating, review_comment, tip_amount on public.orders
  for each row execute function public.orders_enforce_feedback_window();

-- =====================================================================
-- 7. Dropoff edit window: dropoff columns may only change while the
--    order is pending_match or matched (pre-pickup). Post-pickup edits
--    need walker consent — not implemented.
-- =====================================================================
create or replace function public.orders_enforce_dropoff_edit_window()
returns trigger
language plpgsql
as $$
begin
  if (old.dropoff_name is distinct from new.dropoff_name)
     or (old.dropoff_place_id is distinct from new.dropoff_place_id)
     or (old.dropoff_lat is distinct from new.dropoff_lat)
     or (old.dropoff_lng is distinct from new.dropoff_lng)
  then
    if old.status not in ('pending_match', 'matched') then
      raise exception 'dropoff can only be changed before pickup (order is %)', old.status;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists orders_enforce_dropoff_edit_window on public.orders;
create trigger orders_enforce_dropoff_edit_window
  before update of dropoff_name, dropoff_place_id, dropoff_lat, dropoff_lng on public.orders
  for each row execute function public.orders_enforce_dropoff_edit_window();

-- =====================================================================
-- 6. Clocks: updated_at on every update; arrived_at on transition to
--    arrived; last_location_at on walker location writes.
-- =====================================================================
create or replace function public.orders_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists orders_touch_updated_at on public.orders;
create trigger orders_touch_updated_at
  before update on public.orders
  for each row execute function public.orders_touch_updated_at();

create or replace function public.orders_stamp_arrived_at()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'arrived' and old.status is distinct from 'arrived' then
    new.arrived_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists orders_stamp_arrived_at on public.orders;
create trigger orders_stamp_arrived_at
  before update of status on public.orders
  for each row execute function public.orders_stamp_arrived_at();

create or replace function public.active_walks_touch_last_location_at()
returns trigger
language plpgsql
as $$
begin
  new.last_location_at := now();
  return new;
end;
$$;

drop trigger if exists active_walks_touch_last_location_at on public.active_walks;
create trigger active_walks_touch_last_location_at
  before update of current_location on public.active_walks
  for each row execute function public.active_walks_touch_last_location_at();

-- =====================================================================
-- 9. Cancelling an order clears walker_id (every cancel path).
-- =====================================================================
create or replace function public.orders_clear_walker_on_cancel()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'cancelled' then
    new.walker_id := null;
  end if;
  return new;
end;
$$;

drop trigger if exists orders_clear_walker_on_cancel on public.orders;
create trigger orders_clear_walker_on_cancel
  before update of status on public.orders
  for each row execute function public.orders_clear_walker_on_cancel();

-- =====================================================================
-- 2. Order-creation idempotency key.
-- =====================================================================
create unique index if not exists orders_idempotency_key_uidx
  on public.orders (requester_id, idempotency_key)
  where idempotency_key is not null;

-- =====================================================================
-- 3. Report flag: a filed report marks the order for support review.
--    SECURITY DEFINER so the trigger can update orders past RLS; the
--    function only ever touches the reported order's flag columns.
-- =====================================================================
create or replace function public.order_reports_flag_order()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.orders
    set has_open_report = true,
        report_count = report_count + 1,
        flagged_for_support = true,
        support_flag = coalesce(new.reason, 'report')
    where id = new.order_id;
  return new;
end;
$$;

drop trigger if exists order_reports_flag_order on public.order_reports;
create trigger order_reports_flag_order
  after insert on public.order_reports
  for each row execute function public.order_reports_flag_order();

-- =====================================================================
-- Grants: dropoff columns become client-updatable (the trigger above
-- enforces the status window); the idempotency key is client-insertable.
-- New flag/clock columns are server-written (service role) and party-
-- readable through the existing table-level SELECT grant.
-- =====================================================================
grant update (dropoff_name, dropoff_place_id, dropoff_lat, dropoff_lng)
  on public.orders to authenticated;
grant insert (idempotency_key) on public.orders to authenticated;

-- =====================================================================
-- Sweeper auth: a random key only the service role (and postgres) can
-- read. The sweep-stale-orders Edge Function checks the
-- x-hoppr-sweeper-key header against this table; pg_cron passes it.
-- No grants to anon / authenticated; RLS enabled with no policies.
-- =====================================================================
create table if not exists public.sweeper_config (
  key text primary key,
  value text not null
);
alter table public.sweeper_config enable row level security;
revoke all on table public.sweeper_config from anon, authenticated;
grant all on table public.sweeper_config to service_role;
