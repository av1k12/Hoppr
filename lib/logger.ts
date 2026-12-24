/**
 * Central error reporting.
 *
 * Real failures (catch blocks, failed network calls) go through
 * `reportError`, which forwards to Sentry when a DSN is configured
 * (see app/_layout.tsx) and stays silent otherwise. Debug logging
 * (`console.log`) is intentionally absent: do not add it back — use
 * Sentry breadcrumbs / reportError for anything worth keeping.
 *
 * This module must never throw: reporting must not break the app flow
 * that is already handling a failure.
 */
import * as Sentry from '@sentry/react-native';

export function reportError(error: unknown, context?: Record<string, unknown>): void {
  try {
    if (__DEV__) {
      // Dev-only visibility for the developer running the app locally.
      // eslint-disable-next-line no-console
      console.warn('[hoppr]', context?.message ?? 'Error', error);
    }
    Sentry.captureException(error, context ? { extra: context } : undefined);
  } catch {
    // Reporting must never throw.
  }
}
