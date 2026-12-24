-- Hoppr hardening sprint, finding 1 (launch-blocking): a hostile client
-- could INSERT an order with status='matched' (HTTP 201), then walk it
-- matched -> picked_up -> arrived -> delivered with a self-chosen PIN and
-- zero payment, because nothing constrained the status of a NEW row. The
-- BEFORE UPDATE transition trigger (20261223160000) only guards updates,
-- so a row born 'matched' walked the whole state machine legally.
--
-- Fix: a BEFORE INSERT trigger that only lets a row be born
-- 'awaiting_payment'. That is the only status the app ever creates
-- (app/(tabs)/two.tsx inserts status 'awaiting_payment'); every later
-- status is reached by UPDATE, which the transition trigger already
-- guards, and the webhook / confirm-order-payment move
-- awaiting_payment -> pending_match by UPDATE, so they are unaffected.
--
-- Why a trigger and not a CHECK: a CHECK on the status column cannot
-- distinguish INSERT from UPDATE, and updates must be able to set every
-- legal status. The trigger fires on INSERT only.
--
-- Why the role exemption is not a bypass: PostgREST clients connect as
-- `anon` / `authenticated` and can never be `service_role` or `postgres`.
-- The exemption exists only for privileged server-side paths that run as
-- `postgres` -- the Management API database endpoint used by the hostile
-- test fixture setup (scripts/security-tests/setup_test_data.py), which
-- seeds victim orders in pending_match / matched / arrived. This mirrors
-- the service-role check already used by the status-transition trigger
-- (20261223160000). There is no session-variable or client-settable flag.
--
-- Note the column default is 'pending_match', so an INSERT that omits
-- status also lands here: defaults are applied before BEFORE INSERT
-- triggers fire, so NEW.status is 'pending_match' and is rejected.
-- Omitting status is therefore not a way around the guard either.

create or replace function public.orders_enforce_insert_status()
returns trigger
language plpgsql
as $$
begin
  -- Privileged server-side paths only (service role / Management API
  -- endpoint as postgres). Not satisfiable by any PostgREST client.
  if current_user in ('service_role', 'postgres') then
    return new;
  end if;

  if new.status is distinct from 'awaiting_payment' then
    raise exception 'orders may only be created with status awaiting_payment (got %)', new.status;
  end if;

  return new;
end;
$$;

drop trigger if exists orders_enforce_insert_status on public.orders;
create trigger orders_enforce_insert_status
  before insert on public.orders
  for each row execute function public.orders_enforce_insert_status();
