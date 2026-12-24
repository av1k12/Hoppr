/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkSendLimit,
  checkVerifyLimit,
  evaluateSendLimit,
  evaluateVerifyLimit,
  MAX_SENDS_PER_EMAIL_PER_HOUR,
  MAX_VERIFY_ATTEMPTS_PER_CODE,
  nextRowAfterFailedVerify,
  nextRowAfterSend,
  recordFailedVerifyAttempt,
  recordSuccessfulSend,
  SEND_WINDOW_MS,
  VERIFY_WINDOW_MS,
  type RateLimitRow,
  type RateLimitStore,
} from '../supabase/functions/_shared/rateLimit.ts';

const NOW = Date.parse('2026-12-23T12:00:00Z');

function inMemoryStore(): { store: RateLimitStore; rows: Map<string, RateLimitRow> } {
  const rows = new Map<string, RateLimitRow>();
  const key = (email: string, purpose: string) => `${purpose}:${email}`;
  return {
    rows,
    store: {
      async load(email, purpose) {
        return rows.get(key(email, purpose)) ?? null;
      },
      async save(email, purpose, row) {
        rows.set(key(email, purpose), { ...row });
      },
      async remove(email, purpose) {
        rows.delete(key(email, purpose));
      },
    },
  };
}

function sendCapRow(startMs: number = NOW): RateLimitRow {
  let row: RateLimitRow | null = null;
  for (let i = 0; i < MAX_SENDS_PER_EMAIL_PER_HOUR; i++) row = nextRowAfterSend(row, startMs + i * 1000);
  return row!;
}

describe('send limit — exact boundaries', () => {
  it('allows the 5th send and blocks the 6th within the hour', () => {
    let row: RateLimitRow | null = null;
    for (let i = 1; i <= MAX_SENDS_PER_EMAIL_PER_HOUR; i++) {
      assert.equal(evaluateSendLimit(row, NOW + i * 1000).allowed, true, `send ${i}`);
      row = nextRowAfterSend(row, NOW + i * 1000);
    }
    assert.equal(row!.sendCount, 5);
    assert.equal(evaluateSendLimit(row, NOW + 6000).allowed, false, 'send 6 blocked');
  });

  it('blocks 1ms before the window ends and allows exactly at the window end', () => {
    const row = sendCapRow(NOW);
    assert.equal(evaluateSendLimit(row, NOW + SEND_WINDOW_MS - 1).allowed, false);
    assert.equal(evaluateSendLimit(row, NOW + SEND_WINDOW_MS).allowed, true);
    assert.equal(evaluateSendLimit(row, NOW + SEND_WINDOW_MS + 1).allowed, true);
  });

  it('reports the exact retry delay at the cap', () => {
    const row = sendCapRow(NOW);
    // Window started at NOW; half an hour in, half an hour remains.
    assert.equal(evaluateSendLimit(row, NOW + 30 * 60 * 1000).retryAfterSeconds, 30 * 60);
    // One second before the window ends the delay is 1 second, never 0.
    assert.equal(evaluateSendLimit(row, NOW + SEND_WINDOW_MS - 1000).retryAfterSeconds, 1);
    // An allowed send reports no delay.
    assert.equal(evaluateSendLimit(null, NOW).retryAfterSeconds, 0);
  });

  it('keeps the original window start while the window is open', () => {
    const first = nextRowAfterSend(null, NOW);
    const second = nextRowAfterSend(first, NOW + 10 * 60 * 1000);
    assert.equal(second.sendWindowStart, first.sendWindowStart);
    assert.equal(second.sendCount, 2);
  });

  it('a send after rollover starts a fresh window with count 1', () => {
    const row = sendCapRow(NOW);
    const fresh = nextRowAfterSend(row, NOW + SEND_WINDOW_MS);
    assert.equal(fresh.sendCount, 1);
    assert.equal(fresh.sendWindowStart, new Date(NOW + SEND_WINDOW_MS).toISOString());
    assert.equal(evaluateSendLimit(fresh, NOW + SEND_WINDOW_MS).allowed, true);
  });

  it('treats a null row, a null window start, and a garbage timestamp as a fresh window', () => {
    assert.equal(evaluateSendLimit(null, NOW).allowed, true);
    const noWindow: RateLimitRow = {
      sendCount: 5,
      sendWindowStart: null,
      failedVerifyAttempts: 0,
      verifyWindowStart: null,
    };
    assert.equal(evaluateSendLimit(noWindow, NOW).allowed, true);
    const garbage: RateLimitRow = { ...noWindow, sendWindowStart: 'not-a-date' };
    assert.equal(evaluateSendLimit(garbage, NOW).allowed, true);
  });

  it('a new send resets the verify counter but preserves the send count', () => {
    let row: RateLimitRow | null = nextRowAfterSend(null, NOW);
    row = nextRowAfterFailedVerify(row, NOW + 1000);
    row = nextRowAfterFailedVerify(row, NOW + 2000);
    assert.equal(row!.failedVerifyAttempts, 2);
    const afterResend = nextRowAfterSend(row, NOW + 3000);
    assert.equal(afterResend.failedVerifyAttempts, 0);
    assert.equal(afterResend.sendCount, 2);
  });

  it('send and verify limits are independent end to end', async () => {
    const { store } = inMemoryStore();
    // Exhaust the verify guesses for a code...
    await recordSuccessfulSend(store, 'a@purdue.edu', 'campus', NOW);
    for (let i = 0; i < MAX_VERIFY_ATTEMPTS_PER_CODE; i++) {
      await recordFailedVerifyAttempt(store, 'a@purdue.edu', 'campus', NOW);
    }
    assert.equal((await checkVerifyLimit(store, 'a@purdue.edu', 'campus', NOW)).allowed, false);
    // ...and sending a fresh code is still allowed (send count is only 1).
    assert.equal((await checkSendLimit(store, 'a@purdue.edu', 'campus', NOW)).allowed, true);
    // Resending resets the verify counter.
    await recordSuccessfulSend(store, 'a@purdue.edu', 'campus', NOW);
    assert.equal((await checkVerifyLimit(store, 'a@purdue.edu', 'campus', NOW)).allowed, true);
  });
});

