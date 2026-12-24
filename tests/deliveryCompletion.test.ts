/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { decideDeliveryCompletion, type DeliveryCompletionInput } from '../lib/deliveryCompletion.ts';
import { nextPinAttemptsAfterWrongGuess, type PinAttemptRow } from '../lib/pinLogic.ts';
import type { OrderStatus } from '../types/database.ts';

const NOW = Date.parse('2026-12-23T12:00:00Z');

function base(overrides: Partial<DeliveryCompletionInput> = {}): DeliveryCompletionInput {
  return {
    orderStatus: 'arrived',
    callerIsWalker: true,
    unattended: false,
    dropoffPhotoUrl: null,
    enteredPin: '1234',
    storedPin: '1234',
    pinAttempts: null,
    nowMs: NOW,
    ...overrides,
  };
}

function lockedRow(guesses = 5): PinAttemptRow {
  let row: PinAttemptRow | null = null;
  for (let i = 0; i < guesses; i++) row = nextPinAttemptsAfterWrongGuess(row, NOW + i * 1000);
  return row!;
}

describe('complete-delivery decision: PIN handoff', () => {
  it('completes only from arrived with the correct PIN', () => {
    assert.deepEqual(decideDeliveryCompletion(base({ orderStatus: 'arrived' })), {
      ok: true,
      mode: 'pin',
    });
  });

  it('rejects a non-walker caller before anything else (403)', () => {
    assert.deepEqual(decideDeliveryCompletion(base({ callerIsWalker: false })), {
      ok: false,
      status: 403,
      error: 'Only the matched walker can complete this delivery.',
    });
    // Even a stranger with the right PIN and a deliverable status is refused.
    const stranger = decideDeliveryCompletion(base({ callerIsWalker: false, orderStatus: 'arrived' }));
    assert.equal(stranger.ok, false);
    if (!stranger.ok) assert.equal(stranger.status, 403);
  });

  it('rejects a wrong PIN with 403', () => {
    const result = decideDeliveryCompletion(base({ enteredPin: '9999' }));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 403);
  });

  it('rejects a missing, empty, or malformed PIN with 400 — before the status check', () => {
    for (const enteredPin of [undefined, null, '', '   ', '123', '12345', 'abcd', '12a4', 1234]) {
      const result = decideDeliveryCompletion(base({ enteredPin }));
      assert.equal(result.ok, false, JSON.stringify(enteredPin));
      if (!result.ok) assert.equal(result.status, 400, JSON.stringify(enteredPin));
    }
    // Malformed PIN on a non-deliverable status still reports the PIN error first,
    // matching the function's check order (format, then status).
    const result = decideDeliveryCompletion(base({ orderStatus: 'matched', enteredPin: '12' }));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 400);
  });

  it('rejects a well-formed PIN from a non-deliverable status with 409', () => {
    for (const orderStatus of [
      'awaiting_payment',
      'pending_match',
      'matched',
      'picked_up',
      'delivered',
      'cancelled',
    ] as OrderStatus[]) {
      const result = decideDeliveryCompletion(base({ orderStatus }));
      assert.equal(result.ok, false, orderStatus);
      if (!result.ok) assert.equal(result.status, 409, orderStatus);
    }
  });

  it('fails when the order has no stored PIN', () => {
    for (const storedPin of [null, undefined, '']) {
      const result = decideDeliveryCompletion(base({ storedPin }));
      assert.equal(result.ok, false, JSON.stringify(storedPin));
      if (!result.ok) assert.equal(result.status, 403, JSON.stringify(storedPin));
    }
  });

  it('accepts a PIN with surrounding whitespace (trimmed before compare)', () => {
    assert.deepEqual(decideDeliveryCompletion(base({ enteredPin: ' 1234 ' })), {
      ok: true,
      mode: 'pin',
    });
  });

  it('locks out with 429 after 5 wrong guesses, with a retry delay', () => {
    const result = decideDeliveryCompletion(base({ pinAttempts: lockedRow(5) }));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 429);
      assert.ok((result.retryAfterSeconds ?? 0) > 0);
    }
  });

  it('still allows the correct PIN after 4 wrong guesses', () => {
    assert.deepEqual(decideDeliveryCompletion(base({ pinAttempts: lockedRow(4) })), {
      ok: true,
      mode: 'pin',
    });
  });

  it('locks out even with the correct PIN while the window is open', () => {
    // The lockout check runs before the comparison: a locked order cannot
    // be completed even by someone who now knows the code.
    const result = decideDeliveryCompletion(
      base({ pinAttempts: lockedRow(5), enteredPin: '1234' })
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 429);
  });

  it('allows the correct PIN again once the lockout window has expired', () => {
    const expired = lockedRow(5);
    assert.deepEqual(
      decideDeliveryCompletion(base({ pinAttempts: expired, nowMs: NOW + 10 * 60 * 1000 })),
      { ok: true, mode: 'pin' }
    );
  });
});

describe('complete-delivery decision: unattended door drop', () => {
  it('completes only from arrived with a photo', () => {
    assert.deepEqual(
      decideDeliveryCompletion(
        base({ orderStatus: 'arrived', unattended: true, dropoffPhotoUrl: 'https://example.com/drop.jpg' })
      ),
      { ok: true, mode: 'unattended' }
    );
  });

  it('rejects an unattended drop without a photo (400)', () => {
    for (const dropoffPhotoUrl of [null, undefined, '', '   ']) {
      const result = decideDeliveryCompletion(
        base({ orderStatus: 'arrived', unattended: true, dropoffPhotoUrl })
      );
      assert.equal(result.ok, false, JSON.stringify(dropoffPhotoUrl));
      if (!result.ok) assert.equal(result.status, 400, JSON.stringify(dropoffPhotoUrl));
    }
  });

  it('rejects an unattended drop from pending_match, awaiting_payment, matched, picked_up, delivered, cancelled (409)', () => {
    for (const orderStatus of [
      'awaiting_payment',
      'pending_match',
      'matched',
      'picked_up',
      'delivered',
      'cancelled',
    ] as OrderStatus[]) {
      const result = decideDeliveryCompletion(
        base({ orderStatus, unattended: true, dropoffPhotoUrl: 'https://example.com/drop.jpg' })
      );
      assert.equal(result.ok, false, orderStatus);
      if (!result.ok) assert.equal(result.status, 409, orderStatus);
    }
  });

  it('rejects an unattended drop by a non-walker (403)', () => {
    const result = decideDeliveryCompletion(
      base({
        callerIsWalker: false,
        unattended: true,
        dropoffPhotoUrl: 'https://example.com/drop.jpg',
      })
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 403);
  });

  it('does not need a PIN for an unattended drop — even a wrong PIN is ignored', () => {
    assert.deepEqual(
      decideDeliveryCompletion(
        base({
          orderStatus: 'arrived',
          unattended: true,
          dropoffPhotoUrl: 'https://example.com/drop.jpg',
          enteredPin: '0000',
          storedPin: '1234',
        })
      ),
      { ok: true, mode: 'unattended' }
    );
  });

  it('does not apply the PIN lockout to an unattended drop', () => {
    assert.deepEqual(
      decideDeliveryCompletion(
        base({
          unattended: true,
          dropoffPhotoUrl: 'https://example.com/drop.jpg',
          pinAttempts: lockedRow(5),
        })
      ),
      { ok: true, mode: 'unattended' }
    );
  });

  it('ignores the photo in PIN mode: a photo does not substitute for the PIN', () => {
    const result = decideDeliveryCompletion(
      base({ enteredPin: '9999', dropoffPhotoUrl: 'https://example.com/drop.jpg' })
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 403);
  });
});
