/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appendDeclinedWalker, canReleaseOrder } from '../lib/orderRelease.ts';
import type { OrderStatus } from '../types/database.ts';

const WALKER = 'walker-1';
const OTHER = 'walker-2';
const REQUESTER = 'requester-1';

describe('release-order decision', () => {
  it('allows the matched walker to release a matched order', () => {
    assert.deepEqual(
      canReleaseOrder({ orderStatus: 'matched', walkerId: WALKER, callerId: WALKER }),
      { ok: true }
    );
  });

  it('rejects a release by anyone but the matched walker (403)', () => {
    for (const callerId of [OTHER, REQUESTER, 'stranger-1']) {
      const result = canReleaseOrder({ orderStatus: 'matched', walkerId: WALKER, callerId });
      assert.equal(result.ok, false, callerId);
      if (!result.ok) assert.equal(result.status, 403, callerId);
    }
    // An order with no walker assigned has no walker who may release it.
    const unassigned = canReleaseOrder({ orderStatus: 'matched', walkerId: null, callerId: WALKER });
    assert.equal(unassigned.ok, false);
    if (!unassigned.ok) assert.equal(unassigned.status, 403);
  });

  it('rejects a release from any status other than matched (409)', () => {
    const statuses: OrderStatus[] = [
      'awaiting_payment',
      'pending_match',
      'picked_up',
      'arrived',
      'delivered',
      'cancelled',
    ];
    for (const orderStatus of statuses) {
      const result = canReleaseOrder({ orderStatus, walkerId: WALKER, callerId: WALKER });
      assert.equal(result.ok, false, orderStatus);
      if (!result.ok) assert.equal(result.status, 409, orderStatus);
    }
  });

  it('the walker check comes before the status check (a stranger on a picked-up order gets 403, not 409)', () => {
    const result = canReleaseOrder({ orderStatus: 'picked_up', walkerId: WALKER, callerId: OTHER });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 403);
  });
});

describe('declined_by bookkeeping on release', () => {
  it('appends the releasing walker to a fresh list', () => {
    assert.deepEqual(appendDeclinedWalker(null, WALKER), [WALKER]);
    assert.deepEqual(appendDeclinedWalker(undefined, WALKER), [WALKER]);
    assert.deepEqual(appendDeclinedWalker([], WALKER), [WALKER]);
  });

  it('appends to an existing list, preserving order', () => {
    assert.deepEqual(appendDeclinedWalker([OTHER], WALKER), [OTHER, WALKER]);
  });

  it('never duplicates a walker who already declined', () => {
    assert.deepEqual(appendDeclinedWalker([WALKER], WALKER), [WALKER]);
    assert.deepEqual(appendDeclinedWalker([OTHER, WALKER], WALKER), [OTHER, WALKER]);
  });

  it('does not mutate the prior list', () => {
    const prior = [OTHER];
    const next = appendDeclinedWalker(prior, WALKER);
    assert.deepEqual(prior, [OTHER]);
    assert.deepEqual(next, [OTHER, WALKER]);
  });
});
