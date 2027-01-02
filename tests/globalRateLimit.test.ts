/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkCodeSendLimits,
  checkCodeSendUserLimit,
  checkGlobalRateLimit,
  checkGlobalUserLimit,
  checkVerifyIpLimit,
  clientIpFromHeaders,
  codeSendIpLimitKey,
  codeSendUserLimitKey,
  CODE_IP_WINDOW_MS,
  CODE_SEND_USER_WINDOW_MS,
  DELIVER_POLL_REQUESTS_PER_10_MIN,
  globalUserLimitKey,
  GLOBAL_USER_WINDOW_MS,
  MAX_CODE_SENDS_PER_IP_PER_HOUR,
  MAX_CODE_SENDS_PER_USER_PER_HOUR,
  MAX_GLOBAL_REQUESTS_PER_USER_PER_10_MIN,
  MAX_VERIFY_ATTEMPTS_PER_IP_PER_HOUR,
  verifyIpLimitKey,
  type GlobalRateLimitRpcClient,
} from '../supabase/functions/_shared/rateLimit.ts';

type RpcCall = { fn: string; args: Record<string, unknown> };

function fakeRpcClient(
  handler: (call: RpcCall) => number | Error
): { client: GlobalRateLimitRpcClient; calls: RpcCall[] } {
  const calls: RpcCall[] = [];
  return {
    calls,
    client: {
      async rpc(fn: string, args: Record<string, unknown>) {
        const call = { fn, args };
        calls.push(call);
        const result = handler(call);
        if (result instanceof Error) return { data: null, error: result };
        return { data: result, error: null };
      },
    },
  };
}

function headersFake(values: Record<string, string>) {
  const lower: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) lower[key.toLowerCase()] = value;
  return {
    get(name: string): string | null {
      return lower[name.toLowerCase()] ?? null;
    },
  };
}

describe('global rate limit keys', () => {
  it('builds distinct bucket keys per scope', () => {
    assert.equal(globalUserLimitKey('u1'), 'user:u1');
    assert.equal(codeSendUserLimitKey('u1'), 'user-send:u1');
    assert.equal(codeSendIpLimitKey('1.2.3.4'), 'ip-send:1.2.3.4');
    assert.equal(verifyIpLimitKey('1.2.3.4'), 'ip-verify:1.2.3.4');
    assert.notEqual(globalUserLimitKey('u1'), codeSendUserLimitKey('u1'));
    assert.notEqual(codeSendIpLimitKey('1.2.3.4'), verifyIpLimitKey('1.2.3.4'));
  });
});

describe('clientIpFromHeaders', () => {
  it('takes the first x-forwarded-for entry', () => {
    const ip = clientIpFromHeaders(
      headersFake({ 'x-forwarded-for': '203.0.113.7, 198.51.100.2' })
    );
    assert.equal(ip, '203.0.113.7');
  });

  it('falls back to cf-connecting-ip', () => {
    const ip = clientIpFromHeaders(headersFake({ 'cf-connecting-ip': ' 198.51.100.9 ' }));
    assert.equal(ip, '198.51.100.9');
  });

  it('returns null when no IP header is present', () => {
    assert.equal(clientIpFromHeaders(headersFake({})), null);
  });
});

