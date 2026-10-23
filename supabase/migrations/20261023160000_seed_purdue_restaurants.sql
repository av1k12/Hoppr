-- Official Purdue campus restaurants seed.
-- Upserts by name so re-applying refreshes coordinates and activates rows.

-- Legacy short names from earlier seeds / manual inserts
update public.restaurants
set name = 'Chipotle (Chauncey)'
where lower(name) = 'chipotle'
  and not exists (
    select 1 from public.restaurants where lower(name) = 'chipotle (chauncey)'
  );

update public.restaurants
set name = 'Panda Express (PMU)'
where lower(name) = 'panda express'
  and not exists (
    select 1 from public.restaurants where lower(name) = 'panda express (pmu)'
  );

with seed (name, lng, lat) as (
  values
    ('Chipotle (Chauncey)', -86.9080::double precision, 40.4238::double precision),
    ('Panda Express (PMU)', -86.9103, 40.4247),
    ('Chick-fil-A (Frieda Parker)', -86.9210, 40.4274),
    ('Raising Cane''s (State St)', -86.9085, 40.4241),
    ('Starbucks (Third Street)', -86.9172, 40.4275),
    ('Mad Mushroom', -86.9090, 40.4241),
    ('QDOBA (Village)', -86.9088, 40.4239),
    ('Panera Bread (Chauncey)', -86.9079, 40.4235),
    ('Jersey Mike''s (Chauncey)', -86.9083, 40.4237)
),
updated as (
  update public.restaurants as r
  set
    location = st_setsrid(st_makepoint(s.lng, s.lat), 4326),
    is_active = true
  from seed s
  where lower(r.name) = lower(s.name)
  returning r.id
)
insert into public.restaurants (id, name, location, is_active)
select
  gen_random_uuid(),
  s.name,
  st_setsrid(st_makepoint(s.lng, s.lat), 4326),
  true
from seed s
where not exists (
  select 1
  from public.restaurants r
  where lower(r.name) = lower(s.name)
);
