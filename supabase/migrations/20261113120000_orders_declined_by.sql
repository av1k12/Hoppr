-- Couriers who released or should not be offered this order again.
alter table public.orders
  add column if not exists declined_by uuid[] not null default '{}';
