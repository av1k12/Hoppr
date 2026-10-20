import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';

const EDU_EMAIL = /^[^\s@]+@[^\s@]+\.edu$/i;

function randomFourDigitCode(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(1000 + (bytes[0] % 9000));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const resendApiKey = Deno.env.get('RESEND_API_KEY');
    const fromEmail = Deno.env.get('CAMPUS_CODE_FROM_EMAIL');

    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return jsonResponse({ error: 'Supabase environment is not configured.' }, 500);
    }
    if (!resendApiKey || !fromEmail) {
      return jsonResponse(
        {
          error:
            'Email delivery is not configured. Set RESEND_API_KEY and CAMPUS_CODE_FROM_EMAIL secrets.',
        },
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

    const code = randomFourDigitCode();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const admin = createClient(supabaseUrl, serviceRoleKey);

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

    const emailRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [email],
        subject: 'Your Hopper Campus Code',
        text: `Your Hoppr campus verification code is ${code}. It expires in 10 minutes.`,
        html: `<p>Your Hoppr campus verification code is <strong>${code}</strong>.</p><p>It expires in 10 minutes.</p>`,
      }),
    });

    if (!emailRes.ok) {
      const detail = await emailRes.text();
      console.error('Resend failed', emailRes.status, detail);
      await admin.from('campus_verifications').delete().eq('user_id', user.id).eq('email', email);
      return jsonResponse({ error: 'Failed to send the campus code email. Try again.' }, 502);
    }

    return jsonResponse({ ok: true });
  } catch (err) {
    console.error('send-campus-code error', err);
    return jsonResponse({ error: 'Unexpected error sending campus code.' }, 500);
  }
});
