/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canReceivePush,
  MAX_PUSH_BODY_CHARS,
  MAX_PUSH_DATA_BYTES,
  MAX_PUSH_TITLE_CHARS,
  resolvePushRecipient,
  validatePushPayload,
} from '../lib/pushNotification.ts';

const REQUESTER = 'requester-1';
const WALKER = 'walker-1';
const STRANGER = 'stranger-1';

describe('push recipient resolution (caller must be a party; recipient is the other party)', () => {
  it('sends to the walker when the requester calls', () => {
    assert.equal(
      resolvePushRecipient({ requester_id: REQUESTER, walker_id: WALKER }, REQUESTER),
      WALKER
    );
  });

  it('sends to the requester when the walker calls', () => {
    assert.equal(
      resolvePushRecipient({ requester_id: REQUESTER, walker_id: WALKER }, WALKER),
      REQUESTER
    );
  });

  it('reaches nobody for a stranger to the order', () => {
    assert.equal(
      resolvePushRecipient({ requester_id: REQUESTER, walker_id: WALKER }, STRANGER),
      null
    );
  });

  it('reaches nobody when the order has no walker yet and the requester calls', () => {
    assert.equal(
      resolvePushRecipient({ requester_id: REQUESTER, walker_id: null }, REQUESTER),
      null
    );
    assert.equal(
      resolvePushRecipient({ requester_id: REQUESTER, walker_id: undefined }, REQUESTER),
      null
    );
  });

  it('a caller cannot push to themselves or to an arbitrary user', () => {
    // The recipient is always the OTHER party — never the caller, never a
    // third id smuggled in through the order row.
    const order = { requester_id: REQUESTER, walker_id: WALKER };
    assert.notEqual(resolvePushRecipient(order, REQUESTER), REQUESTER);
    assert.notEqual(resolvePushRecipient(order, WALKER), WALKER);
    assert.notEqual(resolvePushRecipient(order, REQUESTER), STRANGER);
    assert.notEqual(resolvePushRecipient(order, WALKER), STRANGER);
  });
});

describe('push recipient eligibility', () => {
  it('can receive with a token and notifications on', () => {
    assert.equal(
      canReceivePush({ push_token: 'ExponentPushToken[abc]', notifications_enabled: true }),
      true
    );
    // notifications_enabled unset (not explicitly false) still allows delivery.
    assert.equal(canReceivePush({ push_token: 'ExponentPushToken[abc]' }), true);
    assert.equal(
      canReceivePush({ push_token: 'ExponentPushToken[abc]', notifications_enabled: null }),
      true
    );
  });

  it('cannot receive when notifications are disabled, even with a token', () => {
    assert.equal(
      canReceivePush({ push_token: 'ExponentPushToken[abc]', notifications_enabled: false }),
      false
    );
  });

  it('cannot receive with a missing, empty, or whitespace-only token', () => {
    for (const push_token of [null, undefined, '', '   ']) {
      assert.equal(canReceivePush({ push_token, notifications_enabled: true }), false);
    }
  });
});

describe('push payload caps', () => {
  it('accepts a normal title and body', () => {
    assert.deepEqual(validatePushPayload({ title: 'Order update', body: 'Your walker arrived.' }), {
      ok: true,
    });
  });

  it('rejects a missing or empty title or body', () => {
    const bad = [
      { title: '', body: 'x' },
      { title: 'x', body: '' },
      { title: '   ', body: 'x' },
      { title: 'x', body: '   ' },
      { body: 'x' },
      { title: 'x' },
      {},
      { title: 42, body: 'x' },
    ];
    for (const payload of bad) {
      assert.equal(validatePushPayload(payload).ok, false, JSON.stringify(payload));
    }
  });

  it('accepts a title of exactly 120 chars and rejects 121', () => {
    assert.equal(MAX_PUSH_TITLE_CHARS, 120);
    assert.equal(validatePushPayload({ title: 'x'.repeat(120), body: 'b' }).ok, true);
    assert.equal(validatePushPayload({ title: 'x'.repeat(121), body: 'b' }).ok, false);
  });

  it('accepts a body of exactly 1000 chars and rejects 1001', () => {
    assert.equal(MAX_PUSH_BODY_CHARS, 1000);
    assert.equal(validatePushPayload({ title: 't', body: 'x'.repeat(1000) }).ok, true);
    assert.equal(validatePushPayload({ title: 't', body: 'x'.repeat(1001) }).ok, false);
  });

  it('trims title and body before measuring (padded 121-char title passes when trimmed to 120)', () => {
    assert.equal(validatePushPayload({ title: ` ${'x'.repeat(120)} `, body: 'b' }).ok, true);
  });

  it('accepts data up to 1024 chars of JSON and rejects more', () => {
    assert.equal(MAX_PUSH_DATA_BYTES, 1024);
    assert.equal(validatePushPayload({ title: 't', body: 'b', data: { a: 'x'.repeat(1010) } }).ok, true);
    assert.equal(validatePushPayload({ title: 't', body: 'b', data: { a: 'x'.repeat(1020) } }).ok, false);
    // No data at all is fine.
    assert.equal(validatePushPayload({ title: 't', body: 'b' }).ok, true);
    assert.equal(validatePushPayload({ title: 't', body: 'b', data: undefined }).ok, true);
    // An explicit empty object is fine.
    assert.equal(validatePushPayload({ title: 't', body: 'b', data: {} }).ok, true);
  });
});
