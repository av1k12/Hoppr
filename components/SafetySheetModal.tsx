import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { SHEET_SPRING } from '@/constants/motion';
import { TAB_BAR_HEIGHT } from '@/constants/tabBar';
import { playSuccessSound } from '@/lib/audio';
import { edgeFunctionErrorMessage } from '@/lib/edgeFunctions';
import { notifyOtherPartyOfReport } from '@/lib/orderNotifications';
import { supabase } from '@/lib/supabase';
import BottomSheet, {
  BottomSheetBackdrop,
  BottomSheetScrollView,
  BottomSheetTextInput,
  type BottomSheetBackdropProps,
  type BottomSheetBackgroundProps,
} from '@gorhom/bottom-sheet';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Text } from '@/components/AppText';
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
  const bottomSheetRef = useRef<BottomSheet>(null);
  const snapPoints = useMemo(() => ['85%', '95%'], []);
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

  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        disappearsOnIndex={-1}
        appearsOnIndex={0}
        pressBehavior="close"
      />
    ),
    []
  );

  function requestClose() {
    bottomSheetRef.current?.close();
  }

  // Frosted glass, same treatment as the Deliver route sheet.
  const renderBackground = useCallback(
    ({ style }: BottomSheetBackgroundProps) => (
      <BlurView intensity={80} tint="light" style={[style, styles.background]} />
    ),
    [],
  );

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

      // The report itself is write-only (no SELECT policy by design), so
      // nothing would ever happen with it unless someone is told: the
      // order is flagged for support review by a DB trigger, and the
      // other party gets a push here. No auto-refund on reports.
      void notifyOtherPartyOfReport(orderId, reason);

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

      // complete-delivery only completes from 'arrived'. If the order is
      // still 'picked_up', mark arrival first — the walker is at the door
      // by definition here. From 'matched' the order has not been picked
      // up yet, so there is nothing to leave at the door.
      const { data: orderRow, error: orderError } = await supabase
        .from('orders')
        .select('status')
        .eq('id', orderId)
        .maybeSingle();
      if (orderError) throw orderError;
      if (!orderRow) {
        Alert.alert('No active order', 'Could not load this order. Refresh and try again.');
        return;
      }
      const orderStatus = String((orderRow as { status?: string }).status ?? '');
      if (orderStatus === 'matched') {
        Alert.alert('Pick up first', 'Pick up the order before leaving it at the door.');
        return;
      }
      if (orderStatus === 'picked_up') {
        const { error: arriveError } = await supabase
          .from('orders')
          .update({ status: 'arrived' })
          .eq('id', orderId)
          .eq('status', 'picked_up');
        if (arriveError) throw arriveError;
      } else if (orderStatus !== 'arrived') {
        Alert.alert('Leave at door unavailable', `This order is ${orderStatus}.`);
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

      // Leave-at-door completes the delivery through the complete-delivery
      // Edge Function (unattended mode, photo proof required). A direct
      // client UPDATE to delivered is rejected by the status trigger.
      const { error: completeError } = await supabase.functions.invoke(
        'complete-delivery',
        {
          body: {
            order_id: orderId,
            unattended: true,
            dropoff_photo_url: photoUrl,
          },
        }
      );
      if (completeError) {
        const serverMessage = await edgeFunctionErrorMessage(completeError);
        throw new Error(serverMessage ?? 'Could not mark the order delivered. Refresh and try again.');
      }

      await supabase.from('active_walks').update({ is_matched: true }).eq('walker_id', userData.user.id);

      if (reason) {
        await supabase.from('order_reports').insert({
          order_id: orderId,
          reporter_id: userData.user.id,
          reason: ORDERER_UNRESPONSIVE,
          details: details.trim() || 'Completed via leave-at-door with dropoff photo.',
        });
        void notifyOtherPartyOfReport(orderId, ORDERER_UNRESPONSIVE);
      }

      playSuccessSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert(
        'Left at door',
        'The drop-off photo was saved. The customer can see where the bag was left.'
      );
      onDeliveryCompleted?.();
      onClose();
    } catch (err: any) {
      Alert.alert('Leave at door failed', err.message || 'Try again or call campus dispatch.');
    } finally {
      setLeavingAtDoor(false);
    }
  }

  if (!visible) return null;

  return (
    <View style={styles.sheetHost} pointerEvents="box-none">
      <BottomSheet
        ref={bottomSheetRef}
        index={0}
        snapPoints={snapPoints}
        animationConfigs={SHEET_SPRING}
        enablePanDownToClose
        bottomInset={TAB_BAR_HEIGHT + insets.bottom}
        keyboardBehavior="interactive"
        onClose={onClose}
        backdropComponent={renderBackdrop}
        handleIndicatorStyle={[styles.sheetHandle, { backgroundColor: colors.track }]}
        backgroundComponent={renderBackground}
      >
        <BottomSheetScrollView
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[styles.sheetBody, { paddingBottom: insets.bottom + 24 }]}
        >
          <View style={styles.sheetHeader}>
            <View
              style={[
                styles.headerIcon,
                {
                  backgroundColor: isCourier ? colors.error : colors.accentSoft,
                },
              ]}
            >
              <Ionicons
                name={isCourier ? 'shield-checkmark' : 'help-buoy'}
                size={18}
                color={isCourier ? '#FFFFFF' : colors.accent}
              />
            </View>
            <Text style={[styles.sheetTitle, { color: colors.text }]} numberOfLines={2}>
              {isCourier ? 'Safety' : 'Help'}
            </Text>
            <TouchableOpacity onPress={requestClose} hitSlop={12} activeOpacity={0.7}>
              <Ionicons name="close" size={22} color={colors.muted} />
            </TouchableOpacity>
          </View>
            {isCourier ? (
              <View style={[styles.emergencyBanner, { backgroundColor: colors.inputBg, borderColor: colors.border }]}>
                <Text style={[styles.emergencyLabel, { color: colors.error }]}>Emergency</Text>
                <Text style={[styles.emergencyCopy, { color: colors.text }]}>
                  If you feel unsafe, leave the drop and call campus resources immediately.
                </Text>
                <View style={styles.callRow}>
                  <TouchableOpacity
                    onPress={() => callNumber('911')}
                    activeOpacity={0.85}
                    style={[
                      styles.callButton,
                      {
                        backgroundColor: colors.error,
                        shadowColor: colors.error,
                        shadowOpacity: 0.3,
                        shadowRadius: 8,
                        shadowOffset: { width: 0, height: 3 },
                        elevation: 3,
                      },
                    ]}
                  >
                    <Ionicons name="call" size={16} color="#FFFFFF" />
                    <Text style={styles.callButtonText}>911</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => callNumber('7654948221')}
                    activeOpacity={0.85}
                    style={[
                      styles.callButton,
                      {
                        backgroundColor: colors.buttonBg,
                        shadowColor: colors.shadowAccent,
                        shadowOpacity: 0.35,
                        shadowRadius: 8,
                        shadowOffset: { width: 0, height: 3 },
                        elevation: 3,
                      },
                    ]}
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
                  style={[styles.escortButton, { borderColor: colors.border }]}
                >
                  <Ionicons name="walk-outline" size={16} color={colors.hint} />
                  <Text style={[styles.escortText, { color: colors.hint }]}>Campus Escort</Text>
                </TouchableOpacity>
              </View>
            ) : null}

            <Text style={[styles.sectionLabel, { color: colors.text }]}>
              {isCourier ? 'Report issue' : 'What happened?'}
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
                      selected ? styles.reasonPillSelected : styles.reasonPillIdle,
                      selected
                        ? { backgroundColor: colors.selectedBg }
                        : { backgroundColor: colors.inputBg, borderColor: colors.inputBg },
                    ]}
                  >
                    <Text
                      style={[
                        styles.reasonText,
                        { color: selected ? colors.selectedText : colors.muted },
                      ]}
                    >
                      {item}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {showLeaveAtDoor ? (
              <View style={[styles.leaveAtDoorBox, { backgroundColor: colors.card }]}>
                <Text style={[styles.leaveHint, { color: colors.hint }]}>
                  If the orderer is not responding, photograph the food at the dorm entrance and
                  leave it there. Do not call the requester.
                </Text>
                <TouchableOpacity
                  onPress={handleLeaveAtDoor}
                  disabled={leavingAtDoor}
                  activeOpacity={0.85}
                  style={[
                    styles.submitButton,
                    {
                      backgroundColor: colors.buttonBg,
                      shadowColor: colors.shadowAccent,
                      shadowOpacity: 0.35,
                      shadowRadius: 8,
                      shadowOffset: { width: 0, height: 3 },
                      elevation: 3,
                    },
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
              </View>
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
                    style={[
                      styles.submitButton,
                      {
                        backgroundColor: colors.buttonBg,
                        shadowColor: colors.shadowAccent,
                        shadowOpacity: 0.35,
                        shadowRadius: 8,
                        shadowOffset: { width: 0, height: 3 },
                        elevation: 3,
                      },
                    ]}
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
                <BottomSheetTextInput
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
                    {
                      backgroundColor: colors.buttonBg,
                      shadowColor: colors.shadowAccent,
                      shadowOpacity: 0.35,
                      shadowRadius: 8,
                      shadowOffset: { width: 0, height: 3 },
                      elevation: 3,
                    },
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
                <Text style={[styles.sectionLabel, styles.remindersLabel, { color: colors.hint }]}>
                  Safety reminders
                </Text>
                {SAFETY_REMINDERS.map((item) => (
                  <View key={item} style={styles.reminderRow}>
                    <Text style={[styles.reminderBullet, { color: colors.muted }]}>{'\u2022'}</Text>
                    <Text style={[styles.reminderText, { color: colors.muted }]}>{item}</Text>
                  </View>
                ))}
              </>
            ) : null}
        </BottomSheetScrollView>
      </BottomSheet>
    </View>
  );
}

