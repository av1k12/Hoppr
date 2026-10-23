-- Official Purdue campus_nodes seed (residence halls + PMU).
-- Upserts by name so re-applying the migration refreshes coordinates.

-- Legacy short name from early seeds
update public.campus_nodes
set name = 'Earhart Hall'
where lower(name) = 'earhart'
  and not exists (
    select 1 from public.campus_nodes where lower(name) = 'earhart hall'
  );

with seed (name, lng, lat) as (
  values
    ('Cary Quadrangle', -86.9183::double precision, 40.4300::double precision),
    ('Earhart Hall', -86.9239, 40.4267),
    ('First Street Towers', -86.9248, 40.4276),
    ('Frieda Parker Hall', -86.9210, 40.4274),
    ('Griffin Hall North', -86.9213, 40.4295),
    ('Griffin Hall South', -86.9230, 40.4270),
    ('Harrison Hall', -86.9255, 40.4255),
    ('Hawkins Hall', -86.9137, 40.4233),
    ('Hillenbrand Hall', -86.9273, 40.4267),
    ('Honors College', -86.9196, 40.4271),
    ('McCutcheon Hall', -86.9272, 40.4256),
    ('Meredith Hall', -86.9213, 40.4263),
    ('Meredith South', -86.9213, 40.4253),
    ('Owen Hall', -86.9248, 40.4285),
    ('Shreve Hall', -86.9238, 40.4256),
    ('Tarkington Hall', -86.9210, 40.4285),
    ('Wiley Hall', -86.9210, 40.4295),
    ('Winifred Parker Hall', -86.9210, 40.4265),
    ('PMU', -86.9109, 40.4247)
),
updated as (
  update public.campus_nodes as n
  set location = st_setsrid(st_makepoint(s.lng, s.lat), 4326)
  from seed s
  where lower(n.name) = lower(s.name)
  returning n.id
)
insert into public.campus_nodes (name, location)
select
  s.name,
  st_setsrid(st_makepoint(s.lng, s.lat), 4326)
from seed s
where not exists (
  select 1
  from public.campus_nodes n
  where lower(n.name) = lower(s.name)
);
