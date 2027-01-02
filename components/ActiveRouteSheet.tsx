import { TAB_BAR_HEIGHT } from '@/constants/tabBar';
import { SHEET_SPRING } from '@/constants/motion';
import type { ThemeColors } from '@/constants/Colors';
import type { EligibleOrderRow } from '@/lib/matchingSelection';
import EligibleOrdersList from '@/components/EligibleOrdersList';
import BottomSheet, {
  type BottomSheetBackgroundProps,
  BottomSheetScrollView,
} from '@gorhom/bottom-sheet';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import { useCallback, useMemo, useRef } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '@/components/AppText';

type ActiveRouteSheetProps = {
  colors: ThemeColors;
  destinationName: string;
  remainingLabel: string;
  orders: EligibleOrderRow[];
  ordersLoading: boolean;
  claimingOrderId: string | null;
  onClaimOrder: (orderId: string) => void;
  onHideOrder: (orderId: string) => void;
  onLeaveRoute: () => void;
};

export default function ActiveRouteSheet({
  colors,
  destinationName,
  remainingLabel,
  orders,
  ordersLoading,
  claimingOrderId,
  onClaimOrder,
  onHideOrder,
  onLeaveRoute,
}: ActiveRouteSheetProps) {
  const sheetRef = useRef<BottomSheet>(null);
  const insets = useSafeAreaInsets();
  const snapPoints = useMemo(() => ['32%', '55%', '85%'], []);

  // Layered glass: the sheet floats over the map instead of a solid slab.
  const renderBackground = useCallback(
    ({ style }: BottomSheetBackgroundProps) => (
      <BlurView intensity={80} tint="light" style={[style, styles.background]} />
    ),
    [],
  );

  return (
    <BottomSheet
      ref={sheetRef}
      index={1}
      snapPoints={snapPoints}
      animationConfigs={SHEET_SPRING}
      enablePanDownToClose={false}
      bottomInset={TAB_BAR_HEIGHT + insets.bottom}
      handleIndicatorStyle={[styles.handle, { backgroundColor: colors.track }]}
      backgroundComponent={renderBackground}
      style={styles.sheet}
    >
      <BottomSheetScrollView contentContainerStyle={styles.content}>
        <View>
          <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>Waiting for Orders</Text>
          <Text style={[styles.heading, { color: colors.text }]} numberOfLines={2}>Heading to {destinationName}</Text>
          <View style={styles.timerRow}>
            <Ionicons name="time-outline" size={14} color={colors.tabInactive} />
            <Text style={[styles.timer, { color: colors.tabInactive }]}>{remainingLabel} remaining</Text>
          </View>
        </View>
        <EligibleOrdersList
          colors={colors}
          orders={orders}
          loading={ordersLoading}
          claimingOrderId={claimingOrderId}
          onClaim={onClaimOrder}
          onHide={onHideOrder}
        />
        <TouchableOpacity
          onPress={onLeaveRoute}
          activeOpacity={0.85}
          style={[
            styles.leaveButton,
            { borderRadius: colors.cardRadius, backgroundColor: colors.errorSoft },
          ]}
          accessibilityRole="button"
          accessibilityLabel="Leave route and go offline"
        >
          <Text style={[styles.leaveButtonText, { color: colors.error }]}>Leave route</Text>
        </TouchableOpacity>
      </BottomSheetScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: {
    zIndex: 10,
  },
  background: {
    backgroundColor: 'rgba(255,255,255,0.65)',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    overflow: 'hidden',
  },
  handle: {
    width: 40,
    height: 4,
  },
  content: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 16,
  },
  title: {
    flexShrink: 1,
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.5,
  },
  heading: {
    marginTop: 8,
    fontSize: 17,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  timerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
  },
  timer: {
    fontSize: 13,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  leaveButton: {
    marginTop: 16,
    width: '100%',
    height: 56,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  leaveButtonText: {
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
});
