import MapViewContainer from '@/components/MapViewContainer';
import { SafetyHeaderButton } from '@/components/SafetySheetModal';
import SearchingRadar from '@/components/SearchingRadar';
import { ThemeColors } from '@/constants/Colors';
import { LatLngPoint } from '@/lib/geo';
import { OrderStatus } from '@/types/database';
import { Ionicons } from '@expo/vector-icons';
import { memo } from 'react';
import { StyleSheet, TouchableOpacity, View, type ViewStyle } from 'react-native';
import { Text } from '@/components/AppText';

type BadgeTone = 'info' | 'warning' | 'success';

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

function StatusTimeline({ status, colors }: { status: OrderStatus; colors: ThemeColors }) {
  const activeIndex = timelineIndex(status);

  return (
    <View style={styles.timeline}>
      {TIMELINE_STEPS.map((step, index) => {
        const complete = index <= activeIndex;
        const current = index === activeIndex;
        return (
          <View key={step.key} style={styles.timelineStep}>
            <View style={styles.timelineTrack}>
              <View
                style={[
                  styles.timelineDot,
                  {
                    backgroundColor: complete ? colors.accent : colors.track,
                    borderColor: complete ? colors.accent : colors.border,
                    transform: [{ scale: current ? 1.15 : 1 }],
                  },
                ]}
              />
              {index < TIMELINE_STEPS.length - 1 ? (
                <View style={[styles.timelineLine, { backgroundColor: colors.track }]}>
                  {/* Goal-gradient: the segment out of the current step is
                      already half filled, so the bar never starts at zero —
                      Placed already shows progress toward Matched. */}
                  {index < activeIndex ? (
                    <View
                      style={[styles.timelineLineFill, { backgroundColor: colors.accent }]}
                    />
                  ) : index === activeIndex ? (
                    <View
                      style={[
                        styles.timelineLineFill,
                        { backgroundColor: colors.accent, width: '50%' },
                      ]}
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
            <Text
              style={[
                styles.timelineLabel,
                { color: complete ? colors.text : colors.hint },
                current && styles.timelineLabelActive,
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

function StatusBadge({
  label,
  tone,
  colors,
}: {
  label: string;
  tone: BadgeTone;
  colors: ThemeColors;
}) {
  const map = {
    info: { bg: colors.infoSoft, fg: colors.info },
    warning: { bg: colors.warningSoft, fg: colors.warning },
    success: { bg: colors.successSoft, fg: colors.success },
  }[tone];

  return (
    <View style={[styles.badge, { backgroundColor: map.bg }]}>
      <Text style={[styles.badgeText, { color: map.fg }]}>{label}</Text>
    </View>
  );
}

function samePoint(a: LatLngPoint | null | undefined, b: LatLngPoint | null | undefined) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.latitude === b.latitude && a.longitude === b.longitude;
}

export type ActiveOrderCardProps = {
  colors: ThemeColors;
  elevation?: ViewStyle;
  statusLabel: string;
  statusTone: BadgeTone;
  restaurantName: string;
  dropoffName: string;
  pickup: LatLngPoint | null;
  dropoff: LatLngPoint | null;
  walker: LatLngPoint | null;
  isDark: boolean;
  isPendingMatch: boolean;
  orderStatus: OrderStatus;
  pickupCode?: string | null;
  waitingForWalkerGps?: boolean;
  onOpenChat: () => void;
  onOpenSafety: () => void;
};

function activeOrderEqual(prev: ActiveOrderCardProps, next: ActiveOrderCardProps) {
  return (
    prev.statusLabel === next.statusLabel &&
    prev.statusTone === next.statusTone &&
    prev.restaurantName === next.restaurantName &&
    prev.dropoffName === next.dropoffName &&
    prev.isDark === next.isDark &&
    prev.isPendingMatch === next.isPendingMatch &&
    prev.orderStatus === next.orderStatus &&
    prev.pickupCode === next.pickupCode &&
    prev.waitingForWalkerGps === next.waitingForWalkerGps &&
    prev.colors === next.colors &&
    prev.onOpenChat === next.onOpenChat &&
    prev.onOpenSafety === next.onOpenSafety &&
    samePoint(prev.pickup, next.pickup) &&
    samePoint(prev.dropoff, next.dropoff) &&
    samePoint(prev.walker, next.walker)
  );
}

function ActiveOrderCardView({
  colors,
  elevation,
  statusLabel,
  statusTone,
  restaurantName,
  dropoffName,
  pickup,
  dropoff,
  walker,
  isDark,
  isPendingMatch,
  orderStatus,
  pickupCode,
  waitingForWalkerGps = false,
  onOpenChat,
  onOpenSafety,
}: ActiveOrderCardProps) {
  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
          borderRadius: colors.cardRadius,
          shadowColor: colors.shadow,
        },
        elevation,
      ]}
    >
      <View style={styles.safetyHeader}>
        <StatusBadge label={statusLabel} tone={statusTone} colors={colors} />
        <SafetyHeaderButton onPress={onOpenSafety} variant="help" />
      </View>
      {isPendingMatch ? <SearchingRadar colors={colors} /> : null}
      <MapViewContainer
        pickup={pickup}
        dropoff={dropoff}
        walker={walker}
        pickupTitle={restaurantName}
        dropoffTitle={dropoffName}
        colors={colors}
        isDark={isDark}
      />
      {waitingForWalkerGps ? (
        <Text style={[styles.gpsHint, { color: colors.muted }]}>
          Waiting for courier GPS…
        </Text>
      ) : null}
      {pickupCode ? (
        <View
          style={[
            styles.pinWrap,
            {
              backgroundColor: colors.inputBg,
              borderColor: colors.border,
              borderRadius: colors.cardInnerRadius,
            },
          ]}
        >
          <Text style={[styles.metaLabel, { color: colors.muted }]}>Handoff PIN</Text>
          <Text style={[styles.pickupCode, { color: colors.text }]}>{pickupCode}</Text>
          <Text style={[styles.pinHint, { color: colors.hint }]}>
            Give this 4-digit code to your courier at the dorm.
          </Text>
        </View>
      ) : null}
      <View style={styles.timelineWrap}>
        <StatusTimeline status={orderStatus} colors={colors} />
      </View>
      <View style={styles.routeRow}>
        <View style={[styles.iconChip, { backgroundColor: colors.accentSoft }]}>
          <Ionicons name="restaurant-outline" size={18} color={colors.accent} />
        </View>
        <View style={styles.routeCopy}>
          <Text style={[styles.metaLabel, { color: colors.muted }]}>Restaurant</Text>
          <Text style={[styles.metaValue, { color: colors.text }]} numberOfLines={2}>{restaurantName}</Text>
        </View>
      </View>
      <View style={styles.routeRow}>
        <View style={[styles.iconChip, { backgroundColor: colors.infoSoft }]}>
          <Ionicons name="home-outline" size={18} color={colors.info} />
        </View>
        <View style={styles.routeCopy}>
          <Text style={[styles.metaLabel, { color: colors.muted }]}>Dropoff</Text>
          <Text style={[styles.metaValue, { color: colors.text }]} numberOfLines={2}>{dropoffName}</Text>
        </View>
      </View>
      <TouchableOpacity
        onPress={onOpenChat}
        activeOpacity={0.85}
        style={[styles.chatButton, { borderColor: colors.border, backgroundColor: colors.inputBg }]}
      >
        <Ionicons name="chatbubble-ellipses-outline" size={16} color={colors.text} />
        <Text style={[styles.chatButtonText, { color: colors.text }]}>Chat with Walker</Text>
      </TouchableOpacity>
    </View>
  );
}

export const ActiveOrderCard = memo(ActiveOrderCardView, activeOrderEqual);

export type WalkerActiveOrderCardProps = {
  colors: ThemeColors;
  elevation?: ViewStyle;
  pickupLocation: string;
  dropoffDestination: string;
  orderStatus: OrderStatus;
  atDorm?: boolean;
  onOpenChat: () => void;
  onOpenSafety: () => void;
};

function walkerPhaseMeta(status: OrderStatus, atDorm: boolean) {
  if (status === 'arrived' || atDorm) return { label: 'At dorm', tone: 'warning' as const };
  if (status === 'picked_up') return { label: 'En route', tone: 'success' as const };
  return { label: 'Awaiting pickup', tone: 'info' as const };
}

function walkerCardEqual(prev: WalkerActiveOrderCardProps, next: WalkerActiveOrderCardProps) {
  return (
    prev.pickupLocation === next.pickupLocation &&
    prev.dropoffDestination === next.dropoffDestination &&
    prev.orderStatus === next.orderStatus &&
    prev.atDorm === next.atDorm &&
    prev.colors === next.colors &&
    prev.onOpenChat === next.onOpenChat &&
    prev.onOpenSafety === next.onOpenSafety
  );
}

function WalkerActiveOrderCardView({
  colors,
  elevation,
  pickupLocation,
  dropoffDestination,
  orderStatus,
  atDorm = false,
  onOpenChat,
  onOpenSafety,
}: WalkerActiveOrderCardProps) {
  const phase = walkerPhaseMeta(orderStatus, atDorm);
  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
          borderRadius: colors.cardRadius,
          shadowColor: colors.shadow,
        },
        elevation,
      ]}
    >
      <View style={styles.safetyHeader}>
        <StatusBadge
          label={phase.label}
          tone={phase.tone}
          colors={colors}
        />
        <SafetyHeaderButton onPress={onOpenSafety} />
      </View>
      <View style={styles.routeRow}>
        <View style={[styles.iconChip, { backgroundColor: colors.accentSoft }]}>
          <Ionicons name="restaurant-outline" size={18} color={colors.accent} />
        </View>
        <View style={styles.routeCopy}>
          <Text style={[styles.metaLabel, { color: colors.muted }]}>Pickup</Text>
          <Text style={[styles.metaValue, { color: colors.text }]} numberOfLines={2}>{pickupLocation}</Text>
        </View>
      </View>
      <View style={[styles.routeLine, { backgroundColor: colors.border }]} />
      <View style={styles.routeRow}>
        <View style={[styles.iconChip, { backgroundColor: colors.infoSoft }]}>
          <Ionicons name="home-outline" size={18} color={colors.info} />
        </View>
        <View style={styles.routeCopy}>
          <Text style={[styles.metaLabel, { color: colors.muted }]}>Dropoff</Text>
          <Text style={[styles.metaValue, { color: colors.text }]} numberOfLines={2}>{dropoffDestination}</Text>
        </View>
      </View>
      <TouchableOpacity
        onPress={onOpenChat}
        activeOpacity={0.85}
        style={[styles.chatButton, { borderColor: colors.border, backgroundColor: colors.inputBg }]}
      >
        <Ionicons name="chatbubble-ellipses-outline" size={16} color={colors.text} />
        <Text style={[styles.chatButtonText, { color: colors.text }]}>Chat with Requester</Text>
      </TouchableOpacity>
    </View>
  );
}

export const WalkerActiveOrderCard = memo(WalkerActiveOrderCardView, walkerCardEqual);

const styles = StyleSheet.create({
  card: {
    padding: 18,
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 20,
    shadowOpacity: 0.06,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  badge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  safetyHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  timelineWrap: {
    marginTop: 20,
    marginBottom: 8,
  },
  pinWrap: {
    marginTop: 16,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 14,
    alignItems: 'center',
  },
  pickupCode: {
    fontSize: 36,
    fontWeight: '700',
    letterSpacing: 8,
    fontVariant: ['tabular-nums'],
    marginTop: 6,
  },
  pinHint: {
    fontSize: 13,
    textAlign: 'center',
    marginTop: 6,
  },
  gpsHint: {
    fontSize: 13,
    textAlign: 'center',
    marginTop: 10,
  },
  timeline: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  timelineStep: {
    flex: 1,
    alignItems: 'center',
  },
  timelineTrack: {
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    height: 18,
    marginBottom: 8,
  },
  timelineDot: {
    width: 12,
    height: 12,
    borderRadius: 999,
    borderWidth: 2,
    zIndex: 2,
  },
  timelineLine: {
    position: 'absolute',
    left: '50%',
    right: '-50%',
    height: 2,
    top: 8,
    borderRadius: 999,
    overflow: 'hidden',
  },
  timelineLineFill: {
    height: '100%',
    width: '100%',
    borderRadius: 999,
  },
  timelineLabel: {
    fontSize: 12,
    lineHeight: 15,
    textAlign: 'center',
    letterSpacing: 0.2,
  },
  timelineLabelActive: {
    fontWeight: '700',
  },
  routeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 14,
  },
  routeLine: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 20,
    marginVertical: 2,
  },
  routeCopy: {
    flex: 1,
  },
  iconChip: {
    width: 40,
    height: 40,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  metaValue: {
    fontSize: 16,
    fontWeight: '600',
    marginTop: 4,
    letterSpacing: -0.2,
  },
  chatButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 18,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    minHeight: 46,
  },
  chatButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
});
