import { FunctionsHttpError } from '@supabase/supabase-js';

/**
 * Extract the server's `{ error }` message from a failed
 * `supabase.functions.invoke` call.
 *
 * supabase-js throws FunctionsHttpError with a generic message ("Edge
 * Function returned a non-2xx status code") and keeps the response on
 * `context`, so without this the app can never show the server's actual
 * reason (e.g. a wrong handoff PIN). Returns null when no server message
 * is available.
 */
export async function edgeFunctionErrorMessage(error: unknown): Promise<string | null> {
  if (error instanceof FunctionsHttpError) {
    try {
      const body = (await error.context.json()) as { error?: unknown };
      if (typeof body?.error === 'string' && body.error.trim()) {
        return body.error;
      }
    } catch {
      // Fall through to the generic message below.
    }
  }
  if (error instanceof Error && error.message) return error.message;
  return null;
}
