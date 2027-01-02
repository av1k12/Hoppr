import { Ionicons } from '@expo/vector-icons';
import type { ThemeColors } from '@/constants/Colors';
import type { EligibleOrderRow } from '@/lib/matchingSelection';
import { ActivityIndicator, Alert, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Text } from '@/components/AppText';

type EligibleOrdersListProps = {
  colors: ThemeColors;
  orders: EligibleOrderRow[];
  /** The order currently being claimed (accept RPC in flight). */
  claimingOrderId: string | null;
  /** True while the first refresh is still running. */
  loading: boolean;
  onClaim: (orderId: string) => void;
  onHide: (orderId: string) => void;
};

function formatPayout(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function formatWaiting(minutes: number): string {
  if (minutes <= 0) return 'just placed';
  if (minutes === 1) return 'waiting 1 min';
  return `waiting ${minutes} min`;
}

export default function EligibleOrdersList({
  colors,
  orders,
  claimingOrderId,
  loading,
  onClaim,
  onHide,
}: EligibleOrdersListProps) {
  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: colors.text }]}>Nearby orders</Text>
        <TouchableOpacity
          onPress={() =>
            Alert.alert(
              'How orders show up',
              "Drops near this dorm show up below, closest first. Tap one to claim it. New drops show up here as they're placed."
            )
          }
          activeOpacity={0.7}
          style={styles.infoButton}
          accessibilityRole="button"
          accessibilityLabel="How orders show up"
          hitSlop={8}
        >
          <Ionicons name="information-circle-outline" size={20} color={colors.hint} />
        </TouchableOpacity>
        {orders.length > 0 ? (
          <View style={[styles.countPill, { backgroundColor: colors.accentSoft }]}>
            <Text style={[styles.countText, { color: colors.accentText }]}>{orders.length}</Text>
          </View>
        ) : null}
      </View>

      {loading && orders.length === 0 ? (
        <ActivityIndicator color={colors.accent} style={styles.loader} />
      ) : orders.length === 0 ? (
        <Text style={[styles.empty, { color: colors.hint }]}>No orders yet</Text>
      ) : (
        orders.map((row) => {
          const claiming = claimingOrderId === row.order.id;
          return (
            <TouchableOpacity
              key={row.order.id}
              onPress={() => onClaim(row.order.id)}
              disabled={claiming || claimingOrderId !== null}
              activeOpacity={0.85}
              style={[
                styles.row,
                {
                  // Solid bold orange so the orders stand out on the map
                  // sheet — same treatment as the Order again chips.
                  backgroundColor: colors.selectedBg,
                  borderColor: 'transparent',
                  borderRadius: colors.cardRadius,
                  shadowColor: colors.shadowAccent,
                  opacity: claiming ? 0.6 : 1,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel={`Claim order from ${row.restaurantName} to ${row.dropoffName}`}
            >
              <View style={styles.rowCopy}>
                <Text
                  style={[styles.restaurant, { color: colors.selectedText }]}
                  numberOfLines={2}
                >
                  {row.restaurantName}
                </Text>
                <Text style={[styles.dropoff, { color: 'rgba(255,255,255,0.85)' }]} numberOfLines={1}>
                  to {row.dropoffName}
                </Text>
                <Text style={[styles.waiting, { color: 'rgba(255,255,255,0.85)' }]}>
                  {formatWaiting(row.waitingMinutes)}
                </Text>
              </View>
              <View style={styles.rowMeta}>
                <Text style={[styles.payout, { color: colors.selectedText }]}>
                  {formatPayout(row.payoutCents)}
                </Text>
                {row.detourMeters !== null ? (
                  <View style={[styles.detourPill, { backgroundColor: 'rgba(255,255,255,0.25)' }]}>
                    <Text style={[styles.detourText, { color: colors.selectedText }]}>
                      +{Math.round(row.detourMeters / 80)} min
                    </Text>
                  </View>
                ) : null}
              </View>
              {claiming ? (
                <ActivityIndicator color={colors.selectedText} style={styles.hideButton} />
              ) : (
                <TouchableOpacity
                  onPress={() => onHide(row.order.id)}
                  disabled={claimingOrderId !== null}
                  activeOpacity={0.7}
                  style={styles.hideButton}
                  accessibilityRole="button"
                  accessibilityLabel={`Hide order from ${row.restaurantName}`}
                  hitSlop={8}
                >
                  <Ionicons name="close" size={18} color={colors.selectedText} />
                </TouchableOpacity>
              )}
            </TouchableOpacity>
          );
        })
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: 16,
    gap: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  countPill: {
    minWidth: 24,
    height: 24,
    borderRadius: 12,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countText: {
    fontSize: 13,
    fontWeight: '800',
  },
  infoButton: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loader: {
    marginVertical: 16,
  },
  empty: {
    fontSize: 15,
    lineHeight: 20,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 16,
    gap: 8,
    shadowOpacity: 0.06,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  rowCopy: {
    flex: 1,
    gap: 2,
  },
  restaurant: {
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  dropoff: {
    fontSize: 13,
    lineHeight: 18,
  },
  waiting: {
    fontSize: 13,
    lineHeight: 18,
  },
  rowMeta: {
    alignItems: 'flex-end',
    gap: 8,
  },
  // The payout leads the row: it is the number a walker scans first.
  payout: {
    fontSize: 17,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  detourPill: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  detourText: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  hideButton: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
