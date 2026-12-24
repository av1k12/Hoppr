-- Google Places selections: names and coordinates live on the order and the walk
-- so matching does not depend on the seeded restaurant and dorm lists.

alter table public.orders
  add column if not exists restaurant_name text,
  add column if not exists restaurant_place_id text,
  add column if not exists restaurant_lat double precision,
  add column if not exists restaurant_lng double precision,
  add column if not exists dropoff_name text,
  add column if not exists dropoff_place_id text,
  add column if not exists dropoff_lat double precision,
  add column if not exists dropoff_lng double precision;

alter table public.orders alter column restaurant_id drop not null;
alter table public.orders alter column dropoff_node_id drop not null;

alter table public.active_walks
  add column if not exists destination_name text,
  add column if not exists destination_place_id text,
  add column if not exists destination_lat double precision,
  add column if not exists destination_lng double precision;

alter table public.active_walks alter column destination_node_id drop not null;

drop function if exists public.find_orders_within_detour(uuid, double precision);
-- The 4-arg version may already exist (applied via the dashboard without a
-- recorded migration); drop it too so the CREATE below does not fail.
drop function if exists public.find_orders_within_detour(uuid, double precision, double precision, double precision);

create function public.find_orders_within_detour(
  p_destination_id uuid default null,
  p_detour_meters double precision default 300,
  p_destination_lat double precision default null,
  p_destination_lng double precision default null
)
returns setof public.orders
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  walker_dest geography;
begin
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