export function SafetyHeaderButton({
  onPress,
  variant = 'safety',
  size = 32,
}: {
  onPress: () => void;
  variant?: 'safety' | 'help';
  size?: number;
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
          width: size,
          height: size,
          backgroundColor: isHelp ? colors.infoSoft : colors.error,
          borderColor: isHelp ? colors.info : colors.error,
        },
        isHelp ? null : styles.safetyIconSolid,
      ]}
    >
      <Ionicons
        name={isHelp ? 'help-buoy-outline' : 'shield-outline'}
        size={Math.round(size * 0.45)}
        color={isHelp ? colors.info : '#FFFFFF'}
      />
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  background: {
    backgroundColor: 'rgba(255,255,255,0.7)',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    overflow: 'hidden',
  },
  sheetHost: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 40,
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
    paddingHorizontal: 20,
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
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    backgroundColor: '#FFFFFF',
  },
  escortText: {
    fontSize: 13,
    fontWeight: '600',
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
  reasonPillIdle: {
    borderColor: 'transparent',
  },
  reasonPillSelected: {
    borderColor: 'transparent',
  },
  reasonText: {
    fontSize: 13,
    fontWeight: '600',
  },
  leaveAtDoorBox: {
    borderRadius: 16,
    padding: 14,
    marginBottom: 4,
    gap: 12,
  },
  leaveHint: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 0,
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
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
    marginBottom: 12,
  },
  details: {
    minHeight: 88,
    borderWidth: 1,
    borderRadius: 10,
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
    borderRadius: 10,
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
    marginBottom: 8,
    fontSize: 14,
    fontWeight: '700',
  },
  reminderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 14,
  },
  reminderBullet: {
    fontSize: 16,
    marginRight: 8,
    lineHeight: 20,
  },
  reminderText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 20,
  },
  safetyIcon: {
    width: 32,
    height: 32,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  safetyIconSolid: {
    borderWidth: 0,
  },
});
