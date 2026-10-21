import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';

const EDU_EMAIL = /^[^\s@]+@[^\s@]+\.edu$/i;
const DEFAULT_FROM = 'Hoppr <noreply@hoppr.party>';

function randomFourDigitCode(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(1000 + (bytes[0] % 9000));
}

function brandedEmailHtml(code: string): string {
  return `<!DOCTYPE html>
<html>
  <body style="margin:0;padding:0;background:#F9FAFB;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;background-color:#F9FAFB;padding:40px 16px;">
      <tr>
        <td align="center" style="padding:0;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:480px;width:100%;margin:0 auto;background-color:#FFFFFF;border-radius:16px;border:1px solid #E5E7EB;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);">
            <tr>
              <td style="background-color:#FFFFFF;padding:28px 28px 8px 28px;">
                <div style="font-size:26px;font-weight:800;line-height:1.2;color:#FF5500;letter-spacing:-0.4px;">Hoppr</div>
                <div style="margin-top:6px;font-size:13px;font-weight:500;line-height:1.3;color:#6B7280;">Campus Verification</div>
              </td>
            </tr>
            <tr>
              <td style="background-color:#FFFFFF;padding:20px 28px 8px 28px;">
                <p style="margin:0;font-size:15px;line-height:22px;color:#374151;">
                  Enter this code in the Hoppr app to verify your campus email:
                </p>
                <div style="margin:24px 0;padding:20px;text-align:center;background-color:#FFF7ED;border:1.5px solid #FFEDD5;border-radius:12px;">
                  <div style="font-family:'Courier New',Courier,monospace;font-size:38px;font-weight:800;letter-spacing:10px;line-height:1.2;color:#FF5500;">
                    ${code}
                  </div>
                </div>
                <p style="margin:0 0 20px 0;font-size:13px;line-height:20px;color:#9CA3AF;">
                  This code expires in 10 minutes. If you did not request this, please disregard.
                </p>
              </td>
            </tr>
            <tr>
              <td style="background-color:#FFFFFF;padding:0 28px 28px 28px;">
                <div style="border-top:1px solid #F3F4F6;padding-top:16px;font-size:12px;line-height:18px;color:#9CA3AF;">
                  Hoppr Campus Corridor
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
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

    const code = randomFourDigitCode();
    console.log('GENERATED CAMPUS CODE:', code);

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
          text: `Enter this code in the Hoppr app to verify your campus email:\n\n${code}\n\nThis code expires in 10 minutes. If you did not request this, please disregard.`,
          html: brandedEmailHtml(code),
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

    return jsonResponse({ success: true });
  } catch (err) {
    console.error('send-campus-code error', err);
    return jsonResponse({ error: 'Unexpected error sending campus code.' }, 500);
  }
});
