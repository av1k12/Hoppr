/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describePinLockout, formatLockedUntil, isValidPickupCode } from '../lib/pinReset.ts';
import type { PinAttemptRow } from '../lib/pinLogic.ts';

const NOW = Date.parse('2026-12-23T21:00:00Z');
const MIN = 60 * 1000;

describe('PIN reset helpers', () => {
  it('accepts only 4-digit codes', () => {
    assert.equal(isValidPickupCode('1234'), true);
    assert.equal(isValidPickupCode('123'), false);
    assert.equal(isValidPickupCode('12345'), false);
    assert.equal(isValidPickupCode('abcd'), false);
    assert.equal(isValidPickupCode(''), false);
  });

  it('formats the lockout lift time as HH:MM AM/PM', () => {
    // 21:00 local is 9:00 PM; formatting depends on the device timezone,
    // so only assert the shape, not the exact hour.
    assert.match(formatLockedUntil(NOW + 7 * MIN), /^\d{1,2}:\d{2} [AP]M$/);
  });

  it('reports unlocked when under 5 wrong guesses', () => {
    const row: PinAttemptRow = { failedAttempts: 4, windowStartedAtMs: NOW - MIN };
    const display = describePinLockout(row, NOW);
    assert.equal(display.locked, false);
    assert.equal(display.failedAttempts, 4);
    assert.equal(display.lockedUntilMs, null);
    assert.equal(display.lockedMessage, null);
  });

  it('reports locked with a lift time after 5 wrong guesses in the window', () => {
    const row: PinAttemptRow = { failedAttempts: 5, windowStartedAtMs: NOW - 3 * MIN };
    const display = describePinLockout(row, NOW);
    assert.equal(display.locked, true);
    assert.equal(display.failedAttempts, 5);
    assert.equal(display.lockedUntilMs, NOW - 3 * MIN + 10 * MIN);
    assert.match(display.lockedMessage ?? '', /^PIN locked until \d{1,2}:\d{2} [AP]M$/);
  });

  it('reports unlocked once the 10-minute window has passed', () => {
    const row: PinAttemptRow = { failedAttempts: 5, windowStartedAtMs: NOW - 11 * MIN };
    assert.equal(describePinLockout(row, NOW).locked, false);
    assert.equal(describePinLockout(null, NOW).locked, false);
  });
});