describe('verify limit — exact boundaries', () => {
  it('counts remaining attempts down from 5 to 0', () => {
    let row: RateLimitRow | null = nextRowAfterSend(null, NOW);
    for (let i = 0; i < MAX_VERIFY_ATTEMPTS_PER_CODE; i++) {
      const verdict = evaluateVerifyLimit(row, NOW + i * 1000);
      assert.equal(verdict.allowed, true, `guess ${i + 1}`);
      assert.equal(verdict.remainingAttempts, MAX_VERIFY_ATTEMPTS_PER_CODE - i, `guess ${i + 1}`);
      row = nextRowAfterFailedVerify(row, NOW + i * 1000);
    }
    const blocked = evaluateVerifyLimit(row, NOW + 5000);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remainingAttempts, 0);
  });

  it('the 5th (final) wrong guess burns the code: no further guess is allowed', async () => {
    const { store } = inMemoryStore();
    await recordSuccessfulSend(store, 'a@purdue.edu', 'campus', NOW);
    for (let i = 1; i < MAX_VERIFY_ATTEMPTS_PER_CODE; i++) {
      const result = await recordFailedVerifyAttempt(store, 'a@purdue.edu', 'campus', NOW);
      assert.equal(result.codeExhausted, false, `guess ${i}`);
      assert.equal(result.attemptsUsed, i);
    }
    const last = await recordFailedVerifyAttempt(store, 'a@purdue.edu', 'campus', NOW);
    assert.equal(last.codeExhausted, true);
    assert.equal(last.attemptsUsed, 5);
    assert.equal((await checkVerifyLimit(store, 'a@purdue.edu', 'campus', NOW)).allowed, false);
  });

  it('blocks 1ms before the code window ends and allows exactly at expiry', () => {
    let row: RateLimitRow | null = nextRowAfterSend(null, NOW);
    for (let i = 0; i < MAX_VERIFY_ATTEMPTS_PER_CODE; i++) {
      row = nextRowAfterFailedVerify(row, NOW + i * 1000);
    }
    assert.equal(evaluateVerifyLimit(row, NOW + VERIFY_WINDOW_MS - 1).allowed, false);
    assert.equal(evaluateVerifyLimit(row, NOW + VERIFY_WINDOW_MS).allowed, true);
    assert.equal(
      evaluateVerifyLimit(row, NOW + VERIFY_WINDOW_MS).remainingAttempts,
      MAX_VERIFY_ATTEMPTS_PER_CODE
    );
  });

  it('a failed guess after window expiry starts a fresh count of 1', () => {
    let row: RateLimitRow | null = nextRowAfterSend(null, NOW);
    row = nextRowAfterFailedVerify(row, NOW);
    const afterExpiry = nextRowAfterFailedVerify(row, NOW + VERIFY_WINDOW_MS);
    assert.equal(afterExpiry.failedVerifyAttempts, 1);
    assert.equal(afterExpiry.verifyWindowStart, new Date(NOW + VERIFY_WINDOW_MS).toISOString());
    // The send count is untouched by verify bookkeeping.
    assert.equal(afterExpiry.sendCount, 1);
  });

  it('verify limits are per code (per email+purpose), not global', async () => {
    const { store } = inMemoryStore();
    await recordSuccessfulSend(store, 'a@purdue.edu', 'campus', NOW);
    for (let i = 0; i < MAX_VERIFY_ATTEMPTS_PER_CODE; i++) {
      await recordFailedVerifyAttempt(store, 'a@purdue.edu', 'campus', NOW);
    }
    assert.equal((await checkVerifyLimit(store, 'a@purdue.edu', 'campus', NOW)).allowed, false);
    assert.equal((await checkVerifyLimit(store, 'b@purdue.edu', 'campus', NOW)).allowed, true);
    assert.equal(
      (await checkVerifyLimit(store, 'a@purdue.edu', 'password_reset', NOW)).allowed,
      true
    );
  });

  it('treats a null row and a garbage verify timestamp as a fresh code', () => {
    assert.deepEqual(evaluateVerifyLimit(null, NOW), {
      allowed: true,
      remainingAttempts: MAX_VERIFY_ATTEMPTS_PER_CODE,
    });
    const garbage: RateLimitRow = {
      sendCount: 0,
      sendWindowStart: null,
      failedVerifyAttempts: 5,
      verifyWindowStart: 'not-a-date',
    };
    assert.equal(evaluateVerifyLimit(garbage, NOW).allowed, true);
  });
});
