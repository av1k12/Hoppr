import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { supabase } from '@/lib/supabase';
import { useAppStore } from '@/stores/app';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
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

const EDU_EMAIL = /^[^\s@]+@[^\s@]+\.edu$/i;

function functionErrorMessage(error: unknown, data: unknown, fallback: string): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const message = (data as { error?: unknown }).error;
    if (typeof message === 'string' && message.trim()) return message;
  }
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return fallback;
}

function isSuccessPayload(data: unknown) {
  if (data == null) return false;
  if (typeof data !== 'object') return false;
  if ('error' in data && (data as { error?: unknown }).error) return false;
  if ('success' in data) return (data as { success?: unknown }).success === true;
  return true;
}

export default function ForgotPasswordScreen() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();
  const setPasswordResetActive = useAppStore((state) => state.setPasswordResetActive);

  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [focused, setFocused] = useState(false);

  async function handleSend() {
    const nextEmail = email.trim().toLowerCase();
    if (!EDU_EMAIL.test(nextEmail)) {
      setEmailError('Enter a valid .edu email address.');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }

    setSending(true);
    setEmailError(null);
    try {
      setPasswordResetActive(true);
      const { data, error } = await supabase.functions.invoke('send-password-reset-code', {
        body: { email: nextEmail },
      });
      if (error || !isSuccessPayload(data)) {
        throw new Error(
          functionErrorMessage(error, data, 'Could not send a reset code. Try again.')
        );
      }

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.push({ pathname: '/verify-reset', params: { email: nextEmail } });
      Alert.alert('Check your email', 'We sent a 4-digit reset code to your .edu inbox.');
    } catch (err: unknown) {
      setPasswordResetActive(false);
      const message =
        err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
          ? err.message
          : 'Could not send a reset code. Try again.';
      setEmailError(message);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      setSending(false);
    }
  }

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { backgroundColor: colors.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: insets.top + 24,
            paddingBottom: Math.max(insets.bottom, 16) + 16,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <TouchableOpacity
          onPress={() => {
            setPasswordResetActive(false);
            router.replace('/login');
          }}
          hitSlop={12}
          style={styles.backBtn}
        >
          <Ionicons name="chevron-back" size={22} color={colors.text} />
          <Text style={[styles.backText, { color: colors.text }]}>Back</Text>
        </TouchableOpacity>

        <Text style={[styles.title, { color: colors.text }]}>Forgot Password</Text>
        <Text style={[styles.lead, { color: colors.muted }]}>
          Enter your .edu email to receive a 4-digit reset code.
        </Text>

        <Text style={[styles.fieldLabel, { color: colors.muted }]}>University email</Text>
        <TextInput
          value={email}
          onChangeText={(value) => {
            setEmail(value);
            if (emailError) setEmailError(null);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          textContentType="emailAddress"
          autoComplete="email"
          placeholder="you@purdue.edu"
          placeholderTextColor={colors.hint}
          editable={!sending}
          style={[
            styles.input,
            {
              color: colors.text,
              backgroundColor: colors.inputBg,
              borderColor: emailError ? colors.error : focused ? colors.accent : colors.border,
            },
          ]}
        />
        {emailError ? (
          <Text style={[styles.errorText, { color: colors.error }]}>{emailError}</Text>
        ) : (
          <Text style={[styles.hint, { color: colors.hint }]}>
            Must end in .edu. We’ll email a 4-digit code that expires in 10 minutes.
          </Text>
        )}

        <TouchableOpacity
          onPress={handleSend}
          disabled={sending}
          activeOpacity={0.85}
          style={[
            styles.button,
            { backgroundColor: colors.buttonBg },
            sending && styles.buttonDisabled,
          ]}
        >
          {sending ? (
            <ActivityIndicator color={colors.buttonText} />
          ) : (
            <Text style={[styles.buttonText, { color: colors.buttonText }]}>Send Reset Code</Text>
          )}
        </TouchableOpacity>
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
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    alignSelf: 'flex-start',
    marginBottom: 28,
  },
  backText: {
    fontSize: 16,
    fontWeight: '600',
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.4,
    marginBottom: 8,
  },
  lead: {
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 28,
  },
  fieldLabel: {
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
    marginBottom: 8,
    letterSpacing: 0,
  },
  hint: {
    fontSize: 13,
    marginBottom: 16,
  },
  errorText: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 16,
  },
  button: {
    width: '100%',
    paddingVertical: 16,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 54,
    marginTop: 4,
  },
  buttonDisabled: {
    opacity: 0.42,
  },
  buttonText: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
});
