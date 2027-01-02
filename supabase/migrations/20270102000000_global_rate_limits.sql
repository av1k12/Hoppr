-- 20270102000000_global_rate_limits.sql
--
-- Global rate limit: a server-side backstop against one bot hammering the
-- API. The per-action caps (email codes 5/hr per address, PIN lockout
-- after 5 wrong guesses in 10 min) stop abuse of one address or one code,
-- but a bot with an account could still loop any endpoint thousands of
-- times an hour. This closes that hole.
--
-- Design (follows the email-code pattern in 20261223150000 + _shared/rateLimit.ts):
--
--   * Limit state lives in Postgres (table `global_rate_limits`,
--     service-role only), never in Edge Function memory.
--   * One atomic SQL function, `check_global_rate_limit(key, limit,
--     window_seconds)`, does check-and-increment in a single upsert, so
--     concurrent callers cannot race past the ceiling. It returns 0 when
--     the call is allowed, or the retry-after in seconds when limited.
--     Edge Functions call it via the service-role client; the three RPCs
--     the app uses call it directly (they are SECURITY DEFINER or run as
--     the authenticated caller, and the guard function itself is SECURITY
--     DEFINER).
--   * The same per-user bucket is shared across every surface, so one
--     user hammering any endpoint consumes one budget.
--
-- Ceilings — generous on purpose; a real user must never hit them:
--
--   * Per user, all endpoints: 600 requests / 10 minutes (60/min). The
--     hottest normal path is the Deliver poll at one RPC every 15s =
--     40 requests / 10 min, so the ceiling is 15x the poll rate. A bot
--     looping at more than 1 request/second per account is cut off.
--   * Per user, code sends (all addresses, both purposes): 20 / hour.
--     A real user sends 1-3 codes ever; the per-email cap (5/hr) already
--     bounds one address, this bounds one account spamming many addresses.
--   * Per IP, code sends: 600 / hour. Second layer for account rotation
--     from one IP. Campus NAT shares egress IPs, so this is deliberately
--     high — it only stops bulk abuse, never a launch-day sign-up rush.
--   * Per IP, verify attempts: 600 / hour. The per-code guess cap (5)
--     already bounds one code; this bounds guessing across many codes.
--
-- What is NOT limited (deliberately):
--
--   * sweep-stale-orders (pg_cron, service key) and stripe-webhook
--     (Stripe signature verification): limiting either could drop real
--     work — a missed sweep strands orders, a dropped webhook loses a
--     payment event. The sweeper runs every 5 min, the webhook fires
--     once per payment; neither is a bot vector.
--   * Supabase Auth sign-up/sign-in itself: those endpoints are governed
--     by Supabase's own Auth rate limits (dashboard-configured), not by
--     code in this repo.
--
-- Failure mode: if the guard function is missing (migration not applied
-- yet), the Edge Function helpers fail OPEN — they log and allow the
-- call — so deploying the functions before the migration can never break
-- real traffic. The RPC guards only exist once this migration is applied.
--
-- Stale rows: a row per user/IP is tiny, and an expired window resets on
-- next use, so old rows are harmless. A future migration can add a
-- periodic cleanup; nothing here depends on it.

