import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { DEV_TEST_EMAIL, tryDevSession } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type AuthMode = 'signin' | 'signup';

export default function AuthView() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();

  const [mode, setMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSignIn(nextEmail: string, nextPassword: string) {
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: nextEmail,
      password: nextPassword,
    });
    if (signInError) throw signInError;
  }

  async function handleSignUp(nextEmail: string, nextPassword: string) {
    const { data, error: signUpError } = await supabase.auth.signUp({
      email: nextEmail,
      password: nextPassword,
    });
    if (signUpError) throw signUpError;
    if (!data.session) {
      throw new Error('Account created. Confirm your email, then sign in.');
    }
  }

  async function handleSubmit() {
    const nextEmail = email.trim().toLowerCase();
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
      } else {
        await handleSignUp(nextEmail, password);
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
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
      style={[styles.screen, { backgroundColor: colors.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          { paddingTop: insets.top + 36, paddingBottom: insets.bottom + 28 },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.mark, { backgroundColor: colors.accentSoft }]}>
          <Ionicons name="walk-outline" size={28} color={colors.accent} />
        </View>
        <Text style={[styles.eyebrow, { color: colors.accent }]}>CAMPUS CORRIDOR</Text>
        <Text style={[styles.title, { color: colors.text }]}>
          {isSignIn ? 'Sign in' : 'Create account'}
        </Text>
        <Text style={[styles.subtitle, { color: colors.muted }]}>
          {isSignIn
            ? 'Sign in to walk campus routes or request a drop.'
            : 'Create an account with email and password to get started.'}
        </Text>

        <View style={styles.toggle}>
          <TouchableOpacity
            onPress={() => {
              setMode('signin');
              setError(null);
            }}
            style={[
              styles.toggleItem,
              {
                backgroundColor: isSignIn ? colors.selectedBg : colors.inputBg,
                borderColor: isSignIn ? colors.selectedBg : colors.border,
              },
            ]}
          >
            <Text style={[styles.toggleText, { color: isSignIn ? colors.selectedText : colors.text }]}>
              Sign In
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => {
              setMode('signup');
              setError(null);
            }}
            style={[
              styles.toggleItem,
              {
                backgroundColor: !isSignIn ? colors.selectedBg : colors.inputBg,
                borderColor: !isSignIn ? colors.selectedBg : colors.border,
              },
            ]}
          >
            <Text style={[styles.toggleText, { color: !isSignIn ? colors.selectedText : colors.text }]}>
              Create Account
            </Text>
          </TouchableOpacity>
        </View>

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.label, { color: colors.muted }]}>Email</Text>
          <TextInput
            value={email}
            onChangeText={(value) => {
              setEmail(value);
              if (error) setError(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            textContentType="emailAddress"
            autoComplete="email"
            placeholder="you@campus.edu"
            placeholderTextColor={colors.hint}
            editable={!submitting}
            style={[
              styles.input,
              {
                color: colors.text,
                backgroundColor: colors.inputBg,
                borderColor: error ? colors.error : colors.border,
              },
            ]}
          />

          <Text style={[styles.label, { color: colors.muted }]}>Password</Text>
          <TextInput
            value={password}
            onChangeText={(value) => {
              setPassword(value);
              if (error) setError(null);
            }}
            secureTextEntry
            textContentType={isSignIn ? 'password' : 'newPassword'}
            autoComplete={isSignIn ? 'password' : 'new-password'}
            placeholder="At least 6 characters"
            placeholderTextColor={colors.hint}
            editable={!submitting}
            style={[
              styles.input,
              {
                color: colors.text,
                backgroundColor: colors.inputBg,
                borderColor: error ? colors.error : colors.border,
              },
            ]}
          />

          {error ? <Text style={[styles.error, { color: colors.error }]}>{error}</Text> : null}

          <TouchableOpacity
            onPress={handleSubmit}
            disabled={submitting}
            activeOpacity={0.85}
            style={[
              styles.button,
              { backgroundColor: colors.buttonBg },
              submitting && styles.disabled,
            ]}
          >
            {submitting ? (
              <ActivityIndicator color={colors.buttonText} />
            ) : (
              <Text style={[styles.buttonText, { color: colors.buttonText }]}>
                {isSignIn ? 'Sign In' : 'Create Account'}
              </Text>
            )}
          </TouchableOpacity>
        </View>

        {__DEV__ ? (
          <TouchableOpacity
            onPress={handleDevBypass}
            disabled={submitting}
            activeOpacity={0.85}
            style={[
              styles.devButton,
              { backgroundColor: colors.infoSoft, borderColor: colors.info },
              submitting && styles.disabled,
            ]}
          >
            <Ionicons name="flask-outline" size={16} color={colors.info} />
            <Text style={[styles.devButtonText, { color: colors.info }]}>
              Continue as {DEV_TEST_EMAIL}
            </Text>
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
    paddingHorizontal: 20,
  },
  mark: {
    width: 56,
    height: 56,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 18,
  },
  eyebrow: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    marginBottom: 8,
  },
  title: {
    fontSize: 30,
    fontWeight: '700',
    letterSpacing: -0.6,
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 20,
  },
  toggle: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 18,
  },
  toggleItem: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
  },
  toggleText: {
    fontSize: 13,
    fontWeight: '700',
  },
  card: {
    padding: 18,
    borderRadius: 16,
    borderWidth: 1,
  },
  label: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginBottom: 8,
  },
  input: {
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 13,
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 14,
  },
  error: {
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
    marginBottom: 12,
  },
  button: {
    minHeight: 52,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  buttonText: {
    fontSize: 16,
    fontWeight: '700',
  },
  disabled: {
    opacity: 0.5,
  },
  devButton: {
    marginTop: 18,
    minHeight: 48,
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  devButtonText: {
    fontSize: 14,
    fontWeight: '700',
  },
});
