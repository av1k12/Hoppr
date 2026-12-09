import { supabase } from '@/lib/supabase';
import type { User } from '@supabase/supabase-js';

export const DEV_TEST_EMAIL = process.env.EXPO_PUBLIC_DEV_TEST_EMAIL ?? '';
export const DEV_TEST_PASSWORD = process.env.EXPO_PUBLIC_DEV_TEST_PASSWORD ?? '';

async function ensureProfileRow(user: User) {
  const { data } = await supabase.from('profiles').select('id').eq('id', user.id).maybeSingle();
  if (data?.id) return;

  await supabase.from('profiles').upsert({
    id: user.id,
    email: user.email ?? DEV_TEST_EMAIL,
    full_name: user.user_metadata?.full_name ?? user.email?.split('@')[0] ?? 'Campus member',
    is_verified: false,
  });
}

export async function signInWithPassword(email: string, password: string) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) throw error;
  if (!data.user) throw new Error('Sign in did not return a user session.');
  await ensureProfileRow(data.user);
  return data.user;
}

export async function signUpWithPassword(email: string, password: string) {
  const normalized = email.trim().toLowerCase();
  const { data, error } = await supabase.auth.signUp({
    email: normalized,
    password,
  });
  if (error) throw error;

  if (data.session?.user) {
    await ensureProfileRow(data.session.user);
    return data.session.user;
  }

  const signedIn = await supabase.auth.signInWithPassword({
    email: normalized,
    password,
  });
  if (signedIn.error || !signedIn.data.user) {
    throw new Error('Account created. Confirm your email, then sign in.');
  }

  await ensureProfileRow(signedIn.data.user);
  return signedIn.data.user;
}

export async function tryDevSession(): Promise<User | null> {
  if (!__DEV__) return null;

  try {
    const existing = await supabase.auth.getUser();
    if (existing.data.user) return existing.data.user;

    const signedIn = await supabase.auth.signInWithPassword({
      email: DEV_TEST_EMAIL,
      password: DEV_TEST_PASSWORD,
    });
    if (signedIn.data.user) {
      await ensureProfileRow(signedIn.data.user);
      return signedIn.data.user;
    }

    const created = await supabase.auth.signUp({
      email: DEV_TEST_EMAIL,
      password: DEV_TEST_PASSWORD,
    });
    if (created.data.session?.user) {
      await ensureProfileRow(created.data.session.user);
      return created.data.session.user;
    }

    if (created.data.user) {
      const retry = await supabase.auth.signInWithPassword({
        email: DEV_TEST_EMAIL,
        password: DEV_TEST_PASSWORD,
      });
      if (retry.data.user) {
        await ensureProfileRow(retry.data.user);
        return retry.data.user;
      }
    }
  } catch {
    return null;
  }

  return null;
}

export async function ensureAuthenticatedUser(): Promise<User> {
  const { data, error } = await supabase.auth.getUser();
  if (!error && data.user) return data.user;

  const devUser = await tryDevSession();
  if (devUser) return devUser;

  throw new Error('Sign in is required to continue.');
}
