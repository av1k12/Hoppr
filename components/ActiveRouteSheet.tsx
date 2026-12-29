import { TAB_BAR_HEIGHT } from '@/constants/tabBar';
import type { ThemeColors } from '@/constants/Colors';
import type { EligibleOrderRow } from '@/lib/matchingSelection';
import EligibleOrdersList from '@/components/EligibleOrdersList';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import { Ionicons } from '@expo/vector-icons';
import { useMemo, useRef } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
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
  const snapPoints = useMemo(() => ['32%', '55%', '85%'], []);

  return (
    <BottomSheet
      ref={sheetRef}
      index={1}
      snapPoints={snapPoints}
      enablePanDownToClose={false}
      bottomInset={TAB_BAR_HEIGHT}
      handleIndicatorStyle={styles.handle}
      backgroundStyle={styles.background}
      style={styles.sheet}
    >
      <BottomSheetScrollView contentContainerStyle={styles.content}>
        <View>
          <Text style={styles.title}>Waiting for Orders</Text>
          <Text style={styles.heading}>Heading to {destinationName}</Text>
          <Text style={styles.copy}>
            Drops near this dorm show up below, closest first. Tap one to claim it.
          </Text>
          <View style={styles.timerRow}>
            <Ionicons name="time-outline" size={14} color="#9CA3AF" />
            <Text style={styles.timer}>{remainingLabel} remaining</Text>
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
          style={styles.leaveButton}
          accessibilityRole="button"
          accessibilityLabel="Leave route and go offline"
        >
          <Text style={styles.leaveButtonText}>Leave route</Text>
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
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
  handle: {
    backgroundColor: '#E5E7EB',
    width: 40,
    height: 5,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 4,
    paddingBottom: 16,
  },
  title: {
    flexShrink: 1,
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.5,
    color: '#111827',
  },
  heading: {
    marginTop: 8,
    fontSize: 17,
    fontWeight: '600',
    letterSpacing: -0.2,
    color: '#111827',
  },
  copy: {
    marginTop: 6,
    fontSize: 13,
    lineHeight: 18,
    color: '#9CA3AF',
  },
  timerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
  },
  timer: {
    fontSize: 13,
    fontWeight: '500',
    color: '#9CA3AF',
    fontVariant: ['tabular-nums'],
  },
  leaveButton: {
    marginTop: 16,
    width: '100%',
    height: 56,
    borderRadius: 16,
    backgroundColor: '#FEF2F2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  leaveButtonText: {
    color: '#DC2626',
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
});
