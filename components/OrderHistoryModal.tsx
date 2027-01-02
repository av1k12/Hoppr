import CachedImage from '@/components/CachedImage';
import EnterFade from '@/components/EnterFade';
import { useColorScheme } from '@/components/useColorScheme';
import { theme, ThemeColors } from '@/constants/Colors';
import { formatRelativeDate } from '@/lib/formatDate';
import { recentOrderFromOrder, type RecentOrder } from '@/lib/reorder';
import { supabase } from '@/lib/supabase';
import { Order, OrderStatus } from '@/types/database';
import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import * as Haptics from 'expo-haptics';
import { memo, useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Text } from '@/components/AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type HistoryRow = {
  order: Order;
  restaurantName: string;
  dropoffName: string;
  walker: { full_name: string | null } | null;
};

function courierDisplayName(fullName: string | null | undefined) {
  const first = fullName?.trim().split(/\s+/)[0];
  return first || 'Your Courier';
}

function formatCents(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function formatOrderWhen(iso: string) {
  return formatRelativeDate(iso) || 'Unknown date';
}

function orderTotalCents(order: Order) {
  return (
    (order.base_delivery_fee ?? 0) +
    (order.detour_fee ?? 0) +
    (order.platform_fee ?? 0) +
    (order.tip_amount ?? 0)
  );
}

function statusTone(status: OrderStatus, colors: ThemeColors) {
  if (status === 'delivered') {
    return { label: 'Delivered', bg: colors.successSoft, fg: colors.success };
  }
  return { label: 'Cancelled', bg: colors.errorSoft, fg: colors.error };
}

export function OrderHistoryHeaderButton({ onPress }: { onPress: () => void }) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];

  return (
    <Pressable
      onPress={onPress}
      hitSlop={10}
      style={({ pressed }) => [styles.headerHit, pressed && styles.headerPressed]}
      accessibilityRole="button"
      accessibilityLabel="Open order history and receipts"
    >
      <View style={[styles.headerIcon, { backgroundColor: colors.inputBg, borderColor: colors.border }]}>
        <Ionicons name="receipt-outline" size={16} color={colors.text} />
      </View>
    </Pressable>
  );
}

