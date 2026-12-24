/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  constantTimeEqual,
  evaluatePinLockout,
  isPinDeliverable,
  isUnattendedDeliverable,
  isValidPinFormat,
  MAX_PIN_ATTEMPTS,
  nextPinAttemptsAfterWrongGuess,
  normalizePinInput,
  PIN_ATTEMPT_WINDOW_MS,
  pinsMatch,
  type PinAttemptRow,
} from '../lib/pinLogic.ts';
import type { OrderStatus } from '../types/database.ts';

const NOW = Date.parse('2026-12-23T12:00:00Z');

describe('constant-time PIN comparison', () => {
  it('matches identical 4-digit codes', () => {
    assert.equal(constantTimeEqual('1234', '1234'), true);
    assert.equal(constantTimeEqual('0000', '0000'), true);
    assert.equal(constantTimeEqual('9876', '9876'), true);
  });

  it('rejects a code that differs in any single position', () => {
    for (const wrong of ['0234', '1034', '1204', '1230', '1235', '2234']) {
      assert.equal(constantTimeEqual('1234', wrong), false, wrong);
    }
  });

  it('rejects codes of different lengths without comparing content', () => {
    assert.equal(constantTimeEqual('1234', '123'), false);
    assert.equal(constantTimeEqual('1234', '12345'), false);
    assert.equal(constantTimeEqual('1234', ''), false);
    assert.equal(constantTimeEqual('', ''), true);
  });

  it('does not short-circuit: a mismatch in the last digit still costs a full scan', () => {
    // Behavioural proxy for constant-time: the result must not depend on
    // where the mismatch is, and a last-digit mismatch must still fail.
    assert.equal(constantTimeEqual('1234', '1235'), false);
    assert.equal(constantTimeEqual('1234', '5234'), false);
  });
});

describe('PIN format validation', () => {
  it('accepts every 4-digit code, including leading zeros', () => {
    for (const pin of ['0000', '0123', '1234', '9999', '0070']) {
      assert.equal(isValidPinFormat(pin), true, pin);
    }
  });

  it('rejects short, long, and empty codes', () => {
    for (const pin of ['', '1', '12', '123', '12345', '123456']) {
      assert.equal(isValidPinFormat(pin), false, JSON.stringify(pin));
    }
  });

  it('rejects letters, symbols, spaces, and decimals', () => {
    for (const pin of ['abcd', '12a4', '12 4', '1234 ', ' 1234', '12.4', '12-4', '１２３４']) {
      assert.equal(isValidPinFormat(pin), false, JSON.stringify(pin));
    }
  });

  it('trims surrounding whitespace before validation (normalizePinInput)', () => {
    assert.equal(normalizePinInput(' 1234 '), '1234');
    assert.equal(isValidPinFormat(normalizePinInput(' 1234 ')), true);
    assert.equal(normalizePinInput('1234\n'), '1234');
    assert.equal(normalizePinInput(''), '');
    assert.equal(normalizePinInput(null), '');
    assert.equal(normalizePinInput(undefined), '');
    assert.equal(normalizePinInput(1234), '');
    assert.equal(normalizePinInput(['1234']), '');
  });
});

describe('PIN matching against the stored code', () => {
  it('passes when the entered PIN equals the stored code', () => {
    assert.equal(pinsMatch('1234', '1234'), true);
    assert.equal(pinsMatch('0000', '0000'), true);
  });

  it('fails for any wrong PIN, including off-by-one and transposed digits', () => {
    for (const wrong of ['1235', '1233', '2134', '1243', '4321', '0000']) {
      assert.equal(pinsMatch(wrong, '1234'), false, wrong);
    }
  });

  it('fails when the stored code is missing, empty, or not 4 digits', () => {
    assert.equal(pinsMatch('1234', null), false);
    assert.equal(pinsMatch('1234', undefined), false);
    assert.equal(pinsMatch('1234', ''), false);
    assert.equal(pinsMatch('1234', '123'), false);
    // pinsMatch is a raw compare and is only reached after the format gate
    // (isValidPinFormat) rejects non-4-digit input — so a 3-digit entered
    // PIN against a 3-digit stored code compares equal here, but the
    // function never lets it get that far.
    assert.equal(pinsMatch('123', '123'), true);
    assert.equal(isValidPinFormat('123'), false);
  });

  it('treats leading zeros as significant: 0123 is not 123', () => {
    assert.equal(pinsMatch('0123', '123'), false);
    assert.equal(pinsMatch('123', '0123'), false);
    assert.equal(pinsMatch('0123', '0123'), true);
  });
});

