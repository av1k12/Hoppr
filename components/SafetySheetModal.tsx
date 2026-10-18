import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { playSuccessSound } from '@/lib/audio';
import { supabase } from '@/lib/supabase';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const REPORT_REASONS = [
  'Walker unresponsive',
  'Unsafe behavior',
  'Wrong item/restaurant',
  'Other',
] as const;

const SAFETY_REMINDERS = [
  'Meet in a public dorm lobby or dining entrance.',
  'Verify the 4-digit pickup code before handing anything over.',
  'Do not enter private rooms or follow anyone off the posted drop.',
];

type SafetySheetModalProps = {
  visible: boolean;
  orderId?: string | null;
  onClose: () => void;
};

async function callNumber(tel: string) {
  const url = `tel:${tel}`;
  const supported = await Linking.canOpenURL(url);
  if (!supported) {
    Alert.alert('Unable to place call', `Call ${tel} from your phone.`);
    return;
  }
  await Linking.openURL(url);
}

export default function SafetySheetModal({ visible, orderId, onClose }: SafetySheetModalProps) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();

  const [reason, setReason] = useState<string | null>(null);
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setReason(null);
    setDetails('');
    setSubmitting(false);
  }, [visible]);

  async function handleSubmit() {
    if (!reason) {
      Alert.alert('Choose a reason', 'Pick what best describes the issue.');
      return;
    }
    if (!orderId) {
      Alert.alert(
        'No active order',
        'Issue reports are tied to a live delivery. Use campus dispatch if you need help right now.'
      );
      return;
    }

    const { data: userData } = await supabase.auth.getUser();
    if (!userData?.user) {
      Alert.alert('Authentication', 'Sign in is required to submit a safety report.');
      return;
    }

    setSubmitting(true);
    try {
      const { error } = await supabase.from('order_reports').insert({
        order_id: orderId,
        reporter_id: userData.user.id,
        reason,
        details: details.trim() || null,
      });

      if (error) throw error;

      playSuccessSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert('Report submitted', 'Campus support will review this. Call dispatch if you need help now.');
      onClose();
    } catch (err: any) {
      Alert.alert('Could not submit', err.message || 'Try again or call campus dispatch.');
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
              maxHeight: '88%',
              paddingBottom: insets.bottom + 12,
            },
          ]}
        >
          <View style={[styles.sheetHandle, { backgroundColor: colors.track }]} />
          <View style={styles.sheetHeader}>
            <View style={[styles.headerIcon, { backgroundColor: colors.errorSoft }]}>
              <Ionicons name="shield-checkmark" size={18} color={colors.error} />
            </View>
            <Text style={[styles.sheetTitle, { color: colors.text }]}>Campus Safety & Support</Text>
            <TouchableOpacity onPress={onClose} hitSlop={12}>
              <Ionicons name="close" size={22} color={colors.muted} />
            </TouchableOpacity>
          </View>

          <ScrollView
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.sheetBody}
          >
            <View style={[styles.emergencyBanner, { backgroundColor: colors.errorSoft, borderColor: colors.error }]}>
              <Text style={[styles.emergencyLabel, { color: colors.error }]}>Emergency</Text>
              <Text style={[styles.emergencyCopy, { color: colors.text }]}>
                If you feel unsafe, leave the drop and call campus resources immediately.
              </Text>
              <View style={styles.callRow}>
                <TouchableOpacity
                  onPress={() => callNumber('911')}
                  activeOpacity={0.85}
                  style={[styles.callButton, { backgroundColor: colors.error }]}
                >
                  <Ionicons name="call" size={16} color="#FFFFFF" />
                  <Text style={styles.callButtonText}>911</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => callNumber('7654948221')}
                  activeOpacity={0.85}
                  style={[styles.callButton, { backgroundColor: colors.buttonBg }]}
                >
                  <Ionicons name="call-outline" size={16} color={colors.buttonText} />
                  <Text style={[styles.callButtonAltText, { color: colors.buttonText }]}>Campus Police</Text>
                </TouchableOpacity>
              </View>
              <TouchableOpacity
                onPress={() => callNumber('7654947233')}
                activeOpacity={0.85}
                style={[styles.escortButton, { borderColor: colors.border, backgroundColor: colors.card }]}
              >
                <Ionicons name="walk-outline" size={16} color={colors.text} />
                <Text style={[styles.escortText, { color: colors.text }]}>Campus Escort Service</Text>
              </TouchableOpacity>
            </View>

            <Text style={[styles.sectionLabel, { color: colors.text }]}>Report an issue</Text>
            <View style={styles.reasonWrap}>
              {REPORT_REASONS.map((item) => {
                const selected = reason === item;
                return (
                  <TouchableOpacity
                    key={item}
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                      setReason(item);
                    }}
                    activeOpacity={0.85}
                    style={[
                      styles.reasonPill,
                      {
                        backgroundColor: selected ? colors.selectedBg : colors.inputBg,
                        borderColor: selected ? colors.selectedBg : colors.border,
                      },
                    ]}
                  >
                    <Text style={[styles.reasonText, { color: selected ? colors.selectedText : colors.text }]}>
                      {item}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <TextInput
              value={details}
              onChangeText={setDetails}
              placeholder="Optional details for campus support"
              placeholderTextColor={colors.hint}
              multiline
              maxLength={400}
              style={[
                styles.details,
                { color: colors.text, backgroundColor: colors.inputBg, borderColor: colors.border },
              ]}
            />
            <TouchableOpacity
              onPress={handleSubmit}
              disabled={submitting}
              activeOpacity={0.85}
              style={[
                styles.submitButton,
                { backgroundColor: colors.buttonBg },
                submitting && styles.buttonDisabled,
              ]}
            >
              {submitting ? (
                <ActivityIndicator color={colors.buttonText} />
              ) : (
                <Text style={[styles.submitText, { color: colors.buttonText }]}>Submit Report</Text>
              )}
            </TouchableOpacity>

            <Text style={[styles.sectionLabel, styles.remindersLabel, { color: colors.text }]}>
              Safety reminders
            </Text>
            {SAFETY_REMINDERS.map((item) => (
              <View key={item} style={styles.reminderRow}>
                <Ionicons name="checkmark-circle" size={16} color={colors.success} />
                <Text style={[styles.reminderText, { color: colors.muted }]}>{item}</Text>
              </View>
            ))}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function SafetyHeaderButton({ onPress }: { onPress: () => void }) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];

  return (
    <TouchableOpacity
      onPress={onPress}
      hitSlop={8}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityLabel="Open campus safety and support"
      style={[styles.safetyIcon, { backgroundColor: colors.errorSoft, borderColor: colors.error }]}
    >
      <Ionicons name="shield-outline" size={15} color={colors.error} />
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  sheetRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheetBackdrop: {
    ...StyleSheet.absoluteFillObject,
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
    gap: 10,
    marginBottom: 12,
  },
  headerIcon: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetTitle: {
    flex: 1,
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  sheetBody: {
    paddingBottom: 8,
  },
  emergencyBanner: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
    marginBottom: 20,
  },
  emergencyLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginBottom: 6,
  },
  emergencyCopy: {
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 12,
  },
  callRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
  },
  callButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    borderRadius: 12,
  },
  callButtonText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  callButtonAltText: {
    fontSize: 13,
    fontWeight: '700',
  },
  escortButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 42,
    borderRadius: 12,
    borderWidth: 1,
  },
  escortText: {
    fontSize: 13,
    fontWeight: '700',
  },
  sectionLabel: {
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 10,
  },
  reasonWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 12,
  },
  reasonPill: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  reasonText: {
    fontSize: 13,
    fontWeight: '600',
  },
  details: {
    minHeight: 88,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 10,
    fontSize: 15,
    textAlignVertical: 'top',
    marginBottom: 12,
  },
  submitButton: {
    minHeight: 50,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitText: {
    fontSize: 16,
    fontWeight: '700',
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  remindersLabel: {
    marginTop: 22,
  },
  reminderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginBottom: 10,
  },
  reminderText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
  },
  safetyIcon: {
    width: 32,
    height: 32,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