export default function OrderHistoryModal({
  visible,
  onClose,
  onReorder,
}: {
  visible: boolean;
  onClose: () => void;
  /** One-tap reorder for a delivered order; the Order tab prefills it. */
  onReorder?: (recent: RecentOrder) => void;
}) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [selected, setSelected] = useState<HistoryRow | null>(null);
  const [photoUri, setPhotoUri] = useState<string | null>(null);

  const handleSelectRow = useCallback((row: HistoryRow) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSelected(row);
  }, []);

  const renderHistoryItem = useCallback(
    ({ item }: { item: HistoryRow }) => (
      <HistoryOrderRow row={item} colors={colors} onPress={() => handleSelectRow(item)} />
    ),
    [colors, handleSelectRow]
  );

  useEffect(() => {
    if (!visible) {
      setSelected(null);
      setPhotoUri(null);
      return;
    }
    loadHistory();
  }, [visible]);

  async function loadHistory() {
    setLoading(true);
    setLoadError(false);
    try {
      const { data: userData } = await supabase.auth.getUser();
      if (!userData?.user) {
        setRows([]);
        return;
      }

      const { data, error } = await supabase
        .from('orders')
        .select('*')
        .eq('requester_id', userData.user.id)
        .in('status', ['delivered', 'cancelled'])
        .order('created_at', { ascending: false });

      if (error) throw error;

      const orders = (data ?? []) as Order[];
      const restaurantIds = [
        ...new Set(orders.map((order) => order.restaurant_id).filter((id): id is string => Boolean(id))),
      ];
      const dropoffIds = [
        ...new Set(orders.map((order) => order.dropoff_node_id).filter((id): id is string => Boolean(id))),
      ];
      const walkerIds = [...new Set(orders.map((order) => order.walker_id).filter(Boolean))] as string[];

      const [restaurantsResult, nodesResult, walkersResult] = await Promise.all([
        restaurantIds.length
          ? supabase.from('restaurants').select('id, name').in('id', restaurantIds)
          : Promise.resolve({ data: [] as Array<{ id: string; name: string }> }),
        dropoffIds.length
          ? supabase.from('campus_nodes').select('id, name').in('id', dropoffIds)
          : Promise.resolve({ data: [] as Array<{ id: string; name: string }> }),
        walkerIds.length
          ? supabase.rpc('get_profile_names', { p_ids: walkerIds })
          : Promise.resolve({
              data: [] as Array<{ id: string; full_name: string | null }>,
            }),
      ]);

      const restaurantNames = new Map(
        (restaurantsResult.data ?? []).map((row) => [row.id, row.name])
      );
      const dropoffNames = new Map((nodesResult.data ?? []).map((row) => [row.id, row.name]));
      const walkers = new Map(
        (
          (walkersResult.data ?? []) as Array<{
            id: string;
            full_name: string | null;
          }>
        ).map((row) => [
          row.id,
          {
            full_name: row.full_name ?? null,
          },
        ])
      );

      setRows(
        orders.map((order) => ({
          order,
          restaurantName:
            order.restaurant_name?.trim() ||
            (order.restaurant_id ? restaurantNames.get(order.restaurant_id) : undefined) ||
            'Restaurant',
          dropoffName:
            order.dropoff_name?.trim() ||
            (order.dropoff_node_id ? dropoffNames.get(order.dropoff_node_id) : undefined) ||
            'Campus dropoff',
          walker: order.walker_id ? walkers.get(order.walker_id) ?? null : null,
        }))
      );
    } catch {
      setRows([]);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
        <EnterFade>
          <View style={[styles.screen, { backgroundColor: colors.background, paddingTop: insets.top + 8 }]}>
            <View style={styles.header}>
              {selected ? (
                <TouchableOpacity
                  onPress={() => setSelected(null)}
                  hitSlop={10}
                  activeOpacity={0.7}
                  style={[styles.headerIcon, { backgroundColor: colors.inputBg, borderColor: colors.border }]}
                >
                  <Ionicons name="chevron-back" size={18} color={colors.text} />
                </TouchableOpacity>
              ) : (
                <View style={styles.headerSpacer} />
              )}
              <Text style={[styles.title, { color: colors.text }]}>
                {selected ? 'Receipt' : 'Past orders'}
              </Text>
              <TouchableOpacity
                onPress={onClose}
                hitSlop={10}
                activeOpacity={0.7}
                style={[styles.headerIcon, { backgroundColor: colors.inputBg, borderColor: colors.border }]}
              >
                <Ionicons name="close" size={16} color={colors.text} />
              </TouchableOpacity>
            </View>

          {loading ? (
            <View style={styles.centered}>
              <ActivityIndicator size="large" color={colors.accent} />
              <Text style={[styles.emptyCopy, { color: colors.muted }]}>Loading receipts…</Text>
            </View>
          ) : loadError ? (
            <View style={styles.centered}>
              <View style={[styles.emptyGlyph, { backgroundColor: colors.accentSoft }]}>
                <Ionicons name="cloud-offline-outline" size={36} color={colors.accent} />
              </View>
              <Text style={[styles.emptyTitle, { color: colors.text }]}>Couldn’t load past orders</Text>
              <Text style={[styles.emptyCopy, { color: colors.muted }]}>
                Check your connection and try again.
              </Text>
              <TouchableOpacity
                onPress={loadHistory}
                activeOpacity={0.85}
                style={[styles.retryButton, { backgroundColor: colors.buttonBg }]}
              >
                <Text style={[styles.retryButtonText, { color: colors.buttonText }]}>Try again</Text>
              </TouchableOpacity>
            </View>
          ) : selected ? (
            <ReceiptDetail
              row={selected}
              colors={colors}
              onOpenPhoto={setPhotoUri}
              onReorder={onReorder}
            />
          ) : rows.length === 0 ? (
            <View style={styles.centered}>
              <View style={[styles.emptyGlyph, { backgroundColor: colors.accentSoft }]}>
                <Ionicons name="receipt-outline" size={36} color={colors.accent} />
              </View>
              <Text style={[styles.emptyTitle, { color: colors.text }]}>No past orders yet</Text>
              <Text style={[styles.emptyCopy, { color: colors.muted }]}>
                Completed and cancelled campus drops will show up here with a receipt you can reopen anytime.
              </Text>
            </View>
          ) : (
            <FlashList
              data={rows}
              keyExtractor={(row) => row.order.id}
              renderItem={renderHistoryItem}
              contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 24 }}
              showsVerticalScrollIndicator={false}
            />
          )}
          </View>
        </EnterFade>
      </Modal>

      <Modal visible={Boolean(photoUri)} transparent animationType="fade" onRequestClose={() => setPhotoUri(null)}>
        <Pressable style={styles.lightbox} onPress={() => setPhotoUri(null)}>
          {photoUri ? (
            <CachedImage
              uri={photoUri}
              style={styles.lightboxImage}
              contentFit="contain"
              highPriority
            />
          ) : null}
        </Pressable>
      </Modal>
    </>
  );
}

