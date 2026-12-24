/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldFlagWalkerStale,
  shouldNoShowMatched,
  shouldNudgeArrived,
} from '../lib/orderSweeper.ts';

const NOW = Date.parse('2026-12-23T21:00:00Z');
const MIN = 60 * 1000;

describe('sweeper: arrived nudge (5 min, once)', () => {
  it('fires after 5 minutes at arrived with no nudge sent', () => {
    assert.equal(
      shouldNudgeArrived({
        orderStatus: 'arrived',
        arrivedAtMs: NOW - 6 * MIN,
        arrivedNudgeSentAtMs: null,
        nowMs: NOW,
      }),
      true
    );
  });

  it('does not fire before 5 minutes, after a nudge, or off arrived', () => {
    const base = {
      orderStatus: 'arrived' as const,
      arrivedAtMs: NOW - 6 * MIN,
      arrivedNudgeSentAtMs: null,
      nowMs: NOW,
    };
    assert.equal(shouldNudgeArrived({ ...base, arrivedAtMs: NOW - 4 * MIN }), false);
    assert.equal(shouldNudgeArrived({ ...base, arrivedNudgeSentAtMs: NOW - MIN }), false);
    assert.equal(shouldNudgeArrived({ ...base, orderStatus: 'picked_up' }), false);
    assert.equal(shouldNudgeArrived({ ...base, arrivedAtMs: null }), false);
  });
});

describe('sweeper: matched no-show (10 min)', () => {
  it('fires after 10 minutes matched with no pickup', () => {
    assert.equal(
      shouldNoShowMatched({ orderStatus: 'matched', matchedAtMs: NOW - 11 * MIN, nowMs: NOW }),
      true
    );
  });

  it('does not fire before 10 minutes, without matched_at, or off matched', () => {
    assert.equal(
      shouldNoShowMatched({ orderStatus: 'matched', matchedAtMs: NOW - 9 * MIN, nowMs: NOW }),
      false
    );
    assert.equal(
      shouldNoShowMatched({ orderStatus: 'matched', matchedAtMs: null, nowMs: NOW }),
      false
    );
    assert.equal(
      shouldNoShowMatched({ orderStatus: 'pending_match', matchedAtMs: NOW - 60 * MIN, nowMs: NOW }),
      false
    );
  });
});

describe('sweeper: stalled walker (5 min without a location update)', () => {
  it('fires for picked_up / arrived with a stale location', () => {
    for (const status of ['picked_up', 'arrived'] as const) {
      assert.equal(
        shouldFlagWalkerStale({
          orderStatus: status,
          lastLocationAtMs: NOW - 6 * MIN,
          walkerOfflineAtMs: null,
          nowMs: NOW,
        }),
        true,
        status
      );
    }
  });

  it('does not fire on a fresh location, an already-flagged order, or no walk row', () => {
    const base = {
      orderStatus: 'picked_up' as const,
      lastLocationAtMs: NOW - 6 * MIN,
      walkerOfflineAtMs: null,
      nowMs: NOW,
    };
    assert.equal(shouldFlagWalkerStale({ ...base, lastLocationAtMs: NOW - MIN }), false);
    assert.equal(shouldFlagWalkerStale({ ...base, walkerOfflineAtMs: NOW - MIN }), false);
    // No live walk row: cannot judge, not stalled.
    assert.equal(shouldFlagWalkerStale({ ...base, lastLocationAtMs: null }), false);
    assert.equal(shouldFlagWalkerStale({ ...base, orderStatus: 'matched' }), false);
  });
});
