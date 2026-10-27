import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { playSuccessSound } from '@/lib/audio';
import { supabase } from '@/lib/supabase';
import { useAppStore } from '@/stores/app';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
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

export default function VerifyResetScreen() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ email?: string | string[] }>();
  const setPasswordResetActive = useAppStore((state) => state.setPasswordResetActive);

  const rawEmail = Array.isArray(params.email) ? params.email[0] : params.email;
  const email = (rawEmail ?? '').trim().toLowerCase();

  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sending, setSending] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const codeInputRef = useRef<TextInput>(null);

  useEffect(() => {
    setPasswordResetActive(true);
    if (!email || !EDU_EMAIL.test(email)) {
      router.replace('/forgot-password');
    }
  }, [email, setPasswordResetActive]);

  async function handleResend() {
    if (!email) return;
    setSending(true);
    setCodeError(null);
    try {
      const { data, error } = await supabase.functions.invoke('send-password-reset-code', {
        body: { email },
      });
      if (error || !isSuccessPayload(data)) {
        throw new Error(
          functionErrorMessage(error, data, 'Could not resend the code.')
        );
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert('Code sent', 'Check your campus inbox for a new 4-digit code.');
    } catch (err: unknown) {
      const message =
        err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
          ? err.message
          : 'Could not resend the code.';
      setCodeError(message);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      setSending(false);
    }
  }

  async function handleConfirmReset() {
    if (!email) return;

    if (code.length !== 4) {
      setCodeError('Enter the 4-digit code from your email.');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }
    if (newPassword.length < 6) {
      setPasswordError('Password must be at least 6 characters.');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }

    setSubmitting(true);
    setCodeError(null);
    setPasswordError(null);
    try {
      const { data, error } = await supabase.functions.invoke('reset-password-with-code', {
        body: { email, code, newPassword },
      });
      if (error || !isSuccessPayload(data)) {
        throw new Error(
          functionErrorMessage(
            error,
            data,
            'Could not reset your password. Check the code and try again.'
          )
        );
      }

      setPasswordResetActive(false);

      playSuccessSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert('Password updated', 'Sign in with your new password.', [
        { text: 'OK', onPress: () => router.replace('/login') },
      ]);
    } catch {
      setCodeError('Incorrect or expired code.');
      Alert.alert(
        'Incorrect Code',
        'The code you entered is incorrect or has expired. Please try again.'
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      setSubmitting(false);
    }
  }

  const canSubmit = code.length === 4 && newPassword.length >= 6 && !submitting;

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
          onPress={() => router.back()}
          hitSlop={12}
          style={styles.backBtn}
        >
          <Ionicons name="chevron-back" size={22} color={colors.text} />
          <Text style={[styles.backText, { color: colors.text }]}>Back</Text>
        </TouchableOpacity>

        <View style={styles.sheetHeader}>
          <Text style={[styles.sheetTitle, { color: colors.text }]}>Reset Password</Text>
        </View>
        <Text style={[styles.lead, { color: colors.muted }]}>
          Enter the 4-digit code sent to your .edu email.
        </Text>

        <Text style={[styles.fieldLabel, { color: colors.muted }]}>Verification code</Text>
        <TextInput
          ref={codeInputRef}
          value={code}
          onChangeText={(value) => {
            const digits = value.replace(/[^0-9]/g, '').slice(0, 4);
            setCode(digits);
            if (codeError) setCodeError(null);
          }}
          keyboardType="number-pad"
          maxLength={4}
          autoFocus
          textContentType="oneTimeCode"
          autoComplete="one-time-code"
          placeholder="••••"
          placeholderTextColor={colors.hint}
          editable={!submitting}
          style={[
            styles.input,
            styles.codeInput,
            {
              color: colors.text,
              backgroundColor: colors.inputBg,
              borderColor: codeError ? colors.error : colors.border,
            },
          ]}
        />
        {codeError ? (
          <Text style={[styles.errorText, { color: colors.error }]}>{codeError}</Text>
        ) : (
          <Text style={[styles.hint, { color: colors.hint }]}>
            Check your campus inbox for the 4-digit code.
          </Text>
        )}

        <Text style={[styles.fieldLabel, { color: colors.muted }]}>New Password</Text>
        <TextInput
          value={newPassword}
          onChangeText={(value) => {
            setNewPassword(value);
            if (passwordError) setPasswordError(null);
          }}
          onFocus={() => setPasswordFocused(true)}
          onBlur={() => setPasswordFocused(false)}
          secureTextEntry
          textContentType="newPassword"
          autoComplete="new-password"
          placeholder="At least 6 characters"
          placeholderTextColor={colors.hint}
          editable={!submitting}
          style={[
            styles.input,
            styles.passwordInput,
            {
              color: colors.text,
              backgroundColor: colors.inputBg,
              borderColor: passwordError
                ? colors.error
                : passwordFocused
                  ? colors.accent
                  : colors.border,
            },
          ]}
        />
        {passwordError ? (
          <Text style={[styles.errorText, { color: colors.error }]}>{passwordError}</Text>
        ) : (
          <Text style={[styles.hint, { color: colors.hint }]}>
            Choose a new password for your Hoppr account.
          </Text>
        )}

        <TouchableOpacity
          onPress={handleConfirmReset}
          disabled={!canSubmit}
          activeOpacity={0.85}
          style={[
            styles.button,
            { backgroundColor: colors.buttonBg },
            !canSubmit && styles.buttonDisabled,
          ]}
        >
          {submitting ? (
            <ActivityIndicator color={colors.buttonText} />
          ) : (
            <Text style={[styles.buttonText, { color: colors.buttonText }]}>Confirm & Reset</Text>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          onPress={handleResend}
          disabled={sending || submitting}
          activeOpacity={0.8}
          style={styles.resendLink}
        >
          <Text style={[styles.resendText, { color: colors.accent }]}>
            {sending ? 'Sending…' : 'Resend code'}
          </Text>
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
    marginBottom: 24,
  },
  backText: {
    fontSize: 16,
    fontWeight: '600',
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  sheetTitle: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  lead: {
    fontSize: 14,
    lineHeight: 21,
    marginBottom: 20,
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
  codeInput: {
    letterSpacing: 8,
    fontSize: 22,
    textAlign: 'center',
  },
  passwordInput: {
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
  resendLink: {
    alignItems: 'center',
    marginTop: 14,
    minHeight: 36,
    justifyContent: 'center',
  },
  resendText: {
    fontSize: 14,
    fontWeight: '600',
  },
});
