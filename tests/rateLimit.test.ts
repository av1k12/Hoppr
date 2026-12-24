/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkSendLimit,
  checkVerifyLimit,
  clearRateLimit,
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

describe('email-code send limits', () => {
  it('allows sends up to the hourly cap, then 429s with a retry delay', () => {
    let row: RateLimitRow | null = null;
    for (let i = 0; i < MAX_SENDS_PER_EMAIL_PER_HOUR; i++) {
      assert.equal(evaluateSendLimit(row, NOW + i * 1000).allowed, true, `send ${i + 1}`);
      row = nextRowAfterSend(row, NOW + i * 1000);
    }
    const limited = evaluateSendLimit(row, NOW + MAX_SENDS_PER_EMAIL_PER_HOUR * 1000);
    assert.equal(limited.allowed, false);
    assert.ok(limited.retryAfterSeconds > 0);
    assert.ok(limited.retryAfterSeconds <= SEND_WINDOW_MS / 1000);
  });

  it('resets the window after an hour', () => {
    let row: RateLimitRow | null = null;
    for (let i = 0; i < MAX_SENDS_PER_EMAIL_PER_HOUR; i++) {
      row = nextRowAfterSend(row, NOW + i * 1000);
    }
    assert.equal(evaluateSendLimit(row, NOW).allowed, false);
    assert.equal(evaluateSendLimit(row, NOW + SEND_WINDOW_MS).allowed, true);
    const fresh = nextRowAfterSend(row, NOW + SEND_WINDOW_MS);
    assert.equal(fresh.sendCount, 1);
  });

  it('records sends through the store and enforces the cap end to end', async () => {
    const { store } = inMemoryStore();
    for (let i = 0; i < MAX_SENDS_PER_EMAIL_PER_HOUR; i++) {
      assert.equal((await checkSendLimit(store, 'a@purdue.edu', 'campus', NOW)).allowed, true);
      await recordSuccessfulSend(store, 'a@purdue.edu', 'campus', NOW);
    }
    const limited = await checkSendLimit(store, 'a@purdue.edu', 'campus', NOW);
    assert.equal(limited.allowed, false);
    // Another email / purpose is unaffected.
    assert.equal((await checkSendLimit(store, 'b@purdue.edu', 'campus', NOW)).allowed, true);
    assert.equal(
      (await checkSendLimit(store, 'a@purdue.edu', 'password_reset', NOW)).allowed,
      true
    );
  });
});

describe('email-code verify attempt limits', () => {
  it('allows guesses up to the per-code cap, then blocks', () => {
    let row: RateLimitRow | null = nextRowAfterSend(null, NOW);
    for (let i = 0; i < MAX_VERIFY_ATTEMPTS_PER_CODE; i++) {
      assert.equal(evaluateVerifyLimit(row, NOW + i * 1000).allowed, true, `guess ${i + 1}`);
      row = nextRowAfterFailedVerify(row, NOW + i * 1000);
    }
    const blocked = evaluateVerifyLimit(row, NOW + MAX_VERIFY_ATTEMPTS_PER_CODE * 1000);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remainingAttempts, 0);
  });

  it('a fresh code resets the guess counter', () => {
    let row: RateLimitRow | null = nextRowAfterSend(null, NOW);
    for (let i = 0; i < MAX_VERIFY_ATTEMPTS_PER_CODE; i++) {
      row = nextRowAfterFailedVerify(row, NOW + i * 1000);
    }
    assert.equal(evaluateVerifyLimit(row, NOW).allowed, false);
    row = nextRowAfterSend(row, NOW + 60 * 1000);
    const after = evaluateVerifyLimit(row, NOW + 60 * 1000);
    assert.equal(after.allowed, true);
    assert.equal(after.remainingAttempts, MAX_VERIFY_ATTEMPTS_PER_CODE);
  });

  it('stale attempts from an expired code do not block a new code', () => {
    let row: RateLimitRow | null = nextRowAfterSend(null, NOW);
    for (let i = 0; i < MAX_VERIFY_ATTEMPTS_PER_CODE; i++) {
      row = nextRowAfterFailedVerify(row, NOW + i * 1000);
    }
    assert.equal(evaluateVerifyLimit(row, NOW + VERIFY_WINDOW_MS).allowed, true);
  });

  it('recordFailedVerifyAttempt reports exhaustion on the final guess', async () => {
    const { store } = inMemoryStore();
    await recordSuccessfulSend(store, 'a@purdue.edu', 'campus', NOW);
    for (let i = 0; i < MAX_VERIFY_ATTEMPTS_PER_CODE - 1; i++) {
      const result = await recordFailedVerifyAttempt(store, 'a@purdue.edu', 'campus', NOW);
      assert.equal(result.codeExhausted, false);
      assert.equal(result.attemptsUsed, i + 1);
    }
    const last = await recordFailedVerifyAttempt(store, 'a@purdue.edu', 'campus', NOW);
    assert.equal(last.codeExhausted, true);
    assert.equal((await checkVerifyLimit(store, 'a@purdue.edu', 'campus', NOW)).allowed, false);
  });

  it('clearRateLimit restores a clean slate after a successful verify', async () => {
    const { store } = inMemoryStore();
    await recordSuccessfulSend(store, 'a@purdue.edu', 'campus', NOW);
    await recordFailedVerifyAttempt(store, 'a@purdue.edu', 'campus', NOW);
    await clearRateLimit(store, 'a@purdue.edu', 'campus');
    const after = await checkVerifyLimit(store, 'a@purdue.edu', 'campus', NOW);
    assert.equal(after.allowed, true);
    assert.equal(after.remainingAttempts, MAX_VERIFY_ATTEMPTS_PER_CODE);
  });
});
