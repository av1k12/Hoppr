import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import {
  checkGlobalUserLimit,
  checkVerifyIpLimit,
  checkVerifyLimit,
  clearRateLimit,
  clientIpFromHeaders,
  createSupabaseRateLimitStore,
  recordFailedVerifyAttempt,
} from '../_shared/rateLimit.ts';
import { resolveUserIdByEmail } from '../_shared/resolveUserByEmail.ts';

const EDU_EMAIL = /^[^\s@]+@[^\s@]+\.edu$/i;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: 'Supabase environment is not configured.' }, 500);
    }

    const body = (await req.json().catch(() => null)) as {
      email?: string;
      code?: string;
      newPassword?: string;
    } | null;

    const email = body?.email?.trim().toLowerCase() ?? '';
    const code = body?.code?.trim() ?? '';
    const newPassword = body?.newPassword ?? '';

    if (!EDU_EMAIL.test(email)) {
      return jsonResponse({ error: 'Use your university email ending in .edu.' }, 400);
    }
    if (!/^\d{4}$/.test(code)) {
      return jsonResponse({ error: 'Enter the 4-digit code from your email.' }, 400);
    }
    if (newPassword.length < 6) {
      return jsonResponse({ error: 'Password must be at least 6 characters.' }, 400);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const rateLimitStore = createSupabaseRateLimitStore(admin);

    // The per-IP verify cap runs before the user lookup: unknown addresses
    // return 400 below, and a bot rotating unknown emails must still
    // consume IP quota. The per-user global check runs after the lookup,
    // since it needs the user id.
    const verifyIpLimit = await checkVerifyIpLimit(admin, clientIpFromHeaders(req.headers));
    if (!verifyIpLimit.allowed) {
      return jsonResponse({ error: 'Too many attempts. Try again in a bit.' }, 429);
    }

    const userId = await resolveUserIdByEmail(admin, supabaseUrl, serviceRoleKey, email);
    if (!userId) {
      return jsonResponse({ error: 'Incorrect or expired code.' }, 400);
    }

    const globalLimit = await checkGlobalUserLimit(admin, userId);
    if (!globalLimit.allowed) {
      return jsonResponse({ error: 'Too many requests. Try again in a few minutes.' }, 429);
    }

    // Max 5 wrong guesses per issued code (see _shared/rateLimit.ts).
    const verifyLimit = await checkVerifyLimit(rateLimitStore, email, 'password_reset', Date.now());
    if (!verifyLimit.allowed) {
      return jsonResponse(
        { error: 'Too many incorrect attempts. Request a new code.' },
        429
      );
    }

    const { data: row, error: lookupError } = await admin
      .from('campus_verifications')
      .select('id, code, expires_at')
      .eq('user_id', userId)
      .eq('email', email)
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (lookupError) {
      console.error('campus_verifications lookup failed', lookupError);
      return jsonResponse({ error: 'Could not verify reset code.' }, 500);
    }

    if (!row || row.code !== code) {
      const { codeExhausted } = await recordFailedVerifyAttempt(
        rateLimitStore,
        email,
        'password_reset',
        Date.now()
      );
      if (codeExhausted) {
        // Burn the code so it cannot be brute-forced further.
        await admin.from('campus_verifications').delete().eq('user_id', userId).eq('email', email);
        return jsonResponse(
          { error: 'Too many incorrect attempts. Request a new code.' },
          429
        );
      }
      return jsonResponse({ error: 'Incorrect or expired code.' }, 400);
    }

    const { error: updateError } = await admin.auth.admin.updateUserById(userId, {
      password: newPassword,
    });
    if (updateError) {
      console.error('updateUserById failed', updateError);
      return jsonResponse({ error: 'Could not update your password. Try again.' }, 500);
    }

    await admin.from('campus_verifications').delete().eq('user_id', userId).eq('email', email);
    await clearRateLimit(rateLimitStore, email, 'password_reset');

    return jsonResponse({ success: true });
  } catch (err) {
    console.error('reset-password-with-code error', err);
    return jsonResponse({ error: 'Unexpected error resetting password.' }, 500);
  }
});
