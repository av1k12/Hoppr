/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  filterVisibleMessages,
  isUserBlocked,
  otherPartyIdForOrder,
} from '../lib/chatBlocks.ts';

const ME = 'user-me';
const THEM = 'user-them';
const STRANGER = 'user-stranger';

describe('otherPartyIdForOrder', () => {
  it('returns the walker when I am the requester', () => {
    assert.equal(
      otherPartyIdForOrder({ requester_id: ME, walker_id: THEM }, ME),
      THEM,
    );
  });

  it('returns the requester when I am the walker', () => {
    assert.equal(
      otherPartyIdForOrder({ requester_id: THEM, walker_id: ME }, ME),
      THEM,
    );
  });

  it('returns null when no walker is matched yet', () => {
    assert.equal(
      otherPartyIdForOrder({ requester_id: ME, walker_id: null }, ME),
      null,
    );
  });

  it('returns null when I am not a party or there is no order', () => {
    assert.equal(
      otherPartyIdForOrder({ requester_id: THEM, walker_id: STRANGER }, ME),
      null,
    );
    assert.equal(otherPartyIdForOrder(null, ME), null);
    assert.equal(otherPartyIdForOrder({ requester_id: ME, walker_id: THEM }, null), null);
  });
});

describe('isUserBlocked', () => {
  it('is true only for ids in my blocked set', () => {
    assert.equal(isUserBlocked([THEM], THEM), true);
    assert.equal(isUserBlocked([THEM], STRANGER), false);
    assert.equal(isUserBlocked([], THEM), false);
    assert.equal(isUserBlocked([THEM], null), false);
  });
});

describe('filterVisibleMessages', () => {
  const messages = [
    { id: '1', sender_id: ME, body: 'hi' },
    { id: '2', sender_id: THEM, body: 'hello' },
    { id: '3', sender_id: STRANGER, body: 'hey' },
    { id: '4', sender_id: THEM, body: 'again' },
  ];

  it('hides only the blocked sender’s messages and keeps mine', () => {
    const visible = filterVisibleMessages(messages, [THEM], ME);
    assert.deepEqual(
      visible.map((m) => m.id),
      ['1', '3'],
    );
  });

  it('returns everything when nobody is blocked', () => {
    assert.deepEqual(
      filterVisibleMessages(messages, [], ME).map((m) => m.id),
      ['1', '2', '3', '4'],
    );
  });

  it('never hides my own messages', () => {
    const visible = filterVisibleMessages(messages, [ME, THEM], ME);
    assert.deepEqual(
      visible.map((m) => m.id),
      ['1', '3'],
    );
  });
});
