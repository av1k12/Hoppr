/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BASE_DELIVERY_FEE_CENTS,
  DETOUR_FEE_CENTS,
  PLATFORM_FEE_CENTS,
  TOTAL_FEE_CENTS,
} from '../lib/fees.ts';
import {
  computeOrderTotalCents,
  computeWalkerPayoutCents,
  EXPECTED_ORDER_TOTAL_CENTS,
  FEE_SPLIT,
  MAX_ORDER_TOTAL_CENTS,
  ORDER_FEE_SCHEDULE_CENTS,
  orderFeesMatchSchedule,
  type OrderPricingRow,
} from '../supabase/functions/_shared/stripe.ts';

const SCHEDULE: OrderPricingRow = { base_delivery_fee: 249, detour_fee: 0, platform_fee: 99 };

describe('client/server fee schedule agreement', () => {
  it('lib/fees.ts (display) matches the canonical server schedule exactly', () => {
    assert.equal(BASE_DELIVERY_FEE_CENTS, ORDER_FEE_SCHEDULE_CENTS.base_delivery_fee);
    assert.equal(DETOUR_FEE_CENTS, ORDER_FEE_SCHEDULE_CENTS.detour_fee);
    assert.equal(PLATFORM_FEE_CENTS, ORDER_FEE_SCHEDULE_CENTS.platform_fee);
    assert.equal(TOTAL_FEE_CENTS, EXPECTED_ORDER_TOTAL_CENTS);
    assert.equal(TOTAL_FEE_CENTS, 348);
  });

  it('the schedule total is the sum of its parts, in integer cents', () => {
    assert.equal(
      ORDER_FEE_SCHEDULE_CENTS.base_delivery_fee +
        ORDER_FEE_SCHEDULE_CENTS.detour_fee +
        ORDER_FEE_SCHEDULE_CENTS.platform_fee,
      EXPECTED_ORDER_TOTAL_CENTS
    );
    assert.ok(Number.isInteger(EXPECTED_ORDER_TOTAL_CENTS));
    assert.ok(EXPECTED_ORDER_TOTAL_CENTS > 0);
    assert.ok(EXPECTED_ORDER_TOTAL_CENTS <= MAX_ORDER_TOTAL_CENTS);
  });
});

describe('fee-match validation: tampered schedules fail', () => {
  it('rejects an off-by-one cent in any single fee', () => {
    const offByOne: OrderPricingRow[] = [
      { base_delivery_fee: 248, detour_fee: 0, platform_fee: 99 },
      { base_delivery_fee: 250, detour_fee: 0, platform_fee: 99 },
      { base_delivery_fee: 249, detour_fee: 1, platform_fee: 99 },
      { base_delivery_fee: 249, detour_fee: 0, platform_fee: 98 },
      { base_delivery_fee: 249, detour_fee: 0, platform_fee: 100 },
    ];
    for (const fees of offByOne) {
      assert.equal(orderFeesMatchSchedule(fees), false, JSON.stringify(fees));
    }
  });

  it('rejects swapped fees even when the total is still 348', () => {
    // base 99 + detour 0 + platform 249 still totals 348 — the split
    // matters (walker vs platform), so the schedule must match per-field.
    const swapped: OrderPricingRow = { base_delivery_fee: 99, detour_fee: 0, platform_fee: 249 };
    assert.equal(
      computeOrderTotalCents(swapped),
      348,
      'total alone cannot validate the split'
    );
    assert.equal(orderFeesMatchSchedule(swapped), false);
    // A detour/platform swap totals 348 too and must also fail.
    assert.equal(
      orderFeesMatchSchedule({ base_delivery_fee: 249, detour_fee: 99, platform_fee: 0 }),
      false
    );
  });

  it('rejects the legacy base-300 price and other historical prices', () => {
    for (const base of [300, 299, 200, 0]) {
      assert.equal(
        orderFeesMatchSchedule({ base_delivery_fee: base, detour_fee: 0, platform_fee: 99 }),
        false,
        `base ${base}`
      );
    }
  });

  it('rejects zero fees in any combination', () => {
    const zeroed: OrderPricingRow[] = [
      { base_delivery_fee: 0, detour_fee: 0, platform_fee: 0 },
      { base_delivery_fee: 0, detour_fee: 0, platform_fee: 99 },
      { base_delivery_fee: 249, detour_fee: 0, platform_fee: 0 },
    ];
    for (const fees of zeroed) {
      assert.equal(orderFeesMatchSchedule(fees), false, JSON.stringify(fees));
    }
    // ...but a zero TIP is fine: the tip is not part of the schedule.
    assert.equal(
      orderFeesMatchSchedule({ ...SCHEDULE, tip_amount: 0 }),
      true
    );
    assert.equal(orderFeesMatchSchedule({ ...SCHEDULE, tip_amount: 500 }), true);
  });

  it('rejects null, fractional, negative, and non-numeric fees', () => {
    const bad: OrderPricingRow[] = [
      { base_delivery_fee: null, detour_fee: 0, platform_fee: 99 },
      { base_delivery_fee: 249, detour_fee: null, platform_fee: 99 },
      { base_delivery_fee: 249, detour_fee: 0, platform_fee: null },
      { base_delivery_fee: 249.5, detour_fee: 0, platform_fee: 99 },
      { base_delivery_fee: 249, detour_fee: 0.5, platform_fee: 99 },
      { base_delivery_fee: -249, detour_fee: 0, platform_fee: 99 },
      { base_delivery_fee: 249, detour_fee: -1, platform_fee: 99 },
      { base_delivery_fee: 249, detour_fee: 0, platform_fee: -99 },
      { base_delivery_fee: Number.NaN, detour_fee: 0, platform_fee: 99 },
      { base_delivery_fee: Number.POSITIVE_INFINITY, detour_fee: 0, platform_fee: 99 },
    ];
    for (const fees of bad) {
      assert.equal(orderFeesMatchSchedule(fees), false, JSON.stringify(fees));
      assert.equal(computeOrderTotalCents(fees), null, JSON.stringify(fees));
    }
  });
});

