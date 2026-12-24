/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { decideFailDelivery } from '../lib/failDelivery.ts';

describe('fail-delivery decisions', () => {
  it('cant_complete from matched releases the order back to the pool', () => {
    assert.deepEqual(
      decideFailDelivery({ kind: 'cant_complete', orderStatus: 'matched', callerIsWalker: true }),
      { ok: true, outcome: 'released_to_pool' }
    );
  });

  it('cant_complete from picked_up / arrived flags for support (no auto-refund)', () => {
    for (const status of ['picked_up', 'arrived'] as const) {
      assert.deepEqual(
        decideFailDelivery({ kind: 'cant_complete', orderStatus: status, callerIsWalker: true }),
        { ok: true, outcome: 'flagged_for_support' },
        status
      );
    }
  });

  it('restaurant_problem from matched cancels and refunds', () => {
    assert.deepEqual(
      decideFailDelivery({ kind: 'restaurant_problem', orderStatus: 'matched', callerIsWalker: true }),
      { ok: true, outcome: 'cancelled_and_refunded' }
    );
  });

  it('restaurant_problem after pickup is a 409 (use cant_complete instead)', () => {
    for (const status of ['picked_up', 'arrived'] as const) {
      const result = decideFailDelivery({
        kind: 'restaurant_problem',
        orderStatus: status,
        callerIsWalker: true,
      });
      assert.equal(result.ok, false, status);
      if (!result.ok) assert.equal(result.status, 409, status);
    }
  });

  it('rejects non-walkers (403) and terminal / pool states (409)', () => {
    const notWalker = decideFailDelivery({
      kind: 'cant_complete',
      orderStatus: 'matched',
      callerIsWalker: false,
    });
    assert.equal(notWalker.ok, false);
    if (!notWalker.ok) assert.equal(notWalker.status, 403);

    for (const status of ['pending_match', 'delivered', 'cancelled', 'awaiting_payment'] as const) {
      const result = decideFailDelivery({ kind: 'cant_complete', orderStatus: status, callerIsWalker: true });
      assert.equal(result.ok, false, status);
      if (!result.ok) assert.equal(result.status, 409, status);
    }
  });
});
