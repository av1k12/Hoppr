-- Spatial matching: pending orders whose dropoff is within the walker's detour radius
-- of their destination campus_node (PostGIS geography distance in meters).

create or replace function public.find_orders_within_detour(
  p_destination_id uuid,
  p_detour_meters double precision
)
returns setof public.orders
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  walker_dest_location geography;
begin
  select location::geography
  into walker_dest_location
  from campus_nodes
  where id = p_destination_id;

  if walker_dest_location is null then
    return;
  end if;

  return query
  select o.*
  from orders o
  join campus_nodes n on n.id = o.dropoff_node_id
  where o.status = 'pending_match'
    and ST_Distance(walker_dest_location, n.location::geography) <= p_detour_meters
  order by o.created_at asc;
end;
$$;

grant execute on function public.find_orders_within_detour(uuid, double precision) to authenticated;
