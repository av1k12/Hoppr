/**
 * Retry policy for photo uploads (order screenshots, pickup photos).
 *
 * A storage upload that fails on a transient network error — airplane mode
 * toggled mid-upload, a dropped connection — used to surface "Upload
 * failed" immediately. Callers now retry the same bucket a few times with
 * a short backoff before giving up. A missing bucket is NOT transient: it
 * means the bucket name is wrong in this build, so the caller falls
 * through to the next bucket instead of retrying.
 */

/** How many times to attempt the same bucket before giving up. */
export const UPLOAD_RETRY_ATTEMPTS = 3;

/** Delay before retry attempt `attempt` (0-based): 500ms, then 1s. */
export function uploadRetryDelayMs(attempt: number): number {
  return 500 * (attempt + 1);
}

/** True when an upload error looks like a dropped connection, not a rejection. */
export function isTransientNetworkError(error: { message?: string } | null | undefined): boolean {
  const message = (error?.message ?? '').toLowerCase();
  return (
    message.includes('network') ||
    message.includes('fetch') ||
    message.includes('timeout') ||
    message.includes('timed out') ||
    message.includes('abort') ||
    message.includes('offline') ||
    message.includes('econn') ||
    message.includes('socket') ||
    message.includes('connection')
  );
}
