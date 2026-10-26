-- Remove Panda Express (PMU) from the campus restaurant catalog.
update public.restaurants
set is_active = false
where lower(name) in ('panda express (pmu)', 'panda express');

delete from public.restaurants r
where lower(r.name) in ('panda express (pmu)', 'panda express')
  and not exists (
    select 1 from public.orders o where o.restaurant_id = r.id
  );
