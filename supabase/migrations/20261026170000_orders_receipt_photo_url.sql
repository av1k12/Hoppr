-- Store restaurant confirmation screenshots uploaded at checkout.
alter table public.orders
  add column if not exists receipt_photo_url text;
