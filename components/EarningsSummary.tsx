import { theme, ThemeColors } from '@/constants/Colors';
import { formatRelativeDate } from '@/lib/formatDate';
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
  return formatRelativeDate(iso) || 'Just now';
}

export type EarningsSummaryProps = {
  colors: ThemeColors;
  elevation?: ViewStyle;
  totalEarnedCents: number;
  deliveryFeesCents: number;
  tipsEarnedCents: number;
  deliveryCount: number;
  /**
   * False when the big stat tiles already live elsewhere (the profile
   * bento grid) — then only the fees/tips breakdown renders.
   */
  showMetrics?: boolean;
};

function earningsEqual(prev: EarningsSummaryProps, next: EarningsSummaryProps) {
  return (
    prev.totalEarnedCents === next.totalEarnedCents &&
    prev.deliveryFeesCents === next.deliveryFeesCents &&
    prev.tipsEarnedCents === next.tipsEarnedCents &&
    prev.deliveryCount === next.deliveryCount &&
    prev.showMetrics === next.showMetrics &&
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
  showMetrics = true,
}: EarningsSummaryProps) {
  return (
    <View style={[styles.block, !showMetrics && styles.blockCompact]}>
      {showMetrics ? (
        <Text style={[styles.sectionLabel, { color: colors.text }]}>Earnings & stats</Text>
      ) : null}
      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.card,
            borderColor: colors.border,
            shadowColor: colors.shadow,
          },
          elevation,
        ]}
      >
        {showMetrics ? (
          <View style={styles.metrics}>
            {/* Duotone: near-black total tile + orange deliveries tile. */}
            <View style={[styles.metric, { backgroundColor: colors.tileDark }]}>
              <Text style={[styles.amount, { color: '#FFFFFF' }]}>{formatCents(totalEarnedCents)}</Text>
              <Text style={[styles.caption, { color: 'rgba(255,255,255,0.75)' }]}>Total</Text>
            </View>
            <View
              style={[
                styles.metric,
                { backgroundColor: colors.accent, shadowColor: colors.shadowAccent },
              ]}
            >
              <Text style={[styles.amount, { color: '#FFFFFF' }]}>{deliveryCount}</Text>
              <Text style={[styles.caption, { color: 'rgba(255,255,255,0.85)' }]}>
                {deliveryCount === 1 ? 'Delivery' : 'Deliveries'}
              </Text>
            </View>
          </View>
        ) : null}
        <View
          style={[
            styles.breakdown,
            { borderTopColor: colors.border },
            !showMetrics && styles.breakdownFlat,
          ]}
        >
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
    <View
      style={[
        styles.historyRow,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
          shadowColor: colors.shadow,
        },
        elevation,
      ]}
    >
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
        <View style={[styles.earnBadge, { backgroundColor: colors.tileDark }]}>
          <Text style={[styles.earnBadgeText, { color: '#FFFFFF' }]}>
            +{formatCents(BASE_EARNING_CENTS)}
          </Text>
        </View>
        {delivery.tipAmountCents > 0 ? (
          <View style={[styles.earnBadge, { backgroundColor: colors.accentSoft }]}>
            <Text style={[styles.earnBadgeText, { color: colors.accentText }]}>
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
    <View
      style={[
        styles.emptyCard,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
          shadowColor: colors.shadow,
        },
      ]}
    >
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
  blockCompact: {
    marginTop: 0,
  },
  sectionLabel: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.3,
    marginBottom: 10,
  },
  card: {
    padding: 18,
    borderRadius: theme.light.cardRadius,
    borderWidth: 1,
    shadowOpacity: 0.05,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  metrics: {
    flexDirection: 'row',
    gap: 10,
  },
  metric: {
    flex: 1,
    // Nested inside the card: smaller inner radius than the card's outer.
    borderRadius: theme.light.cardInnerRadius,
    paddingVertical: 16,
    paddingHorizontal: 14,
    shadowOpacity: 0.12,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  amount: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.5,
    fontVariant: ['tabular-nums'],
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
  breakdownFlat: {
    marginTop: 0,
    paddingTop: 0,
    borderTopWidth: 0,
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
    fontVariant: ['tabular-nums'],
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: theme.light.cardRadius,
    borderWidth: 1,
    marginTop: 10,
    minHeight: EARNINGS_ROW_HEIGHT,
    shadowOpacity: 0.05,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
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
    fontVariant: ['tabular-nums'],
  },
  emptyCard: {
    marginTop: 10,
    borderWidth: 1,
    borderRadius: theme.light.cardRadius,
    padding: 16,
    shadowOpacity: 0.05,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  emptyText: {
    fontSize: 14,
    lineHeight: 20,
  },
});