const HistoryOrderRow = memo(function HistoryOrderRow({
  row,
  colors,
  onPress,
}: {
  row: HistoryRow;
  colors: ThemeColors;
  onPress: () => void;
}) {
  const tone = statusTone(row.order.status, colors);
  const total = orderTotalCents(row.order);

  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.85}
      style={[
        styles.row,
        { backgroundColor: colors.card, borderColor: colors.border, shadowColor: colors.shadow },
      ]}
    >
      <View style={styles.rowTop}>
        <Text style={[styles.rowTitle, { color: colors.text }]} numberOfLines={1}>
          {row.restaurantName}
        </Text>
        <View style={[styles.pill, { backgroundColor: tone.bg }]}>
          <Text style={[styles.pillText, { color: tone.fg }]}>{tone.label}</Text>
        </View>
      </View>
      <Text style={[styles.rowMeta, { color: colors.muted }]} numberOfLines={1}>
        {row.dropoffName}
      </Text>
      <Text style={[styles.rowMeta, { color: colors.hint }]}>
        {formatOrderWhen(row.order.created_at)}
      </Text>
      <View style={styles.rowFooter}>
        <StarRow rating={row.order.rating} colors={colors} />
        <Text style={[styles.rowTotal, { color: colors.text }]}>{formatCents(total)}</Text>
      </View>
    </TouchableOpacity>
  );
});

function StarRow({
  rating,
  colors,
}: {
  rating: number | null | undefined;
  colors: ThemeColors;
}) {
  if (rating == null || typeof rating !== 'number' || rating < 1 || rating > 5) {
    return <Text style={[styles.unrated, { color: colors.hint }]}>Unrated</Text>;
  }

  return (
    <View style={styles.stars}>
      {[1, 2, 3, 4, 5].map((value) => (
        <Ionicons
          key={value}
          name={value <= rating ? 'star' : 'star-outline'}
          size={13}
          color={value <= rating ? colors.warning : colors.hint}
        />
      ))}
    </View>
  );
}

function ReceiptDetail({
  row,
  colors,
  onOpenPhoto,
  onReorder,
}: {
  row: HistoryRow;
  colors: ThemeColors;
  onOpenPhoto: (uri: string) => void;
  onReorder?: (recent: RecentOrder) => void;
}) {
  const order = row.order;
  const tip = order.tip_amount ?? 0;
  const total = orderTotalCents(order);
  const tone = statusTone(order.status, colors);
  const courierName = courierDisplayName(row.walker?.full_name);

  return (
    <ScrollView
      contentContainerStyle={styles.detailContent}
      showsVerticalScrollIndicator={false}
    >
      {order.status === 'delivered' && onReorder ? (
        <TouchableOpacity
          onPress={() => {
            const recent = recentOrderFromOrder(order);
            if (recent) onReorder(recent);
          }}
          activeOpacity={0.85}
          style={[styles.reorderButton, { backgroundColor: colors.buttonBg }]}
        >
          <Ionicons name="refresh-outline" size={18} color={colors.buttonText} />
          <Text style={[styles.reorderButtonText, { color: colors.buttonText }]}>
            Order again
          </Text>
        </TouchableOpacity>
      ) : null}
      <View
        style={[
          styles.detailCard,
          { backgroundColor: colors.card, borderColor: colors.border, shadowColor: colors.shadow },
        ]}
      >
        <View style={[styles.pill, { backgroundColor: tone.bg, alignSelf: 'flex-start' }]}>
          <Text style={[styles.pillText, { color: tone.fg }]}>{tone.label}</Text>
        </View>
        <Text style={[styles.detailTitle, { color: colors.text }]}>{row.restaurantName}</Text>
        <Text style={[styles.rowMeta, { color: colors.muted }]}>{row.dropoffName}</Text>
        <Text style={[styles.rowMeta, { color: colors.hint }]}>{formatOrderWhen(order.created_at)}</Text>
        <StarRow rating={order.rating} colors={colors} />
        {order.review_comment ? (
          <Text style={[styles.review, { color: colors.muted }]}>“{order.review_comment}”</Text>
        ) : null}
      </View>

      {order.dropoff_photo_url ? (
        <TouchableOpacity
          onPress={() => onOpenPhoto(order.dropoff_photo_url!)}
          activeOpacity={0.9}
          style={[styles.photoWrap, { borderColor: colors.border }]}
        >
          <CachedImage uri={order.dropoff_photo_url} style={styles.photo} highPriority />
          <View style={[styles.photoHint, { backgroundColor: colors.card }]}>
            <Ionicons name="expand-outline" size={14} color={colors.muted} />
            <Text style={[styles.rowMeta, { color: colors.muted }]}>Tap to enlarge</Text>
          </View>
        </TouchableOpacity>
      ) : (
        <View style={[styles.photoPlaceholder, { borderColor: colors.border, backgroundColor: colors.inputBg }]}>
          <Ionicons name="image-outline" size={22} color={colors.hint} />
          <Text style={[styles.rowMeta, { color: colors.muted }]}>No dropoff photo</Text>
        </View>
      )}

      <View
        style={[
          styles.detailCard,
          { backgroundColor: colors.card, borderColor: colors.border, shadowColor: colors.shadow },
        ]}
      >
        <Text style={[styles.sectionLabel, { color: colors.text }]}>Receipt</Text>
        <ReceiptLine label="Delivery fee" value={formatCents(order.base_delivery_fee)} colors={colors} />
        <ReceiptLine label="Service fee" value={formatCents(order.platform_fee)} colors={colors} />
        {order.detour_fee > 0 ? (
          <ReceiptLine label="Extra distance" value={formatCents(order.detour_fee)} colors={colors} />
        ) : null}
        <ReceiptLine label="Tip" value={formatCents(tip)} colors={colors} />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <ReceiptLine label="Total" value={formatCents(total)} colors={colors} strong />
      </View>

      <View
        style={[
          styles.detailCard,
          { backgroundColor: colors.card, borderColor: colors.border, shadowColor: colors.shadow },
        ]}
      >
        <Text style={[styles.sectionLabel, { color: colors.text }]}>Your Hopper</Text>
        {row.walker ? (
          <Text style={[styles.detailTitle, { color: colors.text }]}>{courierName}</Text>
        ) : (
          <Text style={[styles.rowMeta, { color: colors.muted }]}>
            No Hopper was assigned to this order.
          </Text>
        )}
      </View>
    </ScrollView>
  );
}

