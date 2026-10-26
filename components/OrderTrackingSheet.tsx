import SearchingRadar from '@/components/SearchingRadar';
import { ThemeColors } from '@/constants/Colors';
import { OrderStatus } from '@/types/database';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import { Ionicons } from '@expo/vector-icons';
import { useMemo, useRef } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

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
                <View
                  style={[
                    styles.progressLine,
                    { backgroundColor: index < activeIndex ? colors.accent : colors.track },
                  ]}
                />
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
  isPendingMatch: boolean;
  waitingForWalkerGps?: boolean;
  cancelling?: boolean;
  chatUnread?: boolean;
  onOpenChat: () => void;
  onOpenSafety: () => void;
  onCancel: () => void;
};

export default function OrderTrackingSheet({
  colors,
  dropoffName,
  restaurantName,
  pickupName,
  orderStatus,
  statusCopy,
  pickupCode,
  isPendingMatch,
  waitingForWalkerGps = false,
  cancelling = false,
  chatUnread = false,
  onOpenChat,
  onOpenSafety,
  onCancel,
}: OrderTrackingSheetProps) {
  const sheetRef = useRef<BottomSheet>(null);
  const insets = useSafeAreaInsets();
  const snapPoints = useMemo(() => ['32%', '58%'], []);
  const title =
    orderStatus === 'arrived'
      ? `Arrived at ${dropoffName}`
      : orderStatus === 'picked_up'
        ? `Delivering to ${dropoffName}`
        : `Heading to ${dropoffName}`;

  return (
    <BottomSheet
      ref={sheetRef}
      index={1}
      snapPoints={snapPoints}
      enablePanDownToClose={false}
      handleIndicatorStyle={{ backgroundColor: colors.hint, width: 40 }}
      backgroundStyle={{
        backgroundColor: colors.background,
        borderTopLeftRadius: 24,
        borderTopRightRadius: 24,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderColor: colors.border,
      }}
      style={styles.sheet}
    >
      <BottomSheetScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: Math.max(insets.bottom, 16) + 88 },
        ]}
      >
        <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
        <Text style={[styles.status, { color: colors.muted }]}>{statusCopy}</Text>

        <CompactProgress status={orderStatus} colors={colors} />

        {isPendingMatch ? <SearchingRadar colors={colors} /> : null}

        {waitingForWalkerGps ? (
          <Text style={[styles.gpsHint, { color: colors.muted }]}>Waiting for courier GPS…</Text>
        ) : null}

        {pickupCode ? (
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
          </View>
        ) : null}

        <View style={[styles.summary, { borderColor: colors.border }]}>
          <View style={styles.summaryRow}>
            <Ionicons name="restaurant-outline" size={18} color={colors.muted} />
            <View style={styles.summaryCopy}>
              <Text style={[styles.summaryValue, { color: colors.text }]}>{restaurantName}</Text>
              <Text style={[styles.summaryMeta, { color: colors.muted }]}>
                Pickup for {pickupName}
              </Text>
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
          disabled={cancelling}
          activeOpacity={0.8}
          style={styles.cancelButton}
        >
          {cancelling ? (
            <ActivityIndicator color={colors.muted} />
          ) : (
            <Text style={[styles.cancelText, { color: colors.muted }]}>Cancel order</Text>
          )}
        </TouchableOpacity>
      </BottomSheetScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: {},
  content: {
    paddingHorizontal: 20,
    paddingTop: 4,
  },
  title: {
    fontSize: 22,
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
  },
  progressLabel: {
    fontSize: 11,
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
});
