import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { DEV_TEST_EMAIL, tryDevSession } from '@/lib/auth';
import { reportError } from '@/lib/logger';
import { supabase } from '@/lib/supabase';
import { useAppStore } from '@/stores/app';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { Text, TextInput } from '@/components/AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EDU_EMAIL = /^[^\s@]+@[^\s@]+\.edu$/i;

type AuthMode = 'signin' | 'signup';
type FocusedField = 'email' | 'password' | null;

export default function AuthView() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();

  const [mode, setMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [focusedField, setFocusedField] = useState<FocusedField>(null);
  const [leadWidth, setLeadWidth] = useState(0);
  const setPendingCampusVerify = useAppStore((state) => state.setPendingCampusVerify);

  async function handleSignIn(nextEmail: string, nextPassword: string) {
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: nextEmail,
      password: nextPassword,
    });
    if (signInError) throw signInError;
  }

  async function handleSignUp(nextEmail: string, nextPassword: string) {
    if (!nextEmail.trim().toLowerCase().endsWith('.edu')) {
      Alert.alert('Invalid Email', 'You must use a valid .edu email address to sign up.');
      throw new Error('You must use a valid .edu email address to sign up.');
    }
    if (!EDU_EMAIL.test(nextEmail)) {
      Alert.alert('Invalid Email', 'You must use a valid .edu email address to sign up.');
      throw new Error('You must use a valid .edu email address to sign up.');
    }

    setPendingCampusVerify(true);

    const { data, error: signUpError } = await supabase.auth.signUp({
      email: nextEmail,
      password: nextPassword,
    });
    if (signUpError) {
      setPendingCampusVerify(false);
      throw signUpError;
    }
    if (!data.session) {
      setPendingCampusVerify(false);
      throw new Error('Account created. Confirm your email, then sign in.');
    }

    const { data: codeData, error: codeError } = await supabase.functions.invoke('send-campus-code', {
      body: { email: nextEmail },
    });
    if (codeError || (codeData && typeof codeData === 'object' && 'error' in codeData)) {
      const detail =
        codeData && typeof codeData === 'object' && 'error' in codeData
          ? String((codeData as { error?: unknown }).error ?? '')
          : codeError?.message ?? '';
      // Account exists; still route to verify so they can resend.
      reportError(new Error(detail || 'send-campus-code failed after signup'), {
        message: 'send-campus-code after signup failed',
      });
    }

    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    router.push({ pathname: '/verify', params: { email: nextEmail } });
  }

  async function handleSubmit() {
    const nextEmail = email.trim().toLowerCase();
    if (mode === 'signup' && !nextEmail.endsWith('.edu')) {
      Alert.alert('Invalid Email', 'You must use a valid .edu email address to sign up.');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }
    if (!EMAIL_PATTERN.test(nextEmail)) {
      setError('Enter a valid email address.');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      if (mode === 'signin') {
        await handleSignIn(nextEmail, password);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        router.replace('/(tabs)');
      } else {
        await handleSignUp(nextEmail, password);
      }
    } catch (err: unknown) {
      const message =
        err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
          ? err.message
          : mode === 'signin'
            ? 'Sign in failed. Check your email and password.'
            : 'Could not create your account. Try a different email.';
      setError(message);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDevBypass() {
    setSubmitting(true);
    setError(null);
    try {
      const user = await tryDevSession();
      if (!user) {
        throw new Error(`Could not sign in ${DEV_TEST_EMAIL}. Create that user in Supabase Auth.`);
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.replace('/(tabs)');
    } catch (err: unknown) {
      const message =
        err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
          ? err.message
          : 'Dev sign-in failed.';
      setError(message);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      setSubmitting(false);
    }
  }

  const isSignIn = mode === 'signin';

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { backgroundColor: '#FFFFFF' }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: insets.top + 60,
            paddingBottom: Math.max(insets.bottom, 16) + 16,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.heroBlock}>
          <Text
            style={styles.titleLead}
            onLayout={(event) => setLeadWidth(event.nativeEvent.layout.width)}
          >
            {isSignIn ? 'Welcome to' : 'Join'}
          </Text>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.5}
            style={[styles.titleBrand, leadWidth > 0 ? { width: leadWidth } : null]}
          >
            Hoppr
          </Text>
        </View>

        {!isSignIn ? (
          <Text style={styles.signupNote}>
            Hoppr is only for students — use your school (.edu) email to join.
          </Text>
        ) : null}

        <Text style={styles.label}>Email</Text>
        <TextInput
          value={email}
          onChangeText={(value) => {
            setEmail(value);
            if (error) setError(null);
          }}
          onFocus={() => setFocusedField('email')}
          onBlur={() => setFocusedField((current) => (current === 'email' ? null : current))}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          textContentType="emailAddress"
          autoComplete="email"
          placeholder="email@university.edu"
          placeholderTextColor="#9CA3AF"
          editable={!submitting}
          style={[
            styles.input,
            styles.emailInput,
            focusedField === 'email' && styles.inputFocused,
            error ? styles.inputError : null,
            { color: colors.text },
          ]}
        />

        <Text style={styles.label}>Password</Text>
        <TextInput
          value={password}
          onChangeText={(value) => {
            setPassword(value);
            if (error) setError(null);
          }}
          onFocus={() => setFocusedField('password')}
          onBlur={() => setFocusedField((current) => (current === 'password' ? null : current))}
          secureTextEntry
          textContentType={isSignIn ? 'password' : 'newPassword'}
          autoComplete={isSignIn ? 'password' : 'new-password'}
          placeholder="At least 6 characters"
          placeholderTextColor="#9CA3AF"
          editable={!submitting}
          style={[
            styles.input,
            styles.passwordInput,
            focusedField === 'password' && styles.inputFocused,
            error ? styles.inputError : null,
            { color: colors.text },
          ]}
        />

        {isSignIn ? (
          <Pressable
            onPress={() => router.push('/forgot-password')}
            hitSlop={8}
            disabled={submitting}
            style={styles.forgotRow}
          >
            <Text style={styles.forgotText}>Forgot Password?</Text>
          </Pressable>
        ) : null}

        {error ? <Text style={styles.error}>{error}</Text> : null}

        <TouchableOpacity
          onPress={handleSubmit}
          disabled={submitting}
          activeOpacity={0.85}
          style={[styles.button, submitting && styles.disabled]}
        >
          {submitting ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text style={styles.buttonText}>{isSignIn ? "Let's Hop" : 'Join Hoppr'}</Text>
          )}
        </TouchableOpacity>

        <View style={styles.switchRow}>
          <Text style={styles.switchCopy}>
            {isSignIn ? "Don't have an account? " : 'Already have an account? '}
          </Text>
          <Pressable
            onPress={() => {
              setMode(isSignIn ? 'signup' : 'signin');
              setError(null);
            }}
            hitSlop={8}
            disabled={submitting}
          >
            <Text style={styles.switchAction}>{isSignIn ? 'Sign up' : 'Sign in'}</Text>
          </Pressable>
        </View>

        <View style={styles.footerSpacer} />

        {__DEV__ ? (
          <TouchableOpacity
            onPress={handleDevBypass}
            disabled={submitting}
            activeOpacity={0.7}
            style={[styles.devButton, submitting && styles.disabled]}
          >
            <Text style={styles.devButtonText}>Continue as {DEV_TEST_EMAIL}</Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: 24,
  },
  heroBlock: {
    marginBottom: 36,
  },
  signupNote: {
    fontSize: 14,
    lineHeight: 20,
    color: '#6B7280',
    marginTop: -16,
    marginBottom: 20,
  },
  titleLead: {
    fontSize: 32,
    fontWeight: '700',
    lineHeight: 36,
    color: '#111827',
  },
  titleBrand: {
    fontSize: 64,
    fontWeight: '900',
    lineHeight: 68,
    letterSpacing: -1,
    color: '#FF5A1F',
    marginTop: -4,
  },
  label: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    color: '#9CA3AF',
    marginBottom: 8,
  },
  input: {
    height: 56,
    borderRadius: 16,
    paddingHorizontal: 16,
    fontSize: 16,
    fontWeight: '500',
    backgroundColor: '#F3F4F6',
    borderWidth: 1,
    borderColor: 'transparent',
    marginBottom: 18,
  },
  // Override inherited wide letterSpacing (e.g. after returning from password reset).
  emailInput: {
    letterSpacing: 0,
  },
  // iOS stretches secureTextEntry placeholders unless letterSpacing is forced to 0.
  passwordInput: {
    letterSpacing: 0,
  },
  forgotRow: {
    alignSelf: 'flex-end',
    marginTop: -8,
    marginBottom: 14,
  },
  forgotText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#FF5A1F',
  },
  inputFocused: {
    borderColor: '#FF5A1F',
  },
  inputError: {
    borderColor: '#DC2626',
  },
  error: {
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
    color: '#DC2626',
    marginTop: -6,
    marginBottom: 14,
  },
  button: {
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FF5A1F',
    marginTop: 8,
  },
  buttonText: {
    fontSize: 18,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  switchRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 20,
  },
  switchCopy: {
    fontSize: 15,
    color: '#6B7280',
  },
  switchAction: {
    fontSize: 15,
    fontWeight: '700',
    color: '#FF5A1F',
  },
  footerSpacer: {
    flexGrow: 1,
    minHeight: 48,
  },
  devButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
  },
  devButtonText: {
    fontSize: 14,
    fontWeight: '500',
    color: '#9CA3AF',
  },
  disabled: {
    opacity: 0.5,
  },
});
