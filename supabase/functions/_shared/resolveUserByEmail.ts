import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

/** Resolve an auth user id from profiles, then Auth Admin by email. */
export async function resolveUserIdByEmail(
  admin: SupabaseClient,
  supabaseUrl: string,
  serviceRoleKey: string,
  email: string
): Promise<string | null> {
  const { data: byEmail } = await admin
    .from('profiles')
    .select('id')
    .eq('email', email)
    .maybeSingle();
  if (byEmail?.id) return byEmail.id as string;

  const { data: byCampus } = await admin
    .from('profiles')
    .select('id')
    .eq('campus_email', email)
    .maybeSingle();
  if (byCampus?.id) return byCampus.id as string;

  try {
    const res = await fetch(
      `${supabaseUrl}/auth/v1/admin/users?email=${encodeURIComponent(email)}`,
      {
        headers: {
          Authorization: `Bearer ${serviceRoleKey}`,
          apikey: serviceRoleKey,
        },
      }
    );
    if (!res.ok) {
      console.error('auth admin users-by-email failed', res.status, await res.text());
      return null;
    }
    const json = (await res.json()) as {
      users?: Array<{ id?: string; email?: string }>;
      id?: string;
      email?: string;
    };

    if (Array.isArray(json.users)) {
      const match = json.users.find(
        (u) => (u.email ?? '').trim().toLowerCase() === email
      );
      if (match?.id) return match.id;
      // Some GoTrue builds filter server-side; take first if present.
      if (json.users[0]?.id) return json.users[0].id;
      return null;
    }

    if (json.id && (json.email ?? '').trim().toLowerCase() === email) {
      return json.id;
    }
  } catch (err) {
    console.error('auth admin users-by-email threw', err);
  }

  return null;
}