describe('PIN deliverable statuses', () => {
  it('allows a PIN handoff only from arrived', () => {
    const all: OrderStatus[] = [
      'awaiting_payment',
      'pending_match',
      'matched',
      'picked_up',
      'arrived',
      'delivered',
      'cancelled',
    ];
    assert.deepEqual(all.filter(isPinDeliverable), ['arrived']);
    // In particular: a picked_up order must arrive first — no PIN skip.
    assert.equal(isPinDeliverable('picked_up'), false);
    assert.equal(isPinDeliverable('matched'), false);
    assert.equal(isPinDeliverable('delivered'), false);
  });

  it('allows an unattended drop only from arrived', () => {
    const all: OrderStatus[] = [
      'awaiting_payment',
      'pending_match',
      'matched',
      'picked_up',
      'arrived',
      'delivered',
      'cancelled',
    ];
    assert.deepEqual(all.filter(isUnattendedDeliverable), ['arrived']);
    assert.equal(isUnattendedDeliverable('matched'), false);
    assert.equal(isUnattendedDeliverable('picked_up'), false);
    assert.equal(isUnattendedDeliverable('pending_match'), false);
    assert.equal(isUnattendedDeliverable('delivered'), false);
  });
});

describe('PIN brute-force lockout', () => {
  function rowAfterGuesses(n: number, startMs: number = NOW): PinAttemptRow {
    let row: PinAttemptRow | null = null;
    for (let i = 0; i < n; i++) row = nextPinAttemptsAfterWrongGuess(row, startMs + i * 1000);
    return row!;
  }

  it('allows guesses 1-5, then locks out on the 5th recorded failure', () => {
    for (let n = 0; n < MAX_PIN_ATTEMPTS; n++) {
      const row = rowAfterGuesses(n);
      assert.equal(evaluatePinLockout(row, NOW + n * 1000).locked, false, `after ${n} guesses`);
    }
    const locked = rowAfterGuesses(MAX_PIN_ATTEMPTS);
    const verdict = evaluatePinLockout(locked, NOW + MAX_PIN_ATTEMPTS * 1000);
    assert.equal(verdict.locked, true);
    assert.equal(verdict.failedAttempts, 5);
    assert.ok(verdict.retryAfterSeconds > 0);
    assert.ok(verdict.retryAfterSeconds <= PIN_ATTEMPT_WINDOW_MS / 1000);
  });

  it('reports the exact retry delay: window end minus now', () => {
    const row = rowAfterGuesses(MAX_PIN_ATTEMPTS, NOW);
    // Window started at NOW; 4 minutes in, 6 minutes remain.
    const verdict = evaluatePinLockout(row, NOW + 4 * 60 * 1000);
    assert.equal(verdict.retryAfterSeconds, 6 * 60);
    // One second before the window ends, the delay is 1 second (never 0).
    assert.equal(evaluatePinLockout(row, NOW + PIN_ATTEMPT_WINDOW_MS - 1000).retryAfterSeconds, 1);
  });

  it('keeps counting past 5 while the window is open (no silent reset)', () => {
    const row = rowAfterGuesses(7);
    assert.equal(evaluatePinLockout(row, NOW + 7000).failedAttempts, 7);
    assert.equal(evaluatePinLockout(row, NOW + 7000).locked, true);
  });

  it('resets exactly when the 10-minute window expires, not before', () => {
    const row = rowAfterGuesses(MAX_PIN_ATTEMPTS, NOW);
    assert.equal(evaluatePinLockout(row, NOW + PIN_ATTEMPT_WINDOW_MS - 1).locked, true);
    assert.equal(evaluatePinLockout(row, NOW + PIN_ATTEMPT_WINDOW_MS).locked, false);
    assert.equal(evaluatePinLockout(row, NOW + PIN_ATTEMPT_WINDOW_MS).failedAttempts, 0);
  });

  it('starts a fresh window after expiry: the next wrong guess counts as 1', () => {
    const row = rowAfterGuesses(MAX_PIN_ATTEMPTS, NOW);
    const next = nextPinAttemptsAfterWrongGuess(row, NOW + PIN_ATTEMPT_WINDOW_MS);
    assert.equal(next.failedAttempts, 1);
    assert.equal(next.windowStartedAtMs, NOW + PIN_ATTEMPT_WINDOW_MS);
    assert.equal(evaluatePinLockout(next, NOW + PIN_ATTEMPT_WINDOW_MS).locked, false);
  });

  it('keeps the original window start while the window is open', () => {
    const first = nextPinAttemptsAfterWrongGuess(null, NOW);
    const second = nextPinAttemptsAfterWrongGuess(first, NOW + 60 * 1000);
    assert.equal(second.windowStartedAtMs, NOW);
    assert.equal(second.failedAttempts, 2);
  });

  it('treats a null row and a row with no window as unlocked', () => {
    assert.equal(evaluatePinLockout(null, NOW).locked, false);
    assert.equal(
      evaluatePinLockout({ failedAttempts: 5, windowStartedAtMs: null }, NOW).locked,
      false
    );
    assert.equal(
      evaluatePinLockout({ failedAttempts: 0, windowStartedAtMs: NOW }, NOW).locked,
      false
    );
  });

  it('a first wrong guess creates a window starting at now', () => {
    const row = nextPinAttemptsAfterWrongGuess(null, NOW);
    assert.deepEqual(row, { failedAttempts: 1, windowStartedAtMs: NOW });
  });
});