describe('checkGlobalRateLimit', () => {
  it('calls the atomic SQL guard and allows when it returns 0', async () => {
    const { client, calls } = fakeRpcClient(() => 0);
    const result = await checkGlobalRateLimit(client, 'user:u1', 600, 600);
    assert.deepEqual(result, { allowed: true, retryAfterSeconds: 0 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.fn, 'check_global_rate_limit');
    assert.deepEqual(calls[0]?.args, {
      p_key: 'user:u1',
      p_limit: 600,
      p_window_seconds: 600,
    });
  });

  it('denies with the guard retry-after when the ceiling is hit', async () => {
    const { client } = fakeRpcClient(() => 137);
    const result = await checkGlobalRateLimit(client, 'user:u1', 600, 600);
    assert.deepEqual(result, { allowed: false, retryAfterSeconds: 137 });
  });

  it('fails open when the guard errors (migration not applied yet)', async () => {
    const { client } = fakeRpcClient(() => new Error('function does not exist'));
    const result = await checkGlobalRateLimit(client, 'user:u1', 600, 600);
    assert.deepEqual(result, { allowed: true, retryAfterSeconds: 0 });
  });

  it('fails open when the guard returns a non-number', async () => {
    const client: GlobalRateLimitRpcClient = {
      async rpc() {
        return { data: 'weird', error: null };
      },
    };
    const result = await checkGlobalRateLimit(client, 'user:u1', 600, 600);
    assert.deepEqual(result, { allowed: true, retryAfterSeconds: 0 });
  });
});

describe('checkGlobalUserLimit', () => {
  it('uses the shared per-user bucket: 600 requests per 10 minutes', async () => {
    const { client, calls } = fakeRpcClient(() => 0);
    const result = await checkGlobalUserLimit(client, 'u1');
    assert.deepEqual(result, { allowed: true, retryAfterSeconds: 0 });
    assert.deepEqual(calls[0]?.args, {
      p_key: 'user:u1',
      p_limit: MAX_GLOBAL_REQUESTS_PER_USER_PER_10_MIN,
      p_window_seconds: GLOBAL_USER_WINDOW_MS / 1000,
    });
  });

  it('leaves 10x headroom over the Deliver poll rate', () => {
    // The poll is one RPC every 15s = 40 requests per 10 minutes.
    assert.equal(DELIVER_POLL_REQUESTS_PER_10_MIN, 40);
    assert.ok(
      MAX_GLOBAL_REQUESTS_PER_USER_PER_10_MIN >= 10 * DELIVER_POLL_REQUESTS_PER_10_MIN
    );
  });
});

describe('checkCodeSendLimits', () => {
  it('denies on the per-user leg first (20/hr across all addresses)', async () => {
    const { client, calls } = fakeRpcClient((call) =>
      call.args.p_key === 'user-send:u1' ? 2400 : 0
    );
    const result = await checkCodeSendLimits(client, 'u1', '1.2.3.4');
    assert.deepEqual(result, { allowed: false, retryAfterSeconds: 2400 });
    // The per-IP leg is never reached once the user leg denies.
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.args, {
      p_key: 'user-send:u1',
      p_limit: MAX_CODE_SENDS_PER_USER_PER_HOUR,
      p_window_seconds: CODE_SEND_USER_WINDOW_MS / 1000,
    });
  });

  it('falls through to the per-IP leg when the user leg passes', async () => {
    const { client, calls } = fakeRpcClient((call) =>
      call.args.p_key === 'ip-send:1.2.3.4' ? 900 : 0
    );
    const result = await checkCodeSendLimits(client, 'u1', '1.2.3.4');
    assert.deepEqual(result, { allowed: false, retryAfterSeconds: 900 });
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1]?.args, {
      p_key: 'ip-send:1.2.3.4',
      p_limit: MAX_CODE_SENDS_PER_IP_PER_HOUR,
      p_window_seconds: CODE_IP_WINDOW_MS / 1000,
    });
  });

  it('skips the per-IP leg when the IP is unknown', async () => {
    const { client, calls } = fakeRpcClient(() => 0);
    const result = await checkCodeSendLimits(client, 'u1', null);
    assert.deepEqual(result, { allowed: true, retryAfterSeconds: 0 });
    assert.equal(calls.length, 1);
  });
});

describe('checkCodeSendUserLimit', () => {
  it('checks only the per-account leg (20/hr)', async () => {
    const { client, calls } = fakeRpcClient(() => 0);
    const result = await checkCodeSendUserLimit(client, 'u1');
    assert.deepEqual(result, { allowed: true, retryAfterSeconds: 0 });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.args, {
      p_key: 'user-send:u1',
      p_limit: MAX_CODE_SENDS_PER_USER_PER_HOUR,
      p_window_seconds: CODE_SEND_USER_WINDOW_MS / 1000,
    });
  });
});

describe('checkVerifyIpLimit', () => {
  it('allows when the IP is unknown', async () => {
    const { client, calls } = fakeRpcClient(() => 0);
    const result = await checkVerifyIpLimit(client, null);
    assert.deepEqual(result, { allowed: true, retryAfterSeconds: 0 });
    assert.equal(calls.length, 0);
  });

  it('denies with the guard retry-after when the per-IP ceiling is hit', async () => {
    const { client, calls } = fakeRpcClient(() => 42);
    const result = await checkVerifyIpLimit(client, '1.2.3.4');
    assert.deepEqual(result, { allowed: false, retryAfterSeconds: 42 });
    assert.deepEqual(calls[0]?.args, {
      p_key: 'ip-verify:1.2.3.4',
      p_limit: MAX_VERIFY_ATTEMPTS_PER_IP_PER_HOUR,
      p_window_seconds: CODE_IP_WINDOW_MS / 1000,
    });
  });
});
