-- Let logged-out users read the public seed catalog.
--
-- The app fetches campus_nodes (and restaurants) on startup, before
-- sign-in, so the anon role was getting "permission denied for table
-- campus_nodes" on the login screen. Both tables are public reference
-- data (names + locations only) and read-only for clients; writes stay
-- service-role only, as set by 20261223140000.

grant select on table public.restaurants to anon;
grant select on table public.campus_nodes to anon;

drop policy if exists restaurants_select_anon on public.restaurants;
create policy restaurants_select_anon
  on public.restaurants for select to anon
  using (true);

drop policy if exists campus_nodes_select_anon on public.campus_nodes;
create policy campus_nodes_select_anon
  on public.campus_nodes for select to anon
  using (true);
