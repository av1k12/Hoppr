/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPECTED_ORDER_TOTAL_CENTS,
  MAX_ORDER_TOTAL_CENTS,
  ORDER_FEE_SCHEDULE_CENTS,
  computeOrderTotalCents,
  orderFeesMatchSchedule,
} from '../supabase/functions/_shared/stripe.ts';

/**
 * The fee schedule is the single source of truth for what an order costs.
 * The client shows the same numbers (lib/fees.ts) and the database binds
 * new inserts to them (orders_fee_schedule CHECK constraint), but the
 * charge itself is derived here — a tampered order must fail validation
 * before Stripe ever sees it.
 */
describe('order fee schedule', () => {
  it('is the published flat rate: $2.49 base + $0 detour + $0.99 service', () => {
    assert.equal(ORDER_FEE_SCHEDULE_CENTS.base_delivery_fee, 249);
    assert.equal(ORDER_FEE_SCHEDULE_CENTS.detour_fee, 0);
    assert.equal(ORDER_FEE_SCHEDULE_CENTS.platform_fee, 99);
    assert.equal(EXPECTED_ORDER_TOTAL_CENTS, 348);
    assert.ok(EXPECTED_ORDER_TOTAL_CENTS <= MAX_ORDER_TOTAL_CENTS);
  });

  it('accepts an order whose stored fees match the schedule exactly', () => {
    assert.equal(
      orderFeesMatchSchedule({ base_delivery_fee: 249, detour_fee: 0, platform_fee: 99 }),
      true
    );
    assert.equal(
      computeOrderTotalCents({ base_delivery_fee: 249, detour_fee: 0, platform_fee: 99 }),
      348
    );
  });

  it('rejects a zero-fee order and any other tampered fee combination', () => {
    const tampered = [
      { base_delivery_fee: 0, detour_fee: 0, platform_fee: 0 },
      { base_delivery_fee: 0, detour_fee: 0, platform_fee: 99 },
      { base_delivery_fee: 249, detour_fee: 0, platform_fee: 0 },
      { base_delivery_fee: 1, detour_fee: 0, platform_fee: 1 },
      // The legacy base-300 price predates the 249 schedule: it is kept in
      // history but must not be charged for a new order.
      { base_delivery_fee: 300, detour_fee: 0, platform_fee: 99 },
      { base_delivery_fee: 249, detour_fee: 100, platform_fee: 99 },
    ];
    for (const fees of tampered) {
      assert.equal(orderFeesMatchSchedule(fees), false, JSON.stringify(fees));
    }
  });

  it('rejects missing, fractional, or negative fees', () => {
    assert.equal(
      orderFeesMatchSchedule({ base_delivery_fee: null, detour_fee: 0, platform_fee: 99 }),
      false
    );
    assert.equal(
      orderFeesMatchSchedule({ base_delivery_fee: 249.5, detour_fee: 0, platform_fee: 99 }),
      false
    );
    assert.equal(
      orderFeesMatchSchedule({ base_delivery_fee: -249, detour_fee: 0, platform_fee: 99 }),
      false
    );
    assert.equal(
      computeOrderTotalCents({ base_delivery_fee: null, detour_fee: 0, platform_fee: 99 }),
      null
    );
  });
});
