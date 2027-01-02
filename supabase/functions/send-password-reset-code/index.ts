import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  brandedEmailHtml,
  DEFAULT_FROM,
  randomFourDigitCode,
} from '../_shared/campusEmail.ts';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import {
  checkCodeSendUserLimit,
  checkGlobalRateLimit,
  checkGlobalUserLimit,
  checkSendLimit,
  clientIpFromHeaders,
  codeSendIpLimitKey,
  CODE_IP_WINDOW_MS,
  createSupabaseRateLimitStore,
  MAX_CODE_SENDS_PER_IP_PER_HOUR,
  recordSuccessfulSend,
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
    const resendApiKey = Deno.env.get('RESEND_API_KEY');
    const fromEmail = Deno.env.get('CAMPUS_CODE_FROM_EMAIL') || DEFAULT_FROM;

    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: 'Supabase environment is not configured.' }, 500);
    }
    if (!resendApiKey) {
      return jsonResponse(
        { error: 'Email delivery is not configured. Set RESEND_API_KEY.' },
        500
      );
    }

    const body = (await req.json().catch(() => null)) as { email?: string } | null;
    const email = body?.email?.trim().toLowerCase() ?? '';
    if (!EDU_EMAIL.test(email)) {
      return jsonResponse({ error: 'Use your university email ending in .edu.' }, 400);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const rateLimitStore = createSupabaseRateLimitStore(admin);

    // Unauthenticated callers have no user id yet, so the per-IP
    // code-send cap (600/hr) is the only bot identity here — and it must
    // run before the lookup, because unknown addresses return success
    // below (no enumeration) and would otherwise consume nothing.
    const resetIp = clientIpFromHeaders(req.headers);
    if (resetIp) {
      const ipLimit = await checkGlobalRateLimit(
        admin,
        codeSendIpLimitKey(resetIp),
        MAX_CODE_SENDS_PER_IP_PER_HOUR,
        CODE_IP_WINDOW_MS / 1000
      );
      if (!ipLimit.allowed) {
        return jsonResponse({ error: 'Too many codes requested. Try again in a bit.' }, 429);
      }
    }

    // Checked before the user lookup so unknown and known addresses behave
    // identically (no account enumeration). Max 5 code emails per address
    // per hour (see _shared/rateLimit.ts).
    const sendLimit = await checkSendLimit(rateLimitStore, email, 'password_reset', Date.now());
    if (!sendLimit.allowed) {
      const minutes = Math.ceil(sendLimit.retryAfterSeconds / 60);
      return jsonResponse(
        { error: `Too many codes requested. Try again in about ${minutes} minute(s).` },
        429
      );
    }

    const userId = await resolveUserIdByEmail(admin, supabaseUrl, serviceRoleKey, email);

    // Always succeed when the email looks valid so callers cannot enumerate accounts.
    if (!userId) {
      return jsonResponse({ success: true });
    }

    const globalLimit = await checkGlobalUserLimit(admin, userId);
    if (!globalLimit.allowed) {
      return jsonResponse({ error: 'Too many requests. Try again in a few minutes.' }, 429);
    }
    // Per-account leg only: the per-IP leg already ran before the lookup,
    // and calling checkCodeSendLimits here would count it twice per request.
    const codeSendLimit = await checkCodeSendUserLimit(admin, userId);
    if (!codeSendLimit.allowed) {
      return jsonResponse({ error: 'Too many codes requested. Try again in a bit.' }, 429);
    }

    const code = randomFourDigitCode();

    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    await admin.from('campus_verifications').delete().eq('user_id', userId).eq('email', email);

    const { error: insertError } = await admin.from('campus_verifications').insert({
      user_id: userId,
      email,
      code,
      expires_at: expiresAt,
    });
    if (insertError) {
      console.error('campus_verifications insert failed', insertError);
      return jsonResponse({ error: 'Could not create a reset code.' }, 500);
    }

    const instruction = 'Enter this code in the Hoppr app to reset your password:';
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
          subject: 'Your Hoppr password reset code',
          text: `${instruction}\n\n${code}\n\nThis code expires in 10 minutes. If you did not request this, please disregard.`,
          html: brandedEmailHtml(code, {
            subtitle: 'Password Reset',
            instruction,
          }),
        }),
      });

      if (!emailRes.ok) {
        const detail = await emailRes.text();
        console.error('Resend failed', emailRes.status, detail);
        return jsonResponse(
          { error: 'Failed to send the reset code email. Try again.' },
          502
        );
      }
    } catch (emailErr) {
      console.error('Resend threw', emailErr);
      return jsonResponse(
        { error: 'Failed to send the reset code email. Try again.' },
        502
      );
    }

    // Only a delivered email consumes send quota.
    await recordSuccessfulSend(rateLimitStore, email, 'password_reset', Date.now());

    return jsonResponse({ success: true });
  } catch (err) {
    console.error('send-password-reset-code error', err);
    return jsonResponse({ error: 'Unexpected error sending reset code.' }, 500);
  }
});
