-- Past-order ratings must stay null until the requester submits feedback.
alter table public.orders
  alter column rating drop default;
