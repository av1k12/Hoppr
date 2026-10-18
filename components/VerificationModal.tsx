import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { playSuccessSound } from '@/lib/audio';
import { ensureAuthenticatedUser } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { Profile } from '@/types/database';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const TEST_CODE = '1234';
const EDU_EMAIL = /^[^\s@]+@[^\s@]+\.edu$/i;

type VerificationModalProps = {
  visible: boolean;
  initialEmail?: string | null;
  onClose: () => void;
  onVerified?: (profile: Profile) => void;
};

export default function VerificationModal({
  visible,
  initialEmail,
  onClose,
  onVerified,
}: VerificationModalProps) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();

  const [campusEmail, setCampusEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!visible) return;
    const seed = initialEmail && EDU_EMAIL.test(initialEmail) ? initialEmail : '';
    setCampusEmail(seed);
    setCode('');
    setCodeSent(false);
    setEmailError(null);
    setCodeError(null);
    setSubmitting(false);
  }, [visible, initialEmail]);

  function handleSendCode() {
    const email = campusEmail.trim().toLowerCase();
    if (!EDU_EMAIL.test(email)) {
      setEmailError('Use your university email ending in .edu.');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }

    setEmailError(null);
    setCode('');
    setCodeError(null);
    setCodeSent(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }

  async function handleVerify() {
    if (code.trim() !== TEST_CODE) {
      setCodeError('That code doesn’t match. Use 1234 for this campus preview.');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }

    setSubmitting(true);
    setCodeError(null);
    try {
      const user = await ensureAuthenticatedUser();
      const payload = {
        is_verified: true,
        student_id_verified: true,
        campus_email: campusEmail.trim().toLowerCase(),
      };

      const { data, error } = await supabase
        .from('profiles')
        .update(payload)
        .eq('id', user.id)
        .select('*')
        .maybeSingle();

      if (error) throw error;

      let nextProfile = data as Profile | null;
      if (!nextProfile) {
        const { data: upserted, error: upsertError } = await supabase
          .from('profiles')
          .upsert({
            id: user.id,
            email: user.email ?? campusEmail.trim().toLowerCase(),
            full_name: user.user_metadata?.full_name ?? 'Campus member',
            ...payload,
          })
          .select('*')
          .single();

        if (upsertError) throw upsertError;
        nextProfile = upserted as Profile;
      }

      playSuccessSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onVerified?.(nextProfile);
      onClose();
    } catch (err: any) {
      setCodeError(err.message || 'Failed to verify your campus ID.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.sheetRoot}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable style={styles.sheetBackdrop} onPress={onClose} />
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
              paddingBottom: insets.bottom + 16,
            },
          ]}
        >
          <View style={[styles.sheetHandle, { backgroundColor: colors.track }]} />
          <View style={styles.sheetHeader}>
            <Text style={[styles.sheetTitle, { color: colors.text }]}>Campus verification</Text>
            <TouchableOpacity onPress={onClose} hitSlop={12}>
              <Ionicons name="close" size={22} color={colors.muted} />
            </TouchableOpacity>
          </View>
          <Text style={[styles.lead, { color: colors.muted }]}>
            Walkers and requesters share dorms, dining halls, and late-night routes. Verifying a
            .edu address keeps Campus Corridor limited to students and builds trust before anyone
            carries a drop.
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
            placeholder="you@purdue.edu"
            placeholderTextColor={colors.hint}
            editable={!submitting}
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
              Must end in .edu. We’ll send a 4-digit campus code.
            </Text>
          )}

          {!codeSent ? (
            <TouchableOpacity
              onPress={handleSendCode}
              activeOpacity={0.85}
              style={[styles.button, { backgroundColor: colors.buttonBg }]}
            >
              <Text style={[styles.buttonText, { color: colors.buttonText }]}>Send Code</Text>
            </TouchableOpacity>
          ) : (
            <>
              <Text style={[styles.fieldLabel, { color: colors.muted }]}>Verification code</Text>
              <TextInput
                value={code}
                onChangeText={(value) => {
                  setCode(value.replace(/[^0-9]/g, '').slice(0, 4));
                  if (codeError) setCodeError(null);
                }}
                keyboardType="number-pad"
                maxLength={4}
                placeholder="1234"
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
                  Preview code is 1234. Check your campus inbox in production.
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
            </>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheetRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheetBackdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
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
});
