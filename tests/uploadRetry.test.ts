/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  UPLOAD_RETRY_ATTEMPTS,
  isTransientNetworkError,
  uploadRetryDelayMs,
} from '../lib/uploadRetry.ts';

describe('upload retry policy', () => {
  it('retries the same bucket 3 times', () => {
    assert.equal(UPLOAD_RETRY_ATTEMPTS, 3);
  });

  it('backs off 500ms, then 1s', () => {
    assert.equal(uploadRetryDelayMs(0), 500);
    assert.equal(uploadRetryDelayMs(1), 1000);
    assert.equal(uploadRetryDelayMs(2), 1500);
  });

  it('treats dropped-connection errors as transient', () => {
    for (const message of [
      'Network request failed',
      'Failed to fetch',
      'Request timed out',
      'The operation timed out',
      'AbortError: aborted',
      'You are offline',
      'ECONNRESET',
      'Socket closed',
      'Connection lost',
    ]) {
      assert.equal(isTransientNetworkError({ message }), true, message);
    }
  });

  it('does not retry rejections or missing buckets', () => {
    for (const message of [
      'Bucket not found',
      'Bucket does not exist',
      'Payload too large',
      'Invalid file type',
      'new row violates row-level security policy',
      'Unauthorized',
    ]) {
      assert.equal(isTransientNetworkError({ message }), false, message);
    }
    assert.equal(isTransientNetworkError(null), false);
    assert.equal(isTransientNetworkError(undefined), false);
    assert.equal(isTransientNetworkError({}), false);
  });
});
