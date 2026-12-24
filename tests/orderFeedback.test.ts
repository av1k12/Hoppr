/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canEditDropoff,
  canSetFeedback,
  feedbackFieldsChanged,
  isValidTipCents,
  MAX_TIP_CENTS,
  validateDropoffEdit,
} from '../lib/orderFeedback.ts';

describe('tip validation', () => {
  it('accepts 0 through 5000 cents', () => {
    assert.equal(isValidTipCents(0), true);
    assert.equal(isValidTipCents(200), true);
    assert.equal(isValidTipCents(MAX_TIP_CENTS), true);
  });

  it('rejects negative tips, fractions, and anything over $50', () => {
    assert.equal(isValidTipCents(-500), false);
    assert.equal(isValidTipCents(5001), false);
    assert.equal(isValidTipCents(12.5), false);
    assert.equal(isValidTipCents('500'), false);
    assert.equal(isValidTipCents(null), false);
  });
});

describe('feedback window (delivered-only)', () => {
  it('allows feedback on a delivered order', () => {
    assert.deepEqual(
      canSetFeedback({ orderStatus: 'delivered', feedbackChanged: true }),
      { ok: true }
    );
  });

  it('rejects feedback on cancelled, refunded-adjacent, and in-transit orders', () => {
    for (const status of ['cancelled', 'picked_up', 'arrived', 'matched', 'pending_match'] as const) {
      const result = canSetFeedback({ orderStatus: status, feedbackChanged: true });
      assert.equal(result.ok, false, status);
    }
  });

  it('lets non-feedback updates pass through on any status', () => {
    assert.deepEqual(
      canSetFeedback({ orderStatus: 'picked_up', feedbackChanged: false }),
      { ok: true }
    );
  });

  it('detects which payloads actually set feedback', () => {
    const base = {
      oldTipCents: 0, newTipCents: 0,
      oldRating: null, newRating: null,
      oldReview: null, newReview: null,
    };
    assert.equal(feedbackFieldsChanged(base), false);
    assert.equal(feedbackFieldsChanged({ ...base, newTipCents: 500 }), true);
    assert.equal(feedbackFieldsChanged({ ...base, newRating: 5 }), true);
    assert.equal(feedbackFieldsChanged({ ...base, newReview: 'Great!' }), true);
    // Clearing a tip back to 0 is not "setting" feedback.
    assert.equal(
      feedbackFieldsChanged({ ...base, oldTipCents: 500, newTipCents: 0 }),
      false
    );
  });
});

describe('dropoff edit window (pre-pickup only)', () => {
  it('allows edits while pending_match or matched', () => {
    assert.deepEqual(canEditDropoff('pending_match'), { ok: true });
    assert.deepEqual(canEditDropoff('matched'), { ok: true });
  });

  it('rejects edits once picked up, arrived, delivered, or cancelled', () => {
    for (const status of ['picked_up', 'arrived', 'delivered', 'cancelled'] as const) {
      assert.equal(canEditDropoff(status).ok, false, status);
    }
  });

  it('validates the new dropoff', () => {
    assert.deepEqual(validateDropoffEdit({ name: 'Wiley Hall', lat: 40.42, lng: -86.92 }), { ok: true });
    assert.equal(validateDropoffEdit({ name: '  ', lat: null, lng: null }).ok, false);
    assert.equal(validateDropoffEdit({ name: 'X', lat: 91, lng: 0 }).ok, false);
    assert.equal(validateDropoffEdit({ name: 'X', lat: 0, lng: -181 }).ok, false);
    assert.equal(validateDropoffEdit({ name: 'X', lat: null, lng: null }).ok, true);
  });
});
