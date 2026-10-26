-- Optional requester notes for where/how to leave the order.
alter table public.orders
  add column if not exists dropoff_instructions text;