describe('computeOrderTotalCents bounds', () => {
  it('returns 348 for the exact schedule', () => {
    assert.equal(computeOrderTotalCents(SCHEDULE), 348);
  });

  it('returns the stored total for any valid (non-schedule) fees — total alone is not validation', () => {
    assert.equal(
      computeOrderTotalCents({ base_delivery_fee: 100, detour_fee: 50, platform_fee: 25 }),
      175
    );
  });

  it('rejects a zero total', () => {
    assert.equal(
      computeOrderTotalCents({ base_delivery_fee: 0, detour_fee: 0, platform_fee: 0 }),
      null
    );
  });

  it('accepts the maximum total of exactly $100.00 and rejects one cent more', () => {
    assert.equal(MAX_ORDER_TOTAL_CENTS, 10000);
    assert.equal(
      computeOrderTotalCents({ base_delivery_fee: 9901, detour_fee: 0, platform_fee: 99 }),
      10000
    );
    assert.equal(
      computeOrderTotalCents({ base_delivery_fee: 9902, detour_fee: 0, platform_fee: 99 }),
      null
    );
  });
});

describe('walker payout split (FEE_SPLIT)', () => {
  it('the walker keeps base + detour, the platform keeps the platform fee', () => {
    assert.deepEqual([...FEE_SPLIT.walkerKeeps], ['base_delivery_fee', 'detour_fee']);
    assert.deepEqual([...FEE_SPLIT.platformKeeps], ['platform_fee']);
  });

  it('pays base + detour with no tip', () => {
    assert.equal(computeWalkerPayoutCents(SCHEDULE), 249);
  });

  it('includes a tip when set, and treats a missing tip as zero', () => {
    assert.equal(computeWalkerPayoutCents({ ...SCHEDULE, tip_amount: 500 }), 749);
    assert.equal(computeWalkerPayoutCents({ ...SCHEDULE, tip_amount: null }), 249);
    assert.equal(computeWalkerPayoutCents({ ...SCHEDULE, tip_amount: undefined }), 249);
    assert.equal(computeWalkerPayoutCents({ ...SCHEDULE, tip_amount: 0 }), 249);
  });

  it('rejects a zero payout, a negative tip, and fractional amounts', () => {
    assert.equal(
      computeWalkerPayoutCents({ base_delivery_fee: 0, detour_fee: 0, platform_fee: 99 }),
      null
    );
    assert.equal(computeWalkerPayoutCents({ ...SCHEDULE, tip_amount: -100 }), null);
    assert.equal(computeWalkerPayoutCents({ ...SCHEDULE, tip_amount: 1.5 }), null);
    assert.equal(
      computeWalkerPayoutCents({ base_delivery_fee: null, detour_fee: 0, platform_fee: 99 }),
      null
    );
  });

  it('walker payout plus platform fee equals the order total when there is no tip', () => {
    const payout = computeWalkerPayoutCents(SCHEDULE);
    const total = computeOrderTotalCents(SCHEDULE);
    assert.equal(payout! + ORDER_FEE_SCHEDULE_CENTS.platform_fee, total);
  });
});