-- =====================================================================
-- 1. Limit state table (service-role only, like email_code_rate_limits)
-- =====================================================================
create table if not exists public.global_rate_limits (
  key text primary key,
  window_start timestamptz not null default now(),
  request_count integer not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.global_rate_limits enable row level security;

-- Deny all client roles; Edge Functions use the service role (bypasses
-- RLS) and the guard function below is SECURITY DEFINER.
revoke all on table public.global_rate_limits from anon, authenticated;
grant all on table public.global_rate_limits to service_role;

-- =====================================================================
-- 2. Atomic check-and-increment guard
--    Returns 0 when the call is allowed, or retry-after seconds when the
--    ceiling is hit. Fixed windows: once the window expires, the next
--    call starts a fresh window at count 1.
-- =====================================================================
create or replace function public.check_global_rate_limit(
  p_key text,
  p_limit integer,
  p_window_seconds integer
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_window_start timestamptz;
  v_count integer;
  v_retry_after integer := 0;
begin
  insert into public.global_rate_limits (key, window_start, request_count, updated_at)
  values (p_key, v_now, 1, v_now)
  on conflict (key) do update set
    window_start = case
      when global_rate_limits.window_start < v_now - make_interval(secs => p_window_seconds)
      then v_now else global_rate_limits.window_start end,
    request_count = case
      when global_rate_limits.window_start < v_now - make_interval(secs => p_window_seconds)
      then 1 else global_rate_limits.request_count + 1 end,
    updated_at = v_now
  returning window_start, request_count into v_window_start, v_count;

  if v_count > p_limit then
    v_retry_after := greatest(
      1,
      ceil(extract(epoch from (v_window_start + make_interval(secs => p_window_seconds) - v_now)))
    )::integer;
  end if;
  return v_retry_after;
end;
$$;

revoke all on function public.check_global_rate_limit(text, integer, integer) from public;
grant execute on function public.check_global_rate_limit(text, integer, integer) to authenticated, service_role;

-- =====================================================================
-- 3. Guard the RPCs the app actually calls.
--    All three share the per-user bucket (600 / 10 min). A tripped limit
--    raises 'Too many requests...' — the Deliver poll treats that as a
--    quiet transient and retries on the next 15s tick (see
--    app/(tabs)/index.tsx), so a limited walker sees nothing break.
-- =====================================================================

-- accept_order: guard after the null-uid check (uid is known non-null here).
create or replace function public.accept_order(p_order_id uuid)
returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_order public.orders;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  if public.check_global_rate_limit('user:' || v_uid::text, 600, 600) > 0 then
    raise exception 'Too many requests. Try again in a few minutes.';
  end if;

  -- Lock the row: concurrent accepts serialize here, exactly one wins.
  select * into v_order
  from public.orders
  where id = p_order_id
  for update;

  if v_order.id is null then
    raise exception 'order not found';
  end if;
  if v_order.status <> 'pending_match' then
    raise exception 'order is not pending_match (current: %)', v_order.status;
  end if;
  if v_order.requester_id = v_uid then
    raise exception 'requester cannot accept their own order';
  end if;
  if v_order.walker_id is not null then
    raise exception 'order already claimed';
  end if;

  update public.orders
  set status = 'matched',
      walker_id = v_uid,
      matched_at = now()
  where id = p_order_id
  returning * into v_order;

  return v_order;
end;
$$;

revoke execute on function public.accept_order(uuid) from public;
grant execute on function public.accept_order(uuid) to authenticated;
revoke execute on function public.accept_order(uuid) from anon;

-- find_orders_within_detour: same query as 20261113140000, now VOLATILE
-- (a STABLE function cannot write the rate-limit counter) with the guard
-- first. The guard only applies when the caller is authenticated — anon
-- callers get nothing from this query anyway (the orders SELECT policy
-- requires being a party), so there is no identity to key on.
create or replace function public.find_orders_within_detour(
  p_destination_id uuid default null,
  p_detour_meters double precision default 300,
  p_destination_lat double precision default null,
  p_destination_lng double precision default null
)
returns setof public.orders
language plpgsql
volatile
security invoker
set search_path = public
as $$
declare
  walker_dest geography;
  v_uid uuid := auth.uid();
begin
  if v_uid is not null
    and public.check_global_rate_limit('user:' || v_uid::text, 600, 600) > 0 then
    raise exception 'Too many requests. Try again in a few minutes.';
  end if;

  if p_destination_lat is not null and p_destination_lng is not null then
    walker_dest := ST_SetSRID(ST_MakePoint(p_destination_lng, p_destination_lat), 4326)::geography;
  elsif p_destination_id is not null then
    select location::geography
    into walker_dest
    from campus_nodes
    where id = p_destination_id;
  end if;

  if walker_dest is null then
    return;
  end if;

  return query
  select o.*
  from orders o
  left join campus_nodes n on n.id = o.dropoff_node_id
  where o.status = 'pending_match'
    and ST_Distance(
      walker_dest,
      coalesce(
        case
          when o.dropoff_lat is not null and o.dropoff_lng is not null then
            ST_SetSRID(ST_MakePoint(o.dropoff_lng, o.dropoff_lat), 4326)::geography
          else null
        end,
        n.location::geography
      )
    ) <= p_detour_meters
  order by o.created_at asc;
end;
$$;

grant execute on function public.find_orders_within_detour(uuid, double precision, double precision, double precision) to authenticated;

-- get_profile_names: same query as 20261223160000, rewritten from LANGUAGE
-- SQL to plpgsql so the guard can run first (a SQL-language function
-- cannot raise, and a guard in the WHERE clause would increment once per
-- row). VOLATILE for the same write reason as above. Grant stays
-- authenticated-only, so the caller always has a uid.
create or replace function public.get_profile_names(p_ids uuid[])
returns table (id uuid, full_name text)
language plpgsql
volatile
security definer
set search_path = public
as $$
begin
  -- Grant is authenticated-only, so the caller always has a uid; the
  -- null check is defensive (a null key would violate the table's PK).
  if auth.uid() is not null
    and public.check_global_rate_limit('user:' || auth.uid()::text, 600, 600) > 0 then
    raise exception 'Too many requests. Try again in a few minutes.';
  end if;

  return query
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
end;
$$;

revoke execute on function public.get_profile_names(uuid[]) from public;
grant execute on function public.get_profile_names(uuid[]) to authenticated;
