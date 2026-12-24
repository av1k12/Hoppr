/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyStripeSignature } from '../supabase/functions/_shared/stripe.ts';

const SECRET = 'whsec_test_secret';
const BODY = JSON.stringify({ type: 'payment_intent.succeeded', data: { object: { id: 'pi_123' } } });

function sign(timestamp: number, body: string, secret: string = SECRET): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

function header(timestamp: number, signature: string): string {
  return `t=${timestamp},v1=${signature}`;
}

describe('Stripe webhook signature verification', () => {
  it('accepts a correctly signed, fresh webhook', async () => {
    const ts = Math.floor(Date.now() / 1000);
    assert.equal(await verifyStripeSignature(BODY, header(ts, sign(ts, BODY)), SECRET), true);
  });

  it('accepts a signature from up to 5 minutes ago', async () => {
    const ts = Math.floor(Date.now() / 1000) - 299;
    assert.equal(await verifyStripeSignature(BODY, header(ts, sign(ts, BODY)), SECRET), true);
  });

  it('rejects a tampered body (signature no longer matches)', async () => {
    const ts = Math.floor(Date.now() / 1000);
    const tampered = JSON.stringify({ type: 'payment_intent.succeeded', data: { object: { id: 'pi_999' } } });
    assert.equal(await verifyStripeSignature(tampered, header(ts, sign(ts, BODY)), SECRET), false);
  });

  it('rejects a signature made with the wrong secret', async () => {
    const ts = Math.floor(Date.now() / 1000);
    assert.equal(
      await verifyStripeSignature(BODY, header(ts, sign(ts, BODY, 'whsec_wrong_secret')), SECRET),
      false
    );
  });

  it('rejects a stale timestamp (replay protection, 5-minute tolerance)', async () => {
    const ts = Math.floor(Date.now() / 1000) - 301;
    assert.equal(await verifyStripeSignature(BODY, header(ts, sign(ts, BODY)), SECRET), false);
    const old = Math.floor(Date.now() / 1000) - 3600;
    assert.equal(await verifyStripeSignature(BODY, header(old, sign(old, BODY)), SECRET), false);
  });

  it('rejects a timestamp from the future beyond the tolerance', async () => {
    const ts = Math.floor(Date.now() / 1000) + 301;
    assert.equal(await verifyStripeSignature(BODY, header(ts, sign(ts, BODY)), SECRET), false);
  });

  it('rejects a missing or empty signature header', async () => {
    assert.equal(await verifyStripeSignature(BODY, null, SECRET), false);
    assert.equal(await verifyStripeSignature(BODY, '', SECRET), false);
  });

  it('rejects a header with no v1 signature', async () => {
    const ts = Math.floor(Date.now() / 1000);
    assert.equal(await verifyStripeSignature(BODY, `t=${ts}`, SECRET), false);
    assert.equal(
      await verifyStripeSignature(BODY, `t=${ts},v0=${sign(ts, BODY)}`, SECRET),
      false
    );
  });

  it('rejects a malformed timestamp', async () => {
    assert.equal(await verifyStripeSignature(BODY, `t=not-a-number,v1=${'a'.repeat(64)}`, SECRET), false);
    assert.equal(await verifyStripeSignature(BODY, `v1=${'a'.repeat(64)}`, SECRET), false);
  });

  it('rejects a signature of the wrong length or with a wrong hex digit', async () => {
    const ts = Math.floor(Date.now() / 1000);
    const good = sign(ts, BODY);
    assert.equal(await verifyStripeSignature(BODY, header(ts, good.slice(0, 63)), SECRET), false);
    const flipped = (good[0] === 'a' ? 'b' : 'a') + good.slice(1);
    assert.equal(await verifyStripeSignature(BODY, header(ts, flipped), SECRET), false);
  });

  it('accepts when one of several v1 signatures is valid (Stripe key rotation)', async () => {
    const ts = Math.floor(Date.now() / 1000);
    const stale = '0'.repeat(64);
    const good = sign(ts, BODY);
    assert.equal(
      await verifyStripeSignature(BODY, `t=${ts},v1=${stale},v1=${good}`, SECRET),
      true
    );
  });

  it('rejects when all v1 signatures are invalid', async () => {
    const ts = Math.floor(Date.now() / 1000);
    const bad = `t=${ts},v1=${'0'.repeat(64)},v1=${'1'.repeat(64)}`;
    assert.equal(await verifyStripeSignature(BODY, bad, SECRET), false);
  });
});
