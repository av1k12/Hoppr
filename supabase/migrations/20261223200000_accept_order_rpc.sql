-- 20261223200000_accept_order_rpc.sql
--
-- Fix: walkers still could not accept pending orders after the merged
-- UPDATE policy (20261223190000). Empirically, a direct REST update by a
-- non-party walker on a pending_match order returns 200 with 0 rows,
-- while party updates (requester cancel, walker rating on a matched
-- order) succeed through the same policy -- and the status-transition
-- trigger is not involved (a walker_id-only update with no status
-- change fails identically). The direct-update accept path is therefore
-- abandoned: claiming now goes through this SECURITY DEFINER function,
-- which runs as the function owner (bypasses RLS) and enforces the
-- accept rule server-side.
--
-- The function locks the order row first (SELECT ... FOR UPDATE), so two
-- walkers accepting the same order concurrently serialize: the second
-- sees the already-matched row and errors. Exactly one walker wins.
--
-- Guards (all enforced here, since the caller supplies only the order id):
--   * caller must be authenticated (auth.uid() not null);
--   * the order must exist and be pending_match;
--   * the caller must not be the requester (a requester cannot claim
--     their own order);
--   * the order must not already have a walker.
-- The walker is always auth.uid() -- there is no walker_id parameter,
-- so an accept can never assign the order to a different user.
-- The status-transition trigger still fires on the internal UPDATE and
-- enforces pending_match -> matched by the accepting walker.
-- No payment check here: pending_match is the gate, exactly as the
-- direct update behaved (orders only reach pending_match once paid,
-- via the webhook or the paid-only requester fast path).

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
-- Supabase's default function ACL also grants EXECUTE to anon explicitly,
-- so the revoke from public alone leaves anon able to call it (the
-- function's null-uid guard would still reject anon callers, but deny
-- it outright instead).
revoke execute on function public.accept_order(uuid) from anon;