function ReceiptLine({
  label,
  value,
  colors,
  strong,
}: {
  label: string;
  value: string;
  colors: ThemeColors;
  strong?: boolean;
}) {
  return (
    <View style={styles.receiptRow}>
      <Text style={[strong ? styles.totalLabel : styles.rowMeta, { color: strong ? colors.text : colors.muted }]}>
        {label}
      </Text>
      <Text
        style={[
          strong ? styles.totalLabel : styles.receiptValue,
          { color: colors.text },
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    marginBottom: 16,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  headerHit: {
    marginLeft: 12,
  },
  headerPressed: {
    opacity: 0.7,
  },
  headerIcon: {
    width: 34,
    height: 34,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerSpacer: {
    width: 34,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 36,
    gap: 10,
  },
  emptyGlyph: {
    width: 84,
    height: 84,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  emptyTitle: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  emptyCopy: {
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
  },
  retryButton: {
    marginTop: 8,
    minHeight: 48,
    paddingHorizontal: 24,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryButtonText: {
    fontSize: 15,
    fontWeight: '700',
  },
  reorderButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 52,
    borderRadius: theme.light.cardRadius,
    marginBottom: 14,
  },
  reorderButtonText: {
    fontSize: 16,
    fontWeight: '700',
  },
  row: {
    borderWidth: 1,
    borderRadius: theme.light.cardRadius,
    padding: 14,
    marginBottom: 12,
    shadowOpacity: 0.05,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 4,
  },
  rowTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  rowMeta: {
    fontSize: 13,
    marginTop: 2,
  },
  rowFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
  },
  rowTotal: {
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  pill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  pillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  stars: {
    flexDirection: 'row',
    gap: 2,
  },
  unrated: {
    fontSize: 12,
    fontWeight: '600',
  },
  detailContent: {
    paddingHorizontal: 20,
    paddingBottom: 32,
  },
  detailCard: {
    borderWidth: 1,
    borderRadius: theme.light.cardRadius,
    padding: 16,
    marginBottom: 14,
    gap: 4,
    shadowOpacity: 0.05,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  detailTitle: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3,
    marginTop: 8,
  },
  sectionLabel: {
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 8,
  },
  review: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 8,
  },
  receiptRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
  },
  receiptValue: {
    fontSize: 13,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  totalLabel: {
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 6,
  },
  photoWrap: {
    borderWidth: 1,
    borderRadius: theme.light.cardRadius,
    overflow: 'hidden',
    marginBottom: 14,
  },
  photo: {
    width: '100%',
    height: 180,
  },
  photoHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  photoPlaceholder: {
    height: 120,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginBottom: 14,
  },
  lightbox: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  lightboxImage: {
    width: '100%',
    height: '80%',
  },
});
