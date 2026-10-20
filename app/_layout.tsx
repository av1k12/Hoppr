import { useFonts } from 'expo-font';
import { DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import 'react-native-gesture-handler';
import 'react-native-reanimated';
import "../global.css";

import AuthView from '@/components/AuthView';
import OfflineNotice from '@/components/OfflineNotice';
import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { supabase } from '@/lib/supabase';
import { useAppStore } from '@/stores/app';
import type { Session } from '@supabase/supabase-js';

function isUsableStripeKey(key?: string) {
  if (!key) return false;
  if (/your_test_key|placeholder|changeme/i.test(key)) return false;
  return /^pk_(test|live)_[A-Za-z0-9]+/.test(key) && key.length > 24;
}

function SafeStripeProvider({ children }: { children: ReactNode }) {
  const publishableKey = process.env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? '';

  if (!isUsableStripeKey(publishableKey)) {
    return children;
  }

  try {
    const { StripeProvider } = require('@stripe/stripe-react-native') as typeof import('@stripe/stripe-react-native');
    return (
      <StripeProvider
        publishableKey={publishableKey}
        merchantIdentifier="merchant.campusdelivery"
      >
        <>{children}</>
      </StripeProvider>
    );
  } catch {
    return children;
  }
}

function SessionLoading() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];

  return (
    <View style={[styles.loading, { backgroundColor: colors.background }]}>
      <ActivityIndicator size="large" color={colors.accent} />
    </View>
  );
}

export {
  // Catch any errors thrown by the Layout component.
  ErrorBoundary
} from 'expo-router';

export const unstable_settings = {
  // Ensure that reloading on `/modal` keeps a back button present.
  initialRouteName: '(tabs)',
};

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [loaded, error] = useFonts({
    SpaceMono: require('../assets/fonts/SpaceMono-Regular.ttf'),
  });
  const [session, setAuthSession] = useState<Session | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const ready = useAppStore((state) => state.ready);
  const hydrate = useAppStore((state) => state.hydrate);
  const setSession = useAppStore((state) => state.setSession);

  useEffect(() => {
    if (error) throw error;
  }, [error]);

  useEffect(() => {
    hydrate();
  }, [hydrate]);

  useEffect(() => {
    let cancelled = false;

    supabase.auth.getSession().then(({ data }) => {
      if (cancelled) return;
      const next = data.session ?? null;
      setAuthSession(next);
      setSession(next?.user ? { id: next.user.id, email: next.user.email } : null);
      setSessionReady(true);
    });

    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setAuthSession(nextSession);
      setSession(nextSession?.user ? { id: nextSession.user.id, email: nextSession.user.email } : null);
    });

    return () => {
      cancelled = true;
      data.subscription.unsubscribe();
    };
  }, [setSession]);

  useEffect(() => {
    if (loaded && ready && sessionReady) {
      SplashScreen.hideAsync();
    }
  }, [loaded, ready, sessionReady]);

  if (!loaded || !ready || !sessionReady) {
    return <SessionLoading />;
  }

  return <RootLayoutNav session={session} />;
}

function RootLayoutNav({ session }: { session: Session | null }) {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeStripeProvider>
        <ThemeProvider value={DefaultTheme}>
          {session ? (
            <Stack>
              <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
              <Stack.Screen name="profile" options={{ presentation: 'card' }} />
              <Stack.Screen name="modal" options={{ presentation: 'modal' }} />
            </Stack>
          ) : (
            <AuthView />
          )}
          <OfflineNotice />
        </ThemeProvider>
      </SafeStripeProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
