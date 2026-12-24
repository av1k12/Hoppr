/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateIdempotencyKey,
  isIdempotencyConflictError,
  isIdempotencyKey,
} from '../lib/orderIdempotency.ts';

describe('order-creation idempotency keys', () => {
  it('generates a fresh UUID-shaped key every time', () => {
    const a = generateIdempotencyKey();
    const b = generateIdempotencyKey();
    assert.equal(isIdempotencyKey(a), true);
    assert.equal(isIdempotencyKey(b), true);
    assert.notEqual(a, b);
  });

  it('rejects non-keys', () => {
    assert.equal(isIdempotencyKey(''), false);
    assert.equal(isIdempotencyKey('not-a-uuid'), false);
    assert.equal(isIdempotencyKey(null), false);
    assert.equal(isIdempotencyKey(42), false);
  });

  it('recognises the unique-index conflict (23505) as a duplicate create', () => {
    assert.equal(isIdempotencyConflictError({ code: '23505' }), true);
    assert.equal(isIdempotencyConflictError({ code: '42501' }), false);
    assert.equal(isIdempotencyConflictError(null), false);
  });
});
