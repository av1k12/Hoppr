-- The payment flow creates orders in `awaiting_payment`, but the
-- order_status enum predates payments. Add the value (idempotent).
alter type public.order_status add value if not exists 'awaiting_payment';
