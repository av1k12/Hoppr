import SearchingRadar from '@/components/SearchingRadar';
import EnterFade from '@/components/EnterFade';
import { SHEET_SPRING } from '@/constants/motion';
import { ThemeColors } from '@/constants/Colors';
import { TAB_BAR_HEIGHT } from '@/constants/tabBar';
import { OrderStatus } from '@/types/database';
import BottomSheet, {
  BottomSheetScrollView,
  type BottomSheetBackgroundProps,
} from '@gorhom/bottom-sheet';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Image, Modal, StyleSheet, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '@/components/AppText';

/** Handle is 24px. These stop at the timeline, then at the radar label. */
const SEARCHING_SNAP_POINTS = [120, 292];
const SHEET_HANDLE_HEIGHT = 24;
const SHEET_CONTENT_PADDING_TOP = 4;
const SLIDE_TRACK_HEIGHT = 60;
const SLIDE_THUMB = 52;
const SLIDE_MARGIN = 4;

function slideLimit(track: number) {
  'worklet';
  return Math.max(0, track - SLIDE_THUMB - SLIDE_MARGIN * 2);
}

function SlideToConfirm({ onConfirm, colors }: { onConfirm: () => void; colors: ThemeColors }) {
  const onConfirmRef = useRef(onConfirm);
  onConfirmRef.current = onConfirm;
  const fired = useRef(false);
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const translateX = useSharedValue(0);
  const trackWidth = useSharedValue(0);
  const done = useSharedValue(false);
  const scale = useSharedValue(1);
  const spin = useSharedValue(0);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    return () => {
      if (confirmTimer.current) clearTimeout(confirmTimer.current);
    };
  }, []);

  const celebrate = useCallback(() => {
    if (fired.current) return;
    fired.current = true;
    setConfirmed(true);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    confirmTimer.current = setTimeout(() => {
      onConfirmRef.current();
    }, 600);
  }, []);

  const bounce = useCallback(() => {
    'worklet';
    scale.value = withSequence(
      withTiming(1.05, { duration: 140 }),
      withSpring(1, { damping: 12, stiffness: 180 })
    );
    spin.value = withTiming(360, { duration: 400 });
  }, [scale, spin]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX(8)
        .failOffsetY([-16, 16])
        .onUpdate((event) => {
          if (done.value) return;
          const max = slideLimit(trackWidth.value);
          translateX.value = Math.min(Math.max(0, event.translationX), max);
        })
        .onEnd(() => {
          if (done.value) return;
          const max = slideLimit(trackWidth.value);
          if (max > 0 && translateX.value >= max - 6) {
            translateX.value = max;
            done.value = true;
            bounce();
            runOnJS(celebrate)();
            return;
          }
          translateX.value = withSpring(0, { damping: 18, stiffness: 240 });
        }),
    [bounce, celebrate, done, trackWidth, translateX]
  );

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));
  const fillStyle = useAnimatedStyle(() => {
    const traveled = translateX.value;
    const width = done.value
      ? trackWidth.value
      : traveled <= 0
        ? 0
        : Math.min(trackWidth.value, traveled + SLIDE_MARGIN);
    return { width };
  });
  const labelStyle = useAnimatedStyle(() => {
    const max = slideLimit(trackWidth.value);
    return {
      opacity: interpolate(translateX.value, [0, Math.max(max, 1)], [1, 0], Extrapolation.CLAMP),
    };
  });
  const containerStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));
  const iconStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${spin.value}deg` }],
  }));

  function completeFromAccessibility() {
    if (fired.current) return;
    const max = slideLimit(trackWidth.value);
    translateX.value = max;
    done.value = true;
    bounce();
    celebrate();
  }

  return (
    <Animated.View
      style={[styles.slideShell, containerStyle]}
      accessibilityRole="adjustable"
      accessibilityLabel="Slide to confirm pickup"
      accessibilityActions={[{ name: 'increment', label: 'Confirm pickup' }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName !== 'increment') return;
        completeFromAccessibility();
      }}
    >
      <View
        style={[styles.slideTrack, { backgroundColor: colors.inputBg, borderColor: colors.border }]}
        onLayout={(event) => {
          trackWidth.value = event.nativeEvent.layout.width;
        }}
      >
        <Animated.View pointerEvents="none" style={[styles.slideFill, fillStyle]} />
        <Animated.Text style={[styles.slideLabel, { color: colors.hint }, labelStyle]}>Slide to confirm pickup</Animated.Text>
      </View>
      <GestureDetector gesture={pan}>
        <Animated.View style={[styles.slideThumb, { shadowColor: colors.shadow }, thumbStyle]}>
          <Animated.View style={iconStyle}>
            <Ionicons
              name={confirmed ? 'checkmark' : 'chevron-forward'}
              size={22}
              color="#3F3F46"
            />
          </Animated.View>
        </Animated.View>
      </GestureDetector>
    </Animated.View>
  );
}

const TIMELINE_STEPS: { key: OrderStatus; label: string }[] = [
  { key: 'pending_match', label: 'Placed' },
  { key: 'matched', label: 'Matched' },
  { key: 'picked_up', label: 'En route' },
  { key: 'arrived', label: 'Arrived' },
  { key: 'delivered', label: 'Done' },
];

function timelineIndex(status: OrderStatus) {
  const index = TIMELINE_STEPS.findIndex((step) => step.key === status);
  return index === -1 ? 0 : index;
}

function CompactProgress({ status, colors }: { status: OrderStatus; colors: ThemeColors }) {
  const activeIndex = timelineIndex(status);
  return (
    <View style={styles.progress}>
      {TIMELINE_STEPS.map((step, index) => {
        const complete = index <= activeIndex;
        return (
          <View key={step.key} style={styles.progressStep}>
            <View style={styles.progressTrack}>
              <View
                style={[
                  styles.progressDot,
                  {
                    backgroundColor: complete ? colors.accent : colors.track,
                    borderColor: complete ? colors.accent : colors.border,
                  },
                ]}
              />
              {index < TIMELINE_STEPS.length - 1 ? (
                <View style={[styles.progressLine, { backgroundColor: colors.track }]}>
                  {/* Goal-gradient: the segment out of the current step is
                      already half filled, so the bar never starts at zero. */}
                  {index < activeIndex ? (
                    <View
                      style={[styles.progressLineFill, { backgroundColor: colors.accent }]}
                    />
                  ) : index === activeIndex ? (
                    <View
                      style={[
                        styles.progressLineFill,
                        { backgroundColor: colors.accent, width: '50%' },
                      ]}
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
            <Text
              style={[
                styles.progressLabel,
                { color: complete ? colors.text : colors.hint },
                index === activeIndex && styles.progressLabelActive,
              ]}
            >
              {step.label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

export type OrderTrackingSheetProps = {
  colors: ThemeColors;
  dropoffName: string;
  restaurantName: string;
  pickupName: string;
  orderStatus: OrderStatus;
  statusCopy: string;
  pickupCode?: string | null;
  /** "PIN locked until 9:41 PM" — shown under the PIN when locked out. */
  pinLockoutMessage?: string | null;
  /** Requester action: new PIN + clear the lockout (reset-pickup-code). */
  onResetPin?: () => void;
  resettingPin?: boolean;
  /** Sweeper flagged the walker offline — cancel comes with a refund. */
  walkerOffline?: boolean;
  /** Order flagged for support review (report / walker failure). */
  supportFlagged?: boolean;
  /** Dropoff may be edited pre-pickup (pending_match / matched). */
  dropoffEditable?: boolean;
  onEditDropoff?: () => void;
  unattendedDropoff?: boolean;
  dropoffPhotoUrl?: string | null;
  isPendingMatch: boolean;
  waitingForWalkerGps?: boolean;
  cancelling?: boolean;
  chatUnread?: boolean;
  onOpenChat: () => void;
  onOpenSafety: () => void;
  onCancel: () => void;
  onConfirmDropoff?: () => void;
};

export default function OrderTrackingSheet({
  colors,
  dropoffName,
  restaurantName,
  pickupName,
  orderStatus,
  statusCopy,
  pickupCode,
  pinLockoutMessage = null,
  onResetPin,
  resettingPin = false,
  walkerOffline = false,
  supportFlagged = false,
  dropoffEditable = false,
  onEditDropoff,
  unattendedDropoff = false,
  dropoffPhotoUrl = null,
  isPendingMatch,
  waitingForWalkerGps = false,
  cancelling = false,
  chatUnread = false,
  onOpenChat,
  onOpenSafety,
  onCancel,
  onConfirmDropoff,
}: OrderTrackingSheetProps) {
  const sheetRef = useRef<BottomSheet>(null);
  const insets = useSafeAreaInsets();
  const [isDropoffPhotoVisible, setIsDropoffPhotoVisible] = useState(false);
  const [compactHeight, setCompactHeight] = useState(0);
  const snapPoints = useMemo(() => {
    if (isPendingMatch) return SEARCHING_SNAP_POINTS;
    const collapsed =
      compactHeight > 0
        ? compactHeight + SHEET_HANDLE_HEIGHT + SHEET_CONTENT_PADDING_TOP
        : 320;
    return [collapsed, '82%'];
  }, [isPendingMatch, compactHeight]);
  const preferredIndex = isPendingMatch ? 1 : 0;
  const snappedKey = useRef<string | null>(null);

  useEffect(() => {
    const key = `${orderStatus}:${isPendingMatch}:${unattendedDropoff}`;
    if (snappedKey.current === key) return;
    if (!isPendingMatch && compactHeight === 0) return;
    snappedKey.current = key;
    sheetRef.current?.snapToIndex(preferredIndex);
  }, [orderStatus, isPendingMatch, unattendedDropoff, compactHeight, preferredIndex]);
  const timelineStatus: OrderStatus = unattendedDropoff ? 'delivered' : orderStatus;
  const title = unattendedDropoff
    ? 'Order Dropped Off'
    : orderStatus === 'pending_match'
      ? 'Looking for a Hopper'
      : orderStatus === 'arrived'
        ? `Arrived at ${dropoffName}`
        : orderStatus === 'picked_up'
          ? `Delivering to ${dropoffName}`
          : `Heading to ${dropoffName}`;

  // Frosted glass over the map, same treatment as the Deliver route sheet.
  const renderBackground = useCallback(
    ({ style }: BottomSheetBackgroundProps) => (
      <BlurView intensity={80} tint="light" style={[style, styles.background]} />
    ),
    [],
  );

  return (
    <>
    <BottomSheet
      ref={sheetRef}
      index={preferredIndex}
      snapPoints={snapPoints}
      animationConfigs={SHEET_SPRING}
      enablePanDownToClose={false}
      bottomInset={TAB_BAR_HEIGHT + insets.bottom}
      handleIndicatorStyle={{ backgroundColor: colors.hint, width: 40 }}
      backgroundComponent={renderBackground}
      style={styles.sheet}
    >
      <BottomSheetScrollView
        contentContainerStyle={[styles.content, { paddingBottom: 80 }]}
      >
        <View
          onLayout={
            isPendingMatch
              ? undefined
              : (event) => {
                  const next = Math.ceil(event.nativeEvent.layout.height);
                  setCompactHeight((current) => (current === next ? current : next));
                }
          }
        >
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={2}>{title}</Text>
        {unattendedDropoff || isPendingMatch ? null : (
          <Text style={[styles.status, { color: colors.muted }]}>{statusCopy}</Text>
        )}

        <CompactProgress status={timelineStatus} colors={colors} />

        {isPendingMatch ? <SearchingRadar colors={colors} /> : null}

        {waitingForWalkerGps ? (
          <Text style={[styles.gpsHint, { color: colors.muted }]}>Waiting for your Hopper’s location…</Text>
        ) : null}

        {walkerOffline ? (
          <Text style={[styles.gpsHint, { color: colors.text }]}>
            Your Hopper’s location hasn’t updated in a while — they may be offline. If you cancel now, you’ll get a refund.
          </Text>
        ) : null}

        {supportFlagged ? (
          <Text style={[styles.gpsHint, { color: colors.muted }]}>
            This order is flagged for support review.
          </Text>
        ) : null}

        {unattendedDropoff ? (
          <View style={[styles.unattendedCard, { backgroundColor: colors.inputBg }]}>
            <Text style={[styles.unattendedTitle, { color: colors.text }]}>Your order was left at the door!</Text>
            <Text style={[styles.unattendedCopy, { color: colors.muted }]}>
              Your Hopper left the bag at the door. Please pick it up soon.
            </Text>
            {dropoffPhotoUrl ? (
              <TouchableOpacity
                onPress={() => setIsDropoffPhotoVisible(true)}
                activeOpacity={0.85}
                style={[
                  styles.photoButton,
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
                <Ionicons name="image-outline" size={16} color={colors.buttonText} />
                <Text style={[styles.photoButtonText, { color: colors.buttonText }]}>
                  View Drop-off Photo
                </Text>
              </TouchableOpacity>
            ) : null}
            <SlideToConfirm
              colors={colors}
              onConfirm={() => {
                setIsDropoffPhotoVisible(false);
                onConfirmDropoff?.();
              }}
            />
          </View>
        ) : pickupCode ? (
          <View
            style={[
              styles.pinCard,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.pinLabel, { color: colors.muted }]}>Handoff PIN</Text>
            <Text style={[styles.pinCode, { color: colors.text }]}>{pickupCode}</Text>
            <Text style={[styles.pinHint, { color: colors.hint }]}>
              Share this code with your courier
            </Text>
            {pinLockoutMessage ? (
              <Text style={[styles.pinHint, { color: colors.text }]}>{pinLockoutMessage}</Text>
            ) : null}
            {pinLockoutMessage && onResetPin ? (
              <TouchableOpacity
                onPress={onResetPin}
                disabled={resettingPin}
                activeOpacity={0.85}
                style={[
                  styles.photoButton,
                  {
                    backgroundColor: colors.buttonBg,
                    marginTop: 8,
                    shadowColor: colors.shadowAccent,
                    shadowOpacity: 0.35,
                    shadowRadius: 8,
                    shadowOffset: { width: 0, height: 3 },
                    elevation: 3,
                  },
                ]}
              >
                <Text style={[styles.photoButtonText, { color: colors.buttonText }]}>
                  {resettingPin ? 'Resetting…' : 'Reset PIN'}
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}
        </View>

        <View style={[styles.summary, { borderColor: colors.border }]}>
          <View style={styles.summaryRow}>
            <Ionicons name="restaurant-outline" size={18} color={colors.muted} />
            <View style={styles.summaryCopy}>
              <Text style={[styles.summaryValue, { color: colors.text }]} numberOfLines={2}>{restaurantName}</Text>
              <Text style={[styles.summaryMeta, { color: colors.muted }]}>
                Pickup for {pickupName}
              </Text>
            </View>
          </View>
          <View style={styles.summaryRow}>
            <Ionicons name="location-outline" size={18} color={colors.muted} />
            <View style={styles.summaryCopy}>
              <Text style={[styles.summaryValue, { color: colors.text }]} numberOfLines={2}>{dropoffName}</Text>
              {dropoffEditable && onEditDropoff ? (
                <TouchableOpacity onPress={onEditDropoff} activeOpacity={0.85} hitSlop={8}>
                  <Text style={[styles.summaryMeta, { color: colors.accent }]}>Change dropoff</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        </View>

        <View style={styles.actionRow}>
          <TouchableOpacity
            onPress={onOpenChat}
            activeOpacity={0.85}
            style={[styles.actionChip, { borderColor: colors.border, backgroundColor: colors.inputBg }]}
          >
            <Ionicons name="chatbubble-ellipses-outline" size={18} color={colors.text} />
            <Text style={[styles.actionChipText, { color: colors.text }]}>Message</Text>
            {chatUnread ? <View style={styles.unreadDot} /> : null}
          </TouchableOpacity>
          <TouchableOpacity
            onPress={onOpenSafety}
            activeOpacity={0.85}
            style={[styles.actionChip, { borderColor: colors.border, backgroundColor: colors.inputBg }]}
          >
            <Ionicons name="help-buoy-outline" size={18} color={colors.text} />
            <Text style={[styles.actionChipText, { color: colors.text }]}>Help</Text>
          </TouchableOpacity>
        </View>

        <TouchableOpacity
          onPress={onCancel}
          disabled={cancelling || unattendedDropoff}
          activeOpacity={0.8}
          style={[styles.cancelButton, unattendedDropoff && styles.hidden]}
        >
          {cancelling ? (
            <ActivityIndicator color={colors.muted} />
          ) : (
            <Text style={[styles.cancelText, { color: colors.muted }]}>Cancel order</Text>
          )}
        </TouchableOpacity>
      </BottomSheetScrollView>
    </BottomSheet>
    <Modal
      animationType="fade"
      transparent
      visible={isDropoffPhotoVisible}
      onRequestClose={() => setIsDropoffPhotoVisible(false)}
    >
      <EnterFade>
        <View style={styles.photoModal}>
          <TouchableOpacity
            onPress={() => setIsDropoffPhotoVisible(false)}
            style={styles.photoClose}
            accessibilityRole="button"
            accessibilityLabel="Close drop-off photo"
          >
            <Text style={styles.photoCloseText}>Close</Text>
          </TouchableOpacity>
          {dropoffPhotoUrl ? (
            <Image
              source={{ uri: dropoffPhotoUrl }}
              style={styles.photoModalImage}
              resizeMode="contain"
            />
          ) : null}
        </View>
      </EnterFade>
    </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  sheet: {},
  background: {
    backgroundColor: 'rgba(255,255,255,0.7)',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    overflow: 'hidden',
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 4,
  },
  title: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  status: {
    fontSize: 15,
    lineHeight: 21,
    marginTop: 6,
  },
  progress: {
    flexDirection: 'row',
    marginTop: 18,
    marginBottom: 8,
  },
  progressStep: {
    flex: 1,
    alignItems: 'center',
  },
  progressTrack: {
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    height: 14,
    marginBottom: 6,
  },
  progressDot: {
    width: 10,
    height: 10,
    borderRadius: 999,
    borderWidth: 2,
    zIndex: 2,
  },
  progressLine: {
    position: 'absolute',
    left: '50%',
    right: '-50%',
    height: 2,
    top: 6,
    borderRadius: 999,
    overflow: 'hidden',
  },
  progressLineFill: {
    height: '100%',
    width: '100%',
    borderRadius: 999,
  },
  progressLabel: {
    fontSize: 12,
    lineHeight: 15,
    textAlign: 'center',
  },
  progressLabelActive: {
    fontWeight: '700',
  },
  gpsHint: {
    fontSize: 13,
    textAlign: 'center',
    marginTop: 8,
  },
  pinCard: {
    marginTop: 14,
    borderWidth: 1,
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  pinLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  pinCode: {
    fontSize: 34,
    fontWeight: '700',
    letterSpacing: 10,
    fontVariant: ['tabular-nums'],
    marginTop: 6,
  },
  pinHint: {
    fontSize: 13,
    marginTop: 6,
    textAlign: 'center',
  },
  unattendedCard: {
    marginTop: 14,
    borderRadius: 16,
    padding: 20,
    gap: 10,
  },
  unattendedTitle: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  unattendedCopy: {
    fontSize: 15,
    lineHeight: 21,
  },
  photoButton: {
    marginTop: 6,
    minHeight: 46,
    borderRadius: 999,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  photoButtonText: {
    fontSize: 15,
    fontWeight: '700',
  },
  slideShell: {
    marginTop: 6,
    height: SLIDE_TRACK_HEIGHT,
  },
  slideTrack: {
    height: SLIDE_TRACK_HEIGHT,
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: 'center',
    overflow: 'hidden',
  },
  slideFill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    backgroundColor: '#FF5A1F',
    borderRadius: 999,
  },
  slideLabel: {
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  slideThumb: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: SLIDE_THUMB,
    height: SLIDE_THUMB,
    margin: SLIDE_MARGIN,
    borderRadius: 999,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 3,
  },
  photoModal: {
    flex: 1,
    backgroundColor: '#000000',
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoClose: {
    position: 'absolute',
    top: 60,
    right: 24,
    zIndex: 10,
    padding: 12,
  },
  photoCloseText: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: 'bold',
  },
  photoModalImage: {
    width: '100%',
    height: '80%',
  },
  summary: {
    marginTop: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 14,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  summaryCopy: {
    flex: 1,
  },
  summaryValue: {
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  summaryMeta: {
    fontSize: 13,
    marginTop: 2,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 16,
  },
  actionChip: {
    position: 'relative',
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 46,
    borderRadius: 999,
    borderWidth: 1,
  },
  actionChipText: {
    fontSize: 15,
    fontWeight: '600',
  },
  unreadDot: {
    position: 'absolute',
    top: 8,
    right: 12,
    width: 9,
    height: 9,
    borderRadius: 999,
    backgroundColor: '#EF4444',
  },
  cancelButton: {
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 16,
    minHeight: 40,
  },
  cancelText: {
    fontSize: 14,
    fontWeight: '500',
  },
  hidden: {
    display: 'none',
  },
});
