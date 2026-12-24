import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { jsonResponse } from './cors.ts';

export type AuthContext = {
  user: { id: string; email?: string };
  supabaseUrl: string;
  serviceRoleKey: string;
};

export type AuthResult =
  | { ok: true; auth: AuthContext }
  | { ok: false; response: Response };

/**
 * Authenticate an Edge Function request with the caller's Supabase JWT.
 * Mirrors the pattern used by verify-campus-code: the anon client resolves
 * the user from the Authorization header, and the service-role key is
 * returned for privileged database writes the caller must not do directly.
 */
export async function authenticateRequest(req: Request): Promise<AuthResult> {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return {
      ok: false,
      response: jsonResponse({ error: 'Supabase environment is not configured.' }, 500),
    };
  }

  const authHeader = req.headers.get('Authorization');
  if (!authHeader) {
    return { ok: false, response: jsonResponse({ error: 'Missing authorization.' }, 401) };
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const {
    data: { user },
    error: userError,
  } = await userClient.auth.getUser();

  if (userError || !user) {
    return { ok: false, response: jsonResponse({ error: 'Sign in is required.' }, 401) };
  }

  return { ok: true, auth: { user, supabaseUrl, serviceRoleKey } };
}
