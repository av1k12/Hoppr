import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { playSuccessSound } from '@/lib/audio';
import { supabase } from '@/lib/supabase';
import { useAppStore } from '@/stores/app';
import { Profile } from '@/types/database';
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
  type TextInputInstance,
  TouchableOpacity,
  View,
} from 'react-native';
import { Text, TextInput } from '@/components/AppText';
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

export default function VerifyScreen() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ email?: string | string[] }>();
  const setPendingCampusVerify = useAppStore((state) => state.setPendingCampusVerify);

  const rawEmail = Array.isArray(params.email) ? params.email[0] : params.email;
  const email = (rawEmail ?? '').trim().toLowerCase();

  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sending, setSending] = useState(false);
  const codeInputRef = useRef<TextInputInstance>(null);
  const verifyInFlightRef = useRef(false);

  useEffect(() => {
    setPendingCampusVerify(true);
    if (!email || !EDU_EMAIL.test(email)) {
      setPendingCampusVerify(false);
      router.replace('/login');
    }
  }, [email, setPendingCampusVerify]);

  async function handleResend() {
    if (!email) return;
    setSending(true);
    setCodeError(null);
    try {
      const { data, error } = await supabase.functions.invoke('send-campus-code', {
        body: { email },
      });
      if (error || !isSuccessPayload(data)) {
        throw new Error(
          functionErrorMessage(error, data, 'Failed to send the campus code. Try again.')
        );
      }
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setTimeout(() => codeInputRef.current?.focus(), 80);
    } catch (err: unknown) {
      const message =
        err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
          ? err.message
          : 'Failed to send the campus code. Try again.';
      setCodeError(message);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      setSending(false);
    }
  }

  async function verifyWithCode(nextCode: string) {
    if (!/^\d{4}$/.test(nextCode)) {
      setCodeError('Enter the 4-digit code from your email.');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }
    if (verifyInFlightRef.current) return;

    verifyInFlightRef.current = true;
    setSubmitting(true);
    setCodeError(null);

    try {
      const { data, error } = await supabase.functions.invoke('verify-campus-code', {
        body: { email, code: nextCode },
      });

      if (error || !isSuccessPayload(data)) {
        throw new Error(functionErrorMessage(error, data, 'Incorrect or expired code.'));
      }

      const profile =
        data && typeof data === 'object' && 'profile' in data
          ? ((data as { profile?: Profile }).profile ?? null)
          : null;
      if (!profile) {
        throw new Error('Verification succeeded but no profile was returned.');
      }

      playSuccessSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setPendingCampusVerify(false);
      router.replace('/(tabs)');
    } catch {
      setCodeError('Incorrect or expired code.');
      Alert.alert(
        'Incorrect Code',
        'The code you entered is incorrect or has expired. Please try again.'
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      verifyInFlightRef.current = false;
      setSubmitting(false);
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
            setPendingCampusVerify(false);
            router.replace('/login');
          }}
          hitSlop={12}
          style={styles.backBtn}
        >
          <Ionicons name="chevron-back" size={22} color={colors.text} />
          <Text style={[styles.backText, { color: colors.text }]}>Back</Text>
        </TouchableOpacity>

        <View style={styles.sheetHeader}>
          <Text style={[styles.sheetTitle, { color: colors.text }]}>Campus verification</Text>
        </View>
        <Text style={[styles.lead, { color: colors.muted }]}>
          Enter the 4-digit code sent to {email || 'your .edu email'}.
        </Text>

        <Text style={[styles.fieldLabel, { color: colors.muted }]}>Verification code</Text>
        <TextInput
          ref={codeInputRef}
          value={code}
          onChangeText={(value) => {
            const digits = value.replace(/[^0-9]/g, '').slice(0, 4);
            setCode(digits);
            if (codeError) setCodeError(null);
            if (digits.length === 4) {
              void verifyWithCode(digits);
            }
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

        <TouchableOpacity
          onPress={() => void verifyWithCode(code)}
          disabled={submitting || code.length !== 4}
          activeOpacity={0.85}
          style={[
            styles.button,
            { backgroundColor: colors.buttonBg },
            (submitting || code.length !== 4) && styles.buttonDisabled,
          ]}
        >
          {submitting ? (
            <ActivityIndicator color={colors.buttonText} />
          ) : (
            <Text style={[styles.buttonText, { color: colors.buttonText }]}>Verify Campus ID</Text>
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
