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

const EDU_EMAIL = /^[^\s@]+@[^\s@]+\.edu$/i;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return jsonResponse({ error: 'Supabase environment is not configured.' }, 500);
    }

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return jsonResponse({ error: 'Missing authorization.' }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
      error: userError,
    } = await userClient.auth.getUser();
    if (userError || !user) {
      return jsonResponse({ error: 'Sign in is required to verify a campus email.' }, 401);
    }

    const body = (await req.json().catch(() => null)) as {
      email?: string;
      code?: string;
    } | null;
    const email = body?.email?.trim().toLowerCase() ?? '';
    const code = body?.code?.trim() ?? '';

    if (!EDU_EMAIL.test(email)) {
      return jsonResponse({ error: 'Use your university email ending in .edu.' }, 400);
    }
    if (!/^\d{4}$/.test(code)) {
      return jsonResponse({ error: 'Enter the 4-digit code from your email.' }, 400);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const rateLimitStore = createSupabaseRateLimitStore(admin);

    const globalLimit = await checkGlobalUserLimit(admin, user.id);
    if (!globalLimit.allowed) {
      return jsonResponse({ error: 'Too many requests. Try again in a few minutes.' }, 429);
    }
    const verifyIpLimit = await checkVerifyIpLimit(admin, clientIpFromHeaders(req.headers));
    if (!verifyIpLimit.allowed) {
      return jsonResponse({ error: 'Too many attempts. Try again in a bit.' }, 429);
    }

    // Max 5 wrong guesses per issued code (see _shared/rateLimit.ts).
    const verifyLimit = await checkVerifyLimit(rateLimitStore, email, 'campus', Date.now());
    if (!verifyLimit.allowed) {
      return jsonResponse(
        { error: 'Too many incorrect attempts. Request a new code.' },
        429
      );
    }

    const { data: row, error: lookupError } = await admin
      .from('campus_verifications')
      .select('id, code, expires_at')
      .eq('user_id', user.id)
      .eq('email', email)
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (lookupError) {
      console.error('campus_verifications lookup failed', lookupError);
      return jsonResponse({ error: 'Could not verify campus code.' }, 500);
    }

    if (!row || row.code !== code) {
      const { codeExhausted } = await recordFailedVerifyAttempt(
        rateLimitStore,
        email,
        'campus',
        Date.now()
      );
      if (codeExhausted) {
        // Burn the code so it cannot be brute-forced further.
        await admin.from('campus_verifications').delete().eq('user_id', user.id).eq('email', email);
        return jsonResponse(
          { error: 'Too many incorrect attempts. Request a new code.' },
          429
        );
      }
      return jsonResponse({ error: 'Incorrect or expired code.' }, 400);
    }

    const payload = {
      is_verified: true,
      student_id_verified: true,
      campus_email: email,
    };

    let { data: profile, error: updateError } = await admin
      .from('profiles')
      .update(payload)
      .eq('id', user.id)
      .select('*')
      .maybeSingle();

    if (updateError) {
      console.error('profiles update failed', updateError);
      return jsonResponse({ error: 'Could not update your campus profile.' }, 500);
    }

    if (!profile) {
      const { data: upserted, error: upsertError } = await admin
        .from('profiles')
        .upsert({
          id: user.id,
          email: user.email ?? email,
          full_name: user.user_metadata?.full_name ?? 'Campus member',
          ...payload,
        })
        .select('*')
        .single();

      if (upsertError) {
        console.error('profiles upsert failed', upsertError);
        return jsonResponse({ error: 'Could not create your campus profile.' }, 500);
      }
      profile = upserted;
    }

    await admin.from('campus_verifications').delete().eq('user_id', user.id).eq('email', email);
    await clearRateLimit(rateLimitStore, email, 'campus');

    return jsonResponse({ success: true, profile });
  } catch (err) {
    console.error('verify-campus-code error', err);
    return jsonResponse({ error: 'Unexpected error verifying campus code.' }, 500);
  }
});
