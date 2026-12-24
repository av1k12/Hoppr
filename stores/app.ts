import { supabase } from '@/lib/supabase';
import type { RecentOrder } from '@/lib/reorder';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { create } from 'zustand';

export type AppearancePreference = 'system' | 'light' | 'dark';

const APPEARANCE_KEY = 'campus.appearance';
const PUSH_KEY = 'campus.pushNotifications';

async function readPref(key: string) {
  if (Platform.OS === 'web') {
    try {
      return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }
  return SecureStore.getItemAsync(key);
}

async function writePref(key: string, value: string) {
  if (Platform.OS === 'web') {
    try {
      globalThis.localStorage?.setItem(key, value);
    } catch {
      // Ignore quota / private-mode failures.
    }
    return;
  }
  await SecureStore.setItemAsync(key, value);
}

async function clearPref(key: string) {
  if (Platform.OS === 'web') {
    try {
      globalThis.localStorage?.removeItem(key);
    } catch {
      // Ignore.
    }
    return;
  }
  await SecureStore.deleteItemAsync(key);
}

function parseAppearance(value: string | null): AppearancePreference {
  if (value === 'light' || value === 'dark' || value === 'system') return value;
  return 'system';
}

type AppStore = {
  ready: boolean;
  userId: string | null;
  email: string | null;
  appearance: AppearancePreference;
  pushNotificationsEnabled: boolean;
  passwordResetActive: boolean;
  pendingCampusVerify: boolean;
  /** One-tap reorder set from Past orders; the Order tab consumes and clears it. */
  pendingReorder: RecentOrder | null;
  setPendingReorder: (order: RecentOrder | null) => void;
  hydrate: () => Promise<void>;
  setSession: (user: { id: string; email?: string | null } | null) => void;
  setAppearance: (appearance: AppearancePreference) => Promise<void>;
  setPushNotificationsEnabled: (enabled: boolean) => Promise<void>;
  setPasswordResetActive: (active: boolean) => void;
  setPendingCampusVerify: (active: boolean) => void;
  signOut: () => Promise<void>;
};

export const useAppStore = create<AppStore>((set) => ({
  ready: false,
  userId: null,
  email: null,
  appearance: 'system',
  pushNotificationsEnabled: true,
  passwordResetActive: false,
  pendingCampusVerify: false,
  pendingReorder: null,

  setPendingReorder: (order) => {
    set({ pendingReorder: order });
  },

  hydrate: async () => {
    const [appearanceValue, pushValue, sessionResult] = await Promise.all([
      readPref(APPEARANCE_KEY),
      readPref(PUSH_KEY),
      supabase.auth.getSession(),
    ]);

    const user = sessionResult.data.session?.user ?? null;

    set({
      ready: true,
      appearance: parseAppearance(appearanceValue),
      pushNotificationsEnabled: pushValue !== 'false',
      userId: user?.id ?? null,
      email: user?.email ?? null,
    });
  },

  setSession: (user) => {
    set({
      userId: user?.id ?? null,
      email: user?.email ?? null,
    });
  },

  setAppearance: async (appearance) => {
    set({ appearance });
    await writePref(APPEARANCE_KEY, appearance);
  },

  setPushNotificationsEnabled: async (enabled) => {
    set({ pushNotificationsEnabled: enabled });
    await writePref(PUSH_KEY, enabled ? 'true' : 'false');
  },

  setPasswordResetActive: (active) => {
    set({ passwordResetActive: active });
  },

  setPendingCampusVerify: (active) => {
    set({ pendingCampusVerify: active });
  },

  signOut: async () => {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
    await Promise.all([clearPref(APPEARANCE_KEY), clearPref(PUSH_KEY)]);
    set({
      userId: null,
      email: null,
      appearance: 'system',
      pushNotificationsEnabled: true,
      passwordResetActive: false,
      pendingCampusVerify: false,
      pendingReorder: null,
    });
  },
}));
