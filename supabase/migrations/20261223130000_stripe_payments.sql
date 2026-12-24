-- Stripe payments: payment status + Connect payout tracking.
--
-- The orders/profiles tables were created outside migrations, so every
-- change here is idempotent (`if not exists`) and safe to re-run.
-- Payment flow: an order is created in `awaiting_payment`, the
-- create-payment-intent Edge Function charges base + detour + platform fee
-- (integer cents), and the order only becomes `pending_match` once the
-- PaymentIntent is confirmed (client-side after the PaymentSheet closes,
-- and server-side via the stripe-webhook on payment_intent.succeeded).
-- Walker payouts are Stripe transfers to the walker's Connect account,
-- recorded on the order once delivered.

alter table public.profiles
  add column if not exists stripe_account_id text;

alter table public.profiles
  add column if not exists stripe_onboarding_complete boolean not null default false;

alter table public.orders
  add column if not exists payment_status text not null default 'unpaid';

alter table public.orders
  add column if not exists stripe_transfer_id text;

alter table public.orders
  add column if not exists stripe_refund_id text;

alter table public.orders
  add column if not exists walker_payout_cents integer;

alter table public.orders
  add column if not exists paid_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'orders_payment_status_check'
  ) then
    alter table public.orders
      add constraint orders_payment_status_check
      check (payment_status in (
        'unpaid', 'requires_payment', 'paid', 'failed', 'refunded', 'partially_refunded'
      ));
  end if;
end $$;
