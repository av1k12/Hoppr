import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { playSuccessSound } from '@/lib/audio';
import { supabase } from '@/lib/supabase';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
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

export type SafetyRole = 'courier' | 'requester';

const REQUESTER_REASONS = [
  'Courier is unresponsive',
  'Food is cold or damaged',
  'Order never arrived',
] as const;

const COURIER_REASONS = [
  'Orderer unresponsive',
  'Unsafe behavior',
  'Wrong item/restaurant',
  'Other',
] as const;

const ORDERER_UNRESPONSIVE = 'Orderer unresponsive';

const SAFETY_REMINDERS = [
  'Meet in a public dorm lobby or dining entrance.',
  'Verify the 4-digit pickup code before handing anything over.',
  'Do not enter private rooms or follow anyone off the posted drop.',
];

const DROP_PHOTO_BUCKETS = ['deliveries', 'receipts', 'dropoff-photos'] as const;

type SafetySheetModalProps = {
  visible: boolean;
  role: SafetyRole;
  orderId?: string | null;
  onClose: () => void;
  onDeliveryCompleted?: () => void;
};

async function callNumber(tel: string) {
  const url = `tel:${tel}`;
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert('Unable to place call', `Call ${tel} from your phone.`);
  }
}

function isMissingBucketError(error: { message?: string } | null) {
  const message = (error?.message ?? '').toLowerCase();
  return message.includes('bucket') && (message.includes('not found') || message.includes('does not exist'));
}

function isMissingColumnError(error: { message?: string; code?: string } | null) {
  const message = (error?.message ?? '').toLowerCase();
  return (
    Boolean(error?.code === 'PGRST204' || error?.code === '42703') ||
    message.includes('dropoff_photo_url') ||
    message.includes('schema cache') ||
    message.includes('could not find the')
  );
}

