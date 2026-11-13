-- Marks a delivery the courier left at the door after photographing the drop.
alter table public.orders
  add column if not exists unattended_dropoff boolean not null default false;
