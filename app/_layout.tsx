import * as Sentry from '@sentry/react-native';
import { useFonts } from 'expo-font';
import { DefaultTheme, Stack, ThemeProvider, usePathname, useRouter } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import * as WebBrowser from 'expo-web-browser';

// Completes any pending in-app auth session (e.g. Stripe Connect onboarding
// opened with openAuthSessionAsync) when the app resumes from a redirect.
WebBrowser.maybeCompleteAuthSession();
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import 'react-native-gesture-handler';
import 'react-native-reanimated';
import "../global.css";

import OfflineNotice from '@/components/OfflineNotice';
import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { supabase } from '@/lib/supabase';
import { useAppStore } from '@/stores/app';
import type { Session } from '@supabase/supabase-js';

const AUTH_ROUTES = new Set(['/login', '/forgot-password', '/verify-reset', '/verify']);

// Crash reporting (Sentry). No-op until the owner creates a Sentry project
// and sets EXPO_PUBLIC_SENTRY_DSN (see .env.example) — no events are sent
// without a DSN, and no DSN is bundled in the repo.
const sentryDsn = process.env.EXPO_PUBLIC_SENTRY_DSN ?? '';
if (sentryDsn) {
  Sentry.init({
    dsn: sentryDsn,
    // No performance tracing until the owner opts in.
    tracesSampleRate: 0,
  });
}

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
        merchantIdentifier="merchant.com.campusdelivery"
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

function RootLayout() {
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
  const router = useRouter();
  const pathname = usePathname();
  const passwordResetActive = useAppStore((state) => state.passwordResetActive);
  const pendingCampusVerify = useAppStore((state) => state.pendingCampusVerify);
  const showApp = Boolean(session) && !passwordResetActive && !pendingCampusVerify;
  const wasSignedInRef = useRef(Boolean(session));

  useEffect(() => {
    if (session) {
      wasSignedInRef.current = true;
      if (showApp && AUTH_ROUTES.has(pathname)) {
        router.replace('/(tabs)');
      }
      return;
    }

    if (wasSignedInRef.current) {
      wasSignedInRef.current = false;
      router.replace('/login');
      return;
    }

    // Cold start / no session: keep users off protected routes.
    if (!AUTH_ROUTES.has(pathname)) {
      router.replace('/login');
    }
  }, [session, showApp, pathname, router]);

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeStripeProvider>
        <ThemeProvider value={DefaultTheme}>
          <Stack>
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="profile" options={{ presentation: 'card' }} />
            <Stack.Screen name="modal" options={{ presentation: 'modal' }} />
            <Stack.Screen name="login" options={{ headerShown: false, animation: 'fade' }} />
            <Stack.Screen
              name="forgot-password"
              options={{ headerShown: false, animation: 'fade' }}
            />
            <Stack.Screen
              name="verify-reset"
              options={{ headerShown: false, animation: 'fade' }}
            />
            <Stack.Screen name="verify" options={{ headerShown: false, animation: 'fade' }} />
          </Stack>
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

// Sentry.wrap adds an error boundary around the root so uncaught render
// errors are reported instead of silently blanking the app. Without a DSN
// configured above this is a pass-through.
export default Sentry.wrap(RootLayout);
