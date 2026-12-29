import { ThemeColors } from '@/constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import { memo } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import { Text } from '@/components/AppText';

export const BASE_EARNING_CENTS = 249;

export type EarningsDelivery = {
  id: string;
  dropoffName: string;
  completedAt: string;
  tipAmountCents: number;
};

function formatCents(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function formatCompletedAt(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Just now';

  const diffMs = Date.now() - date.getTime();
  if (diffMs < 60_000) return 'Just now';
  if (diffMs < 60 * 60_000) return `${Math.max(1, Math.round(diffMs / 60_000))} min ago`;

  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const startOfYesterday = new Date(startOfToday);
  startOfYesterday.setDate(startOfYesterday.getDate() - 1);

  if (date >= startOfToday) return `Today, ${time}`;
  if (date >= startOfYesterday) return `Yesterday, ${time}`;

  const day = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `${day}, ${time}`;
}

export type EarningsSummaryProps = {
  colors: ThemeColors;
  elevation?: ViewStyle;
  totalEarnedCents: number;
  deliveryFeesCents: number;
  tipsEarnedCents: number;
  deliveryCount: number;
};

function earningsEqual(prev: EarningsSummaryProps, next: EarningsSummaryProps) {
  return (
    prev.totalEarnedCents === next.totalEarnedCents &&
    prev.deliveryFeesCents === next.deliveryFeesCents &&
    prev.tipsEarnedCents === next.tipsEarnedCents &&
    prev.deliveryCount === next.deliveryCount &&
    prev.colors === next.colors
  );
}

function EarningsSummaryView({
  colors,
  elevation,
  totalEarnedCents,
  deliveryFeesCents,
  tipsEarnedCents,
  deliveryCount,
}: EarningsSummaryProps) {
  return (
    <View style={styles.block}>
      <Text style={[styles.sectionLabel, { color: colors.text }]}>Earnings & stats</Text>
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
        <View style={styles.metrics}>
          <View style={[styles.metric, { backgroundColor: colors.successSoft }]}>
            <Text style={[styles.amount, { color: colors.success }]}>{formatCents(totalEarnedCents)}</Text>
            <Text style={[styles.caption, { color: colors.success }]}>Total</Text>
          </View>
          <View style={[styles.metric, { backgroundColor: colors.accentSoft }]}>
            <Text style={[styles.amount, { color: colors.accentText }]}>{deliveryCount}</Text>
            <Text style={[styles.caption, { color: colors.accentText }]}>
              {deliveryCount === 1 ? 'Delivery' : 'Deliveries'}
            </Text>
          </View>
        </View>
        <View style={[styles.breakdown, { borderTopColor: colors.border }]}>
          <View style={styles.breakdownRow}>
            <Text style={[styles.priceLabel, { color: colors.muted }]}>Delivery fees</Text>
            <Text style={[styles.priceValue, { color: colors.text }]}>
              {formatCents(deliveryFeesCents)}
            </Text>
          </View>
          <View style={styles.breakdownRow}>
            <Text style={[styles.priceLabel, { color: colors.muted }]}>Tips</Text>
            <Text style={[styles.priceValue, { color: colors.text }]}>{formatCents(tipsEarnedCents)}</Text>
          </View>
        </View>
      </View>
    </View>
  );
}

export const EarningsSummary = memo(EarningsSummaryView, earningsEqual);

type HistoryRowProps = {
  delivery: EarningsDelivery;
  colors: ThemeColors;
  elevation?: ViewStyle;
};

function historyRowEqual(prev: HistoryRowProps, next: HistoryRowProps) {
  return (
    prev.delivery.id === next.delivery.id &&
    prev.delivery.dropoffName === next.delivery.dropoffName &&
    prev.delivery.completedAt === next.delivery.completedAt &&
    prev.delivery.tipAmountCents === next.delivery.tipAmountCents &&
    prev.colors === next.colors
  );
}

export const EarningsHistoryRow = memo(function EarningsHistoryRow({
  delivery,
  colors,
  elevation,
}: HistoryRowProps) {
  return (
    <View style={[styles.historyRow, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
      <View style={[styles.iconChip, { backgroundColor: colors.inputBg }]}>
        <Ionicons name="navigate-outline" size={18} color={colors.muted} />
      </View>
      <View style={styles.historyCopy}>
        <Text style={[styles.historyTitle, { color: colors.text }]}>{delivery.dropoffName}</Text>
        <Text style={[styles.historyTime, { color: colors.muted }]}>
          {formatCompletedAt(delivery.completedAt)}
        </Text>
      </View>
      <View style={styles.historyPayouts}>
        <View style={[styles.earnBadge, { backgroundColor: colors.successSoft }]}>
          <Text style={[styles.earnBadgeText, { color: colors.success }]}>
            +{formatCents(BASE_EARNING_CENTS)}
          </Text>
        </View>
        {delivery.tipAmountCents > 0 ? (
          <View style={[styles.earnBadge, { backgroundColor: colors.warningSoft }]}>
            <Text style={[styles.earnBadgeText, { color: colors.warning }]}>
              +{formatCents(delivery.tipAmountCents)} tip
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}, historyRowEqual);

export const EARNINGS_ROW_HEIGHT = 78;

export function EarningsEmptyState({ colors }: { colors: ThemeColors }) {
  return (
    <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Text style={[styles.emptyText, { color: colors.muted }]}>
        Completed campus drops will show up here with your +{formatCents(BASE_EARNING_CENTS)} payout.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  block: {
    marginTop: 28,
  },
  sectionLabel: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.3,
    marginBottom: 10,
  },
  card: {
    padding: 18,
    borderRadius: 16,
    borderWidth: 1,
  },
  metrics: {
    flexDirection: 'row',
    gap: 10,
  },
  metric: {
    flex: 1,
    borderRadius: 16,
    paddingVertical: 16,
    paddingHorizontal: 14,
  },
  amount: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.5,
  },
  caption: {
    fontSize: 13,
    fontWeight: '600',
    marginTop: 4,
  },
  breakdown: {
    marginTop: 16,
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  breakdownRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  priceLabel: {
    fontSize: 14,
  },
  priceValue: {
    fontSize: 14,
    fontWeight: '600',
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1,
    marginTop: 10,
    minHeight: EARNINGS_ROW_HEIGHT,
  },
  iconChip: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyCopy: {
    flex: 1,
  },
  historyTitle: {
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  historyTime: {
    fontSize: 13,
    marginTop: 2,
  },
  historyPayouts: {
    alignItems: 'flex-end',
    gap: 6,
  },
  earnBadge: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  earnBadgeText: {
    fontSize: 13,
    fontWeight: '700',
  },
  emptyCard: {
    marginTop: 10,
    borderWidth: 1,
    borderRadius: 16,
    padding: 16,
  },
  emptyText: {
    fontSize: 14,
    lineHeight: 20,
  },
});