export default function SafetySheetModal({
  visible,
  role,
  orderId,
  onClose,
  onDeliveryCompleted,
}: SafetySheetModalProps) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();
  const isCourier = role === 'courier';
  const reasons = isCourier ? COURIER_REASONS : REQUESTER_REASONS;

  const [reason, setReason] = useState<string | null>(null);
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [leavingAtDoor, setLeavingAtDoor] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setReason(null);
    setDetails('');
    setSubmitting(false);
    setLeavingAtDoor(false);
  }, [visible, role]);

  const showLeaveAtDoor = isCourier && reason === ORDERER_UNRESPONSIVE;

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
      Alert.alert('Authentication', 'Sign in is required to submit a report.');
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
      Alert.alert(
        'Report submitted',
        isCourier
          ? 'Campus support will review this. Call dispatch if you need help now.'
          : 'Support will review this. You can still chat with campus staff if needed.'
      );
      onClose();
    } catch (err: any) {
      Alert.alert('Could not submit', err.message || 'Try again or call campus dispatch.');
    } finally {
      setSubmitting(false);
    }
  }

  async function uploadDropoffPhoto(activeOrderId: string, uri: string) {
    const response = await fetch(uri);
    if (!response.ok) {
      throw new Error('Could not read the dropoff photo.');
    }

    const arrayBuffer = await response.arrayBuffer();
    const fileBody = new Uint8Array(arrayBuffer);
    const path = `${activeOrderId}/dropoff_${Date.now()}.jpg`;
    let lastError: { message?: string } | null = null;

    for (const bucket of DROP_PHOTO_BUCKETS) {
      const { error: uploadError } = await supabase.storage.from(bucket).upload(path, fileBody, {
        contentType: 'image/jpeg',
        upsert: false,
      });

      if (!uploadError) {
        const { data } = supabase.storage.from(bucket).getPublicUrl(path);
        if (!data?.publicUrl) {
          throw new Error('Could not retrieve the dropoff photo URL.');
        }
        return data.publicUrl;
      }

      lastError = uploadError;
      if (!isMissingBucketError(uploadError)) {
        throw uploadError;
      }
    }

    throw lastError ?? new Error('Could not upload the dropoff photo.');
  }

  async function persistDropoffPhotoUrl(
    activeOrderId: string,
    walkerId: string,
    dropoffPhotoUrl: string
  ) {
    const { error } = await supabase
      .from('orders')
      .update({ dropoff_photo_url: dropoffPhotoUrl })
      .eq('id', activeOrderId);

    if (!error) return;
    if (!isMissingColumnError(error)) throw error;

    const { error: deliveryError } = await supabase.from('deliveries').insert({
      order_id: activeOrderId,
      walker_id: walkerId,
      dropoff_photo_url: dropoffPhotoUrl,
    });

    if (deliveryError) {
      throw new Error(
        'Saved the photo, but could not store its URL. Add dropoff_photo_url on orders or a deliveries table.'
      );
    }
  }

  async function handleLeaveAtDoor() {
    if (!orderId) {
      Alert.alert('No active order', 'Leave-at-door is only available during a live delivery.');
      return;
    }

    setLeavingAtDoor(true);
    try {
      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError || !userData?.user) {
        Alert.alert('Authentication', 'Sign in is required to leave the order at the door.');
        return;
      }

      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(
          'Camera required',
          'Photograph the food left at the dorm entrance before completing leave-at-door.'
        );
        return;
      }

      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [4, 3],
        quality: 0.8,
      });

      if (result.canceled || !result.assets[0]?.uri) return;

      const photoUrl = await uploadDropoffPhoto(orderId, result.assets[0].uri);
      await persistDropoffPhotoUrl(orderId, userData.user.id, photoUrl);

      const { data: delivered, error: orderError } = await supabase
        .from('orders')
        .update({ status: 'delivered', dropoff_photo_url: photoUrl })
        .eq('id', orderId)
        .in('status', ['arrived', 'picked_up', 'matched'])
        .select('id')
        .maybeSingle();

      if (orderError) throw orderError;
      if (!delivered) {
        // Photo may already be stored; still try status-only update if column update failed earlier.
        const { data: statusOnly, error: statusError } = await supabase
          .from('orders')
          .update({ status: 'delivered' })
          .eq('id', orderId)
          .in('status', ['arrived', 'picked_up', 'matched'])
          .select('id')
          .maybeSingle();
        if (statusError) throw statusError;
        if (!statusOnly) {
          throw new Error('Could not mark the order delivered. Refresh and try again.');
        }
      }

      await supabase.from('active_walks').update({ is_matched: true }).eq('walker_id', userData.user.id);

      if (reason) {
        await supabase.from('order_reports').insert({
          order_id: orderId,
          reporter_id: userData.user.id,
          reason: ORDERER_UNRESPONSIVE,
          details: details.trim() || 'Completed via leave-at-door with dropoff photo.',
        });
      }

      playSuccessSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert(
        'Left at door',
        'Dropoff photo saved and the order is marked delivered.'
      );
      onDeliveryCompleted?.();
      onClose();
    } catch (err: any) {
      Alert.alert('Leave at door failed', err.message || 'Try again or call campus dispatch.');
    } finally {
      setLeavingAtDoor(false);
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
            <View
              style={[
                styles.headerIcon,
                {
                  backgroundColor: isCourier ? colors.errorSoft : colors.infoSoft,
                },
              ]}
            >
              <Ionicons
                name={isCourier ? 'shield-checkmark' : 'help-buoy'}
                size={18}
                color={isCourier ? colors.error : colors.info}
              />
            </View>
            <Text style={[styles.sheetTitle, { color: colors.text }]}>
              {isCourier ? 'Safety & Dropoff Issues' : 'Help & Support'}
            </Text>
            <TouchableOpacity onPress={onClose} hitSlop={12}>
              <Ionicons name="close" size={22} color={colors.muted} />
            </TouchableOpacity>
          </View>

          <ScrollView
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.sheetBody}
          >
            {isCourier ? (
              <View
                style={[
                  styles.emergencyBanner,
                  { backgroundColor: colors.errorSoft, borderColor: colors.error },
                ]}
              >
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
                    <Text style={[styles.callButtonAltText, { color: colors.buttonText }]}>
                      Campus Police
                    </Text>
                  </TouchableOpacity>
                </View>
                <TouchableOpacity
                  onPress={() => callNumber('7654947233')}
                  activeOpacity={0.85}
                  style={[
                    styles.escortButton,
                    { borderColor: colors.border, backgroundColor: colors.card },
                  ]}
                >
                  <Ionicons name="walk-outline" size={16} color={colors.text} />
                  <Text style={[styles.escortText, { color: colors.text }]}>
                    Campus Escort Service
                  </Text>
                </TouchableOpacity>
              </View>
            ) : null}

            <Text style={[styles.sectionLabel, { color: colors.text }]}>
              {isCourier ? 'Report a dropoff issue' : 'What went wrong?'}
            </Text>
            <View style={styles.reasonWrap}>
              {reasons.map((item) => {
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
                    <Text
                      style={[
                        styles.reasonText,
                        { color: selected ? colors.selectedText : colors.text },
                      ]}
                    >
                      {item}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {showLeaveAtDoor ? (
              <>
                <Text style={[styles.leaveHint, { color: colors.muted }]}>
                  If the orderer is not responding, photograph the food at the dorm entrance and
                  leave it there. Do not call the requester.
                </Text>
                <TouchableOpacity
                  onPress={handleLeaveAtDoor}
                  disabled={leavingAtDoor}
                  activeOpacity={0.85}
                  style={[
                    styles.submitButton,
                    { backgroundColor: colors.buttonBg },
                    leavingAtDoor && styles.buttonDisabled,
                  ]}
                >
                  {leavingAtDoor ? (
                    <ActivityIndicator color={colors.buttonText} />
                  ) : (
                    <View style={styles.leaveRow}>
                      <Ionicons name="camera-outline" size={18} color={colors.buttonText} />
                      <Text style={[styles.submitText, { color: colors.buttonText }]}>
                        Leave at door
                      </Text>
                    </View>
                  )}
                </TouchableOpacity>
              </>
            ) : !isCourier ? (
              reason ? (
                <>
                  <Text style={[styles.leaveHint, { color: colors.muted }]}>
                    For this issue, contact Hoppr support directly. A support agent can help track
                    your order and follow up with your courier.
                  </Text>
                  <Text style={[styles.supportNumber, { color: colors.text }]}>513-331-4504</Text>
                  <TouchableOpacity
                    onPress={() => {
                      void Linking.openURL('tel:5133314504').catch(() => {
                        Alert.alert('Unable to place call', 'Call 513-331-4504 from your phone.');
                      });
                    }}
                    activeOpacity={0.85}
                    style={[styles.submitButton, { backgroundColor: colors.buttonBg }]}
                  >
                    <View style={styles.leaveRow}>
                      <Ionicons name="call-outline" size={18} color={colors.buttonText} />
                      <Text style={[styles.submitText, { color: colors.buttonText }]}>
                        Call 513-331-4504
                      </Text>
                    </View>
                  </TouchableOpacity>
                </>
              ) : (
                <Text style={[styles.leaveHint, { color: colors.muted }]}>
                  Choose a reason above to get support options.
                </Text>
              )
            ) : (
              <>
                <TextInput
                  value={details}
                  onChangeText={setDetails}
                  placeholder="Optional details for campus support"
                  placeholderTextColor={colors.hint}
                  multiline
                  maxLength={400}
                  style={[
                    styles.details,
                    {
                      color: colors.text,
                      backgroundColor: colors.inputBg,
                      borderColor: colors.border,
                    },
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
                    <Text style={[styles.submitText, { color: colors.buttonText }]}>
                      Submit Report
                    </Text>
                  )}
                </TouchableOpacity>
              </>
            )}

            {isCourier ? (
              <>
                <Text style={[styles.sectionLabel, styles.remindersLabel, { color: colors.text }]}>
                  Safety reminders
                </Text>
                {SAFETY_REMINDERS.map((item) => (
                  <View key={item} style={styles.reminderRow}>
                    <Ionicons name="checkmark-circle" size={16} color={colors.success} />
                    <Text style={[styles.reminderText, { color: colors.muted }]}>{item}</Text>
                  </View>
                ))}
              </>
            ) : null}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function SafetyHeaderButton({
  onPress,
  variant = 'safety',
}: {
  onPress: () => void;
  variant?: 'safety' | 'help';
}) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const isHelp = variant === 'help';

  return (
    <TouchableOpacity
      onPress={onPress}
      hitSlop={8}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityLabel={isHelp ? 'Open help and support' : 'Open campus safety and support'}
      style={[
        styles.safetyIcon,
        {
          backgroundColor: isHelp ? colors.infoSoft : colors.errorSoft,
          borderColor: isHelp ? colors.info : colors.error,
        },
      ]}
    >
      <Ionicons
        name={isHelp ? 'help-buoy-outline' : 'shield-outline'}
        size={15}
        color={isHelp ? colors.info : colors.error}
      />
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
  leaveHint: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 12,
  },
  leaveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  supportNumber: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: 0.4,
    textAlign: 'center',
    marginBottom: 12,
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
    letterSpacing: 0,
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
