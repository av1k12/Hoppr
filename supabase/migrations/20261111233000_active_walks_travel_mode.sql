-- How the courier is traveling for this hop. Bike and electric scooter share bicycling.
alter table public.active_walks
  add column if not exists travel_mode text not null default 'walking';

alter table public.active_walks
  drop constraint if exists active_walks_travel_mode_check;

alter table public.active_walks
  add constraint active_walks_travel_mode_check
  check (travel_mode in ('walking', 'bicycling'));
