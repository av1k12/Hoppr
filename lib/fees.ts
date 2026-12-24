/**
 * The Hoppr delivery fee schedule (integer cents), as shown at checkout.
 *
 * This copy is DISPLAY-ONLY. The server is authoritative: the same numbers
 * live in supabase/functions/_shared/stripe.ts (ORDER_FEE_SCHEDULE_CENTS),
 * enforced by the orders_fee_schedule CHECK constraint on insert and by
 * create-payment-intent before any charge. A price change must update all
 * three places together — never this file alone.
 */

export const BASE_DELIVERY_FEE_CENTS = 249;
export const DETOUR_FEE_CENTS = 0;
export const PLATFORM_FEE_CENTS = 99;
export const TOTAL_FEE_CENTS =
  BASE_DELIVERY_FEE_CENTS + DETOUR_FEE_CENTS + PLATFORM_FEE_CENTS;
