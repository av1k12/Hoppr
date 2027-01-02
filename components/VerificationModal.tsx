import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { MOTION } from '@/constants/motion';
import { playSuccessSound } from '@/lib/audio';
import { supabase } from '@/lib/supabase';
import { Profile } from '@/types/database';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Dimensions,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  type TextInputInstance,
  TouchableOpacity,
  View,
} from 'react-native';
import { Text, TextInput } from '@/components/AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const EDU_EMAIL = /^[^\s@]+@[^\s@]+\.edu$/i;
const SHEET_SLIDE_DISTANCE = Math.min(Dimensions.get('window').height * 0.55, 520);

type VerificationModalProps = {
  visible: boolean;
  initialEmail?: string | null;
  onClose: () => void;
  onVerified?: (profile: Profile) => void;
};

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

export default function VerificationModal({
  visible,
  initialEmail,
  onClose,
  onVerified,
}: VerificationModalProps) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();

  const [presented, setPresented] = useState(visible);
  const [campusEmail, setCampusEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  /** Peak-End: the last onboarding screen feels like a win — a success
   *  state shows first, then the sheet closes on its own. */
  const [verified, setVerified] = useState(false);
  const verifiedProfileRef = useRef<Profile | null>(null);
  const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const backdropOpacity = useRef(new Animated.Value(0)).current;
  const sheetY = useRef(new Animated.Value(SHEET_SLIDE_DISTANCE)).current;
  const closingRef = useRef(false);
  const codeInputRef = useRef<TextInputInstance>(null);
  const verifyInFlightRef = useRef(false);

  useEffect(() => {
    if (!visible) return;
    const seed = initialEmail && EDU_EMAIL.test(initialEmail) ? initialEmail : '';
    setCampusEmail(seed);
    setCode('');
    setCodeSent(false);
    setEmailError(null);
    setCodeError(null);
    setSending(false);
    setSubmitting(false);
    setVerified(false);
    verifiedProfileRef.current = null;
    if (successTimerRef.current) {
      clearTimeout(successTimerRef.current);
      successTimerRef.current = null;
    }
  }, [visible, initialEmail]);

  useEffect(() => {
    if (visible) {
      closingRef.current = false;
      setPresented(true);
      backdropOpacity.setValue(0);
      sheetY.setValue(SHEET_SLIDE_DISTANCE);
      Animated.parallel([
        Animated.timing(backdropOpacity, {
          toValue: 1,
          duration: 200,
          easing: MOTION.easeOut,
          useNativeDriver: true,
        }),
        Animated.timing(sheetY, {
          toValue: 0,
          duration: MOTION.durationIn,
          easing: MOTION.easeOut,
          useNativeDriver: true,
        }),
      ]).start();
      return;
    }

    if (!presented || closingRef.current) return;

    closingRef.current = true;
    Animated.parallel([
      Animated.timing(backdropOpacity, {
        toValue: 0,
        duration: MOTION.durationOut,
        easing: MOTION.easeOut,
        useNativeDriver: true,
      }),
      Animated.timing(sheetY, {
        toValue: SHEET_SLIDE_DISTANCE,
        duration: MOTION.durationOut,
        easing: MOTION.easeOut,
        useNativeDriver: true,
      }),
    ]).start(({ finished }) => {
      if (finished) {
        setPresented(false);
        closingRef.current = false;
      }
    });
  }, [visible, presented, backdropOpacity, sheetY]);

  function requestClose() {
    if (closingRef.current) return;
    if (successTimerRef.current) {
      clearTimeout(successTimerRef.current);
      successTimerRef.current = null;
    }
    onClose();
  }

  /** Finish verification from the success state: hand the profile up, then
   *  close. Used by the auto-close timer and the "Start ordering" button. */
  function finishVerified() {
    const profile = verifiedProfileRef.current;
    if (profile) onVerified?.(profile);
    requestClose();
  }

  function isSuccessPayload(data: unknown): boolean {
    if (!data || typeof data !== 'object') return false;
    if ('error' in data && (data as { error?: unknown }).error) return false;
    if ('success' in data) return (data as { success?: unknown }).success === true;
    return true;
  }

  async function handleSendCode() {
    const email = campusEmail.trim().toLowerCase();
    if (!EDU_EMAIL.test(email)) {
      setEmailError('Use your university email ending in .edu.');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }

    setSending(true);
    setEmailError(null);
    setCode('');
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

      setCodeSent(true);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setTimeout(() => codeInputRef.current?.focus(), 80);
    } catch (err: unknown) {
      const message =
        err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
          ? err.message
          : 'Failed to send the campus code. Try again.';
      setEmailError(message);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      setSending(false);
    }
  }

  async function verifyWithCode(nextCode: string) {
    const email = campusEmail.trim().toLowerCase();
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
      verifiedProfileRef.current = profile;
      setVerified(true);
      successTimerRef.current = setTimeout(finishVerified, 1400);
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

  async function handleVerify() {
    await verifyWithCode(code.trim());
  }

  return (
    <Modal
      visible={presented}
      transparent
      animationType="none"
      onRequestClose={requestClose}
    >
      <View style={styles.root}>
        <Animated.View
          style={[styles.backdropLayer, { opacity: backdropOpacity }]}
          pointerEvents="auto"
        >
          <Pressable style={styles.backdropFill} onPress={requestClose} />
        </Animated.View>

        <KeyboardAvoidingView
          style={styles.sheetRoot}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          pointerEvents="box-none"
        >
          <Animated.View
            style={[
              styles.sheet,
              {
                backgroundColor: colors.card,
                borderColor: colors.border,
                paddingBottom: insets.bottom + 16,
                transform: [{ translateY: sheetY }],
              },
            ]}
          >
            <View style={[styles.sheetHandle, { backgroundColor: colors.track }]} />
            {!verified ? (
              <Text style={[styles.stepEyebrow, { color: colors.accent }]}>
                STEP {codeSent ? 2 : 1} OF 2
              </Text>
            ) : null}
            <View style={styles.sheetHeader}>
              <Text style={[styles.sheetTitle, { color: colors.text }]}>
                {verified ? "You're verified!" : 'Campus verification'}
              </Text>
              <TouchableOpacity onPress={requestClose} hitSlop={12} activeOpacity={0.8}>
                <Ionicons name="close" size={22} color={colors.muted} />
              </TouchableOpacity>
            </View>
            {verified ? (
              <View style={styles.successWrap}>
                <View style={[styles.successBadge, { backgroundColor: colors.successSoft }]}>
                  <Ionicons name="checkmark" size={44} color={colors.success} />
                </View>
                <Text style={[styles.successTitle, { color: colors.text }]}>
                  Welcome to Hoppr
                </Text>
                <Text style={[styles.lead, styles.successLead, { color: colors.muted }]}>
                  Your campus email is verified. You can order food and deliver on campus now.
                </Text>
                <TouchableOpacity
                  onPress={finishVerified}
                  activeOpacity={0.85}
                  style={[styles.button, { backgroundColor: colors.buttonBg }]}
                >
                  <Text style={[styles.buttonText, { color: colors.buttonText }]}>
                    Start ordering
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              <>
            <Text style={[styles.lead, { color: colors.muted }]}>
              Students share dorms, dining halls, and late-night routes. Verifying a .edu address
              keeps Hoppr limited to campus and builds trust before anyone carries a drop.
            </Text>

            <Text style={[styles.fieldLabel, { color: colors.muted }]}>University email</Text>
            <TextInput
              value={campusEmail}
              onChangeText={(value) => {
                setCampusEmail(value);
                if (emailError) setEmailError(null);
              }}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              placeholder="you@university.edu"
              placeholderTextColor={colors.hint}
              editable={!sending && !submitting}
              style={[
                styles.input,
                {
                  color: colors.text,
                  backgroundColor: colors.inputBg,
                  borderColor: emailError ? colors.error : colors.border,
                },
              ]}
            />
            {emailError ? (
              <Text style={[styles.errorText, { color: colors.error }]}>{emailError}</Text>
            ) : (
              <Text style={[styles.hint, { color: colors.hint }]}>
                Must end in .edu. We’ll email a 4-digit campus code that expires in 10 minutes.
              </Text>
            )}

            {!codeSent ? (
              <TouchableOpacity
                onPress={handleSendCode}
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
                  <Text style={[styles.buttonText, { color: colors.buttonText }]}>Send Code</Text>
                )}
              </TouchableOpacity>
            ) : (
              <>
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
                  onPress={handleVerify}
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
                    <Text style={[styles.buttonText, { color: colors.buttonText }]}>
                      Verify Campus ID
                    </Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={handleSendCode}
                  disabled={sending || submitting}
                  activeOpacity={0.8}
                  style={styles.resendLink}
                >
                  <Text style={[styles.resendText, { color: colors.accent }]}>
                    {sending ? 'Sending…' : 'Resend code'}
                  </Text>
                </TouchableOpacity>
              </>
            )}
              </>
            )}
          </Animated.View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  backdropLayer: {
    ...StyleSheet.absoluteFill,
  },
  backdropFill: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
  },
  sheetRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: 20,
    paddingTop: 10,
  },
  sheetHandle: {
    alignSelf: 'center',
    width: 40,
    height: 5,
    borderRadius: 999,
    marginBottom: 14,
  },
  stepEyebrow: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    marginBottom: 6,
  },
  successWrap: {
    alignItems: 'center',
    paddingTop: 8,
    paddingBottom: 8,
  },
  successBadge: {
    width: 88,
    height: 88,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  successTitle: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.4,
    marginBottom: 8,
    textAlign: 'center',
  },
  successLead: {
    textAlign: 'center',
    marginBottom: 20,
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
