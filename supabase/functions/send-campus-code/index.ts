import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  brandedEmailHtml,
  DEFAULT_FROM,
  randomFourDigitCode,
} from '../_shared/campusEmail.ts';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import {
  checkCodeSendLimits,
  checkGlobalUserLimit,
  checkSendLimit,
  clientIpFromHeaders,
  createSupabaseRateLimitStore,
  recordSuccessfulSend,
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
    const resendApiKey = Deno.env.get('RESEND_API_KEY');
    const fromEmail = Deno.env.get('CAMPUS_CODE_FROM_EMAIL') || DEFAULT_FROM;

    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return jsonResponse({ error: 'Supabase environment is not configured.' }, 500);
    }
    if (!resendApiKey) {
      return jsonResponse(
        { error: 'Email delivery is not configured. Set RESEND_API_KEY.' },
        500
      );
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

    const body = (await req.json().catch(() => null)) as { email?: string } | null;
    const email = body?.email?.trim().toLowerCase() ?? '';
    if (!EDU_EMAIL.test(email)) {
      return jsonResponse({ error: 'Use your university email ending in .edu.' }, 400);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const rateLimitStore = createSupabaseRateLimitStore(admin);

    const globalLimit = await checkGlobalUserLimit(admin, user.id);
    if (!globalLimit.allowed) {
      return jsonResponse({ error: 'Too many requests. Try again in a few minutes.' }, 429);
    }
    const codeSendLimit = await checkCodeSendLimits(admin, user.id, clientIpFromHeaders(req.headers));
    if (!codeSendLimit.allowed) {
      return jsonResponse({ error: 'Too many codes requested. Try again in a bit.' }, 429);
    }

    // Max 5 code emails per address per hour (see _shared/rateLimit.ts).
    const sendLimit = await checkSendLimit(rateLimitStore, email, 'campus', Date.now());
    if (!sendLimit.allowed) {
      const minutes = Math.ceil(sendLimit.retryAfterSeconds / 60);
      return jsonResponse(
        { error: `Too many codes requested. Try again in about ${minutes} minute(s).` },
        429
      );
    }

    const code = randomFourDigitCode();

    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    await admin.from('campus_verifications').delete().eq('user_id', user.id).eq('email', email);

    const { error: insertError } = await admin.from('campus_verifications').insert({
      user_id: user.id,
      email,
      code,
      expires_at: expiresAt,
    });
    if (insertError) {
      console.error('campus_verifications insert failed', insertError);
      return jsonResponse({ error: 'Could not create a verification code.' }, 500);
    }

    const instruction = 'Enter this code in the Hoppr app to verify your campus email:';
    try {
      const emailRes = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [email],
          subject: 'Your Hoppr campus verification code',
          text: `${instruction}\n\n${code}\n\nThis code expires in 10 minutes. If you did not request this, please disregard.`,
          html: brandedEmailHtml(code, {
            subtitle: 'Campus Verification',
            instruction,
          }),
        }),
      });

      if (!emailRes.ok) {
        const detail = await emailRes.text();
        console.error('Resend failed', emailRes.status, detail);
        return jsonResponse(
          { error: 'Failed to send the campus code email. Try again.' },
          502
        );
      }
    } catch (emailErr) {
      console.error('Resend threw', emailErr);
      return jsonResponse(
        { error: 'Failed to send the campus code email. Try again.' },
        502
      );
    }

    // Only a delivered email consumes send quota.
    await recordSuccessfulSend(rateLimitStore, email, 'campus', Date.now());

    return jsonResponse({ success: true });
  } catch (err) {
    console.error('send-campus-code error', err);
    return jsonResponse({ error: 'Unexpected error sending campus code.' }, 500);
  }
});
