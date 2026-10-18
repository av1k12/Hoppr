import { ActiveOrderCard } from '@/components/ActiveOrderCard';
import CachedImage from '@/components/CachedImage';
import { useRealtimeReconnect } from '@/hooks/useRealtimeReconnect';
import { useWalkerLiveLocation } from '@/hooks/useWalkerLiveLocation';
import { playAlertSound, playCompleteSound, playSuccessSound } from '@/lib/audio';
import { parseGeoPoint } from '@/lib/geo';
import { alertIfOffline } from '@/lib/network';
import { removeRealtimeChannel } from '@/lib/realtime';
import { supabase } from '@/lib/supabase';
import type { RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import { useAppStore } from '@/stores/app';
import { CampusNode, Order, OrderMessage, OrderStatus, Restaurant } from '@/types/database';
import { useColorScheme } from '@/components/useColorScheme';
import OrderChatModal from '@/components/OrderChatModal';
import SafetySheetModal from '@/components/SafetySheetModal';
import OrderHistoryModal, { OrderHistoryHeaderButton } from '@/components/OrderHistoryModal';
import { theme, ThemeColors } from '@/constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useFocusEffect, useNavigation } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const BASE_DELIVERY_FEE_CENTS = 300;
const PLATFORM_FEE_CENTS = 99;
const DETOUR_FEE_CENTS = 0;
const TOTAL_FEE_CENTS = BASE_DELIVERY_FEE_CENTS + PLATFORM_FEE_CENTS + DETOUR_FEE_CENTS;

const TIP_PRESETS = [
  { key: '1', cents: 100, label: '$1.00' },
  { key: '2', cents: 200, label: '$2.00' },
  { key: '3', cents: 300, label: '$3.00' },
  { key: 'custom', cents: null, label: 'Custom' },
] as const;

type TipPresetKey = (typeof TIP_PRESETS)[number]['key'];
const MAX_CUSTOM_TIP_CENTS = 5000;

function parseTipCents(text: string): number | null {
  const cleaned = text.replace(/[^0-9.]/g, '');
  if (!cleaned) return null;
  const dollars = Number(cleaned);
  if (!Number.isFinite(dollars) || dollars < 0) return null;
  return Math.min(MAX_CUSTOM_TIP_CENTS, Math.round(dollars * 100));
}

const ACTIVE_ORDER_STATUSES: OrderStatus[] = ['pending_match', 'matched', 'picked_up'];

const TIMELINE_STEPS: { key: OrderStatus; label: string }[] = [
  { key: 'pending_match', label: 'Placed' },
  { key: 'matched', label: 'Matched' },
  { key: 'picked_up', label: 'On the way' },
  { key: 'delivered', label: 'Delivered' },
];

const DORM_ARRIVAL_MESSAGE = "I've arrived at the dorm. Please share your 4-digit PIN.";

function formatCents(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function generatePickupCode() {
  return String(Math.floor(Math.random() * 10000)).padStart(4, '0');
}

type PaymentMethod = 'apple_pay' | 'test_card';

function statusMeta(status: OrderStatus) {
  switch (status) {
    case 'pending_match':
      return { label: 'Finding a courier', tone: 'warning' as const };
    case 'matched':
      return { label: 'Courier matched', tone: 'info' as const };
    case 'picked_up':
      return { label: 'On the way', tone: 'info' as const };
    case 'delivered':
      return { label: 'Delivered', tone: 'success' as const };
    default:
      return { label: 'Cancelled', tone: 'warning' as const };
  }
}

function requesterStatusCopy(status: OrderStatus) {
  switch (status) {
    case 'pending_match':
      return 'We’re looking for a courier already walking your way.';
    case 'matched':
      return 'A courier is heading to pickup. They’ll claim the bag under your pickup name.';
    case 'picked_up':
      return 'Your food is on the way. You’ll share a 4-digit PIN when they arrive.';
    default:
      return 'Tracking updates live.';
  }
}

function timelineIndex(status: OrderStatus) {
  const index = TIMELINE_STEPS.findIndex((step) => step.key === status);
  return index === -1 ? 0 : index;
}

type ActiveOrderView = {
  order: Order;
  restaurantName: string;
  dropoffName: string;
  restaurantPoint: ReturnType<typeof parseGeoPoint>;
  dropoffPoint: ReturnType<typeof parseGeoPoint>;
};

async function hydrateActiveOrder(order: Order): Promise<ActiveOrderView> {
  const [restaurantResult, dropoffResult] = await Promise.all([
    supabase.from('restaurants').select('name, location').eq('id', order.restaurant_id).single(),
    supabase.from('campus_nodes').select('name, location').eq('id', order.dropoff_node_id).single(),
  ]);

  return {
    order,
    restaurantName: restaurantResult.data?.name ?? 'Restaurant',
    dropoffName: dropoffResult.data?.name ?? 'Campus dropoff',
    restaurantPoint: parseGeoPoint(restaurantResult.data?.location),
    dropoffPoint: parseGeoPoint(dropoffResult.data?.location),
  };
}

function cardElevation(colors: ThemeColors, isDark: boolean) {
  return Platform.select({
    ios: {
      shadowColor: colors.shadow,
      shadowOpacity: isDark ? 0.35 : 0.07,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 8 },
    },
    android: { elevation: 3 },
    default: {},
  });
}

function StatusBadge({
  label,
  tone,
  colors,
}: {
  label: string;
  tone: 'info' | 'warning' | 'success';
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
                <View
                  style={[
                    styles.timelineLine,
                    { backgroundColor: index < activeIndex ? colors.accent : colors.track },
                  ]}
                />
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

export default function RequesterScreen() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const isDark = colorScheme === 'dark';
  const insets = useSafeAreaInsets();
  const elevation = cardElevation(colors, isDark);

  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [nodes, setNodes] = useState<CampusNode[]>([]);
  const [selectedRestaurantId, setSelectedRestaurantId] = useState<string | null>(null);
  const [selectedDropoffId, setSelectedDropoffId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [checkoutVisible, setCheckoutVisible] = useState(false);
  const [pickupName, setPickupName] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('apple_pay');
  const [activeOrder, setActiveOrder] = useState<ActiveOrderView | null>(null);
  const [chatVisible, setChatVisible] = useState(false);
  const [rating, setRating] = useState(0);
  const [selectedTipKey, setSelectedTipKey] = useState<TipPresetKey | null>(null);
  const [customTipText, setCustomTipText] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const walkerPoint = useWalkerLiveLocation(activeOrder?.order.walker_id);
  const userId = useAppStore((state) => state.userId);
  const { isConnected, realtimeEpoch } = useRealtimeReconnect();
  const dropoffTouchedRef = useRef(false);
  const [historyVisible, setHistoryVisible] = useState(false);
  const [safetyVisible, setSafetyVisible] = useState(false);
  const [courierArrived, setCourierArrived] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const activeOrderRef = useRef<ActiveOrderView | null>(null);
  const navigation = useNavigation();

  useEffect(() => {
    activeOrderRef.current = activeOrder;
  }, [activeOrder]);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerLeft: () => (
        <OrderHistoryHeaderButton onPress={() => setHistoryVisible(true)} />
      ),
    });
  }, [navigation]);

  useEffect(() => {
    bootstrap();
  }, []);

  useEffect(() => {
    if (userId) return;
    setActiveOrder(null);
    setChatVisible(false);
    setSafetyVisible(false);
    setCheckoutVisible(false);
    setPickupName('');
    setCourierArrived(false);
    setCancelling(false);
    setSelectedRestaurantId(null);
    setSelectedDropoffId(null);
    dropoffTouchedRef.current = false;
    resetFeedbackForm();
  }, [userId]);

  const applyIncomingOrder = useCallback(async (next: Order) => {
    if (!next?.id) return;

    if (next.status === 'cancelled') {
      setChatVisible(false);
      setSafetyVisible(false);
      setCourierArrived(false);
      setActiveOrder((current) => (current?.order.id === next.id ? null : current));
      return;
    }

    const current = activeOrderRef.current;
    const sameOrder = Boolean(current && current.order.id === next.id);
    if (
      sameOrder &&
      current &&
      current.order.status === next.status &&
      current.order.walker_id === next.walker_id
    ) {
      return;
    }
    if (
      !sameOrder &&
      next.status !== 'pending_match' &&
      next.status !== 'matched' &&
      next.status !== 'picked_up' &&
      next.status !== 'delivered'
    ) {
      return;
    }

    const previousStatus = sameOrder && current ? current.order.status : undefined;
    const becameMatched = next.status === 'matched' && previousStatus !== 'matched';
    const becamePickedUp = next.status === 'picked_up' && previousStatus !== 'picked_up';
    const becameDelivered = next.status === 'delivered' && previousStatus !== 'delivered';
    if (becamePickedUp) {
      playAlertSound();
    }
    if (becameDelivered) {
      playCompleteSound();
    }
    if (becameMatched || becamePickedUp || becameDelivered) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }

    if (sameOrder) {
      setActiveOrder((existing) => {
        if (!existing || existing.order.id !== next.id) return existing;
        return { ...existing, order: { ...existing.order, ...next } };
      });
    }
    setActiveOrder(await hydrateActiveOrder(next));
  }, []);

  const fetchActiveOrder = useCallback(async (options?: { silent?: boolean }) => {
    const { data: userData } = await supabase.auth.getUser();
    if (!userData?.user) return;

    const { data, error } = await supabase
      .from('orders')
      .select('*')
      .eq('requester_id', userData.user.id)
      .in('status', ACTIVE_ORDER_STATUSES)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      if (!options?.silent) {
        Alert.alert('Error', 'Failed to load your active order: ' + error.message);
      }
      return;
    }

    if (data) {
      await applyIncomingOrder(data as Order);
      return;
    }

    setActiveOrder((current) => (current?.order.status === 'delivered' ? current : null));
  }, [applyIncomingOrder]);

  useFocusEffect(
    useCallback(() => {
      void fetchActiveOrder({ silent: true });
      if (activeOrderRef.current || dropoffTouchedRef.current || nodes.length === 0) return;
      applySavedDefaultDorm(nodes);
    }, [nodes, fetchActiveOrder])
  );

  const handleOrderRealtime = useCallback(
    (payload: RealtimePostgresChangesPayload<Order>) => {
      const next = payload.new as Order;
      void applyIncomingOrder(next);
    },
    [applyIncomingOrder]
  );

  const openChat = useCallback(() => setChatVisible(true), []);
  const openSafety = useCallback(() => setSafetyVisible(true), []);

  useEffect(() => {
    if (!userId) return;

    const channel = supabase
      .channel(`requester-orders-${userId}-${realtimeEpoch}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'orders',
          filter: `requester_id=eq.${userId}`,
        },
        handleOrderRealtime
      )
      .subscribe();

    return () => {
      removeRealtimeChannel(channel);
    };
  }, [userId, realtimeEpoch, handleOrderRealtime]);

  useEffect(() => {
    const status = activeOrder?.order.status;
    if (!status || status === 'delivered') return;

    const timer = setInterval(() => {
      void fetchActiveOrder({ silent: true });
    }, 4000);

    return () => clearInterval(timer);
  }, [activeOrder?.order.id, activeOrder?.order.status, fetchActiveOrder]);

  useEffect(() => {
    const orderId = activeOrder?.order.id;
    if (!orderId || activeOrder.order.status !== 'picked_up') {
      if (activeOrder?.order.status !== 'picked_up') {
        setCourierArrived(false);
      }
      return;
    }

    let cancelled = false;

    async function hydrateArrival() {
      const { data } = await supabase
        .from('order_messages')
        .select('body')
        .eq('order_id', orderId)
        .order('created_at', { ascending: false })
        .limit(20);

      if (cancelled) return;
      const arrived = (data ?? []).some((row) =>
        String((row as { body?: string }).body ?? '').includes(DORM_ARRIVAL_MESSAGE)
      );
      if (arrived) setCourierArrived(true);
    }

    void hydrateArrival();

    const channel = supabase
      .channel(`requester-arrival-${orderId}-${realtimeEpoch}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'order_messages',
          filter: `order_id=eq.${orderId}`,
        },
        (payload) => {
          const next = payload.new as OrderMessage;
          if (!String(next.body ?? '').includes(DORM_ARRIVAL_MESSAGE)) return;
          setCourierArrived(true);
          playAlertSound();
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        }
      )
      .subscribe();

    return () => {
      cancelled = true;
      removeRealtimeChannel(channel);
    };
  }, [activeOrder?.order.id, activeOrder?.order.status, realtimeEpoch]);

  async function bootstrap() {
    try {
      await Promise.all([loadCatalog(), fetchActiveOrder()]);
    } finally {
      setLoading(false);
    }
  }

  async function loadCatalog() {
    try {
      const [restaurantsResult, nodesResult] = await Promise.all([
        supabase
          .from('restaurants')
          .select('id, name, location, is_active')
          .eq('is_active', true),
        supabase.from('campus_nodes').select('id, name, location'),
      ]);

      if (restaurantsResult.error) throw restaurantsResult.error;
      if (nodesResult.error) throw nodesResult.error;

      const nextRestaurants = restaurantsResult.data ?? [];
      const nextNodes = nodesResult.data ?? [];

      setRestaurants(nextRestaurants);
      setNodes(nextNodes);

      if (nextRestaurants.length > 0) {
        setSelectedRestaurantId(nextRestaurants[0].id);
      }
      await applySavedDefaultDorm(nextNodes);
    } catch (err: any) {
      Alert.alert('Error', 'Failed to load order options: ' + err.message);
    }
  }

  async function applySavedDefaultDorm(availableNodes: CampusNode[]) {
    if (availableNodes.length === 0) {
      setSelectedDropoffId(null);
      return;
    }

    const { data: userData } = await supabase.auth.getUser();
    if (!userData?.user) {
      setSelectedDropoffId((current) => current ?? availableNodes[0].id);
      return;
    }

    const { data } = await supabase
      .from('profiles')
      .select('default_dorm_id')
      .eq('id', userData.user.id)
      .maybeSingle();

    const defaultDormId = data?.default_dorm_id ?? null;
    if (defaultDormId && availableNodes.some((node) => node.id === defaultDormId)) {
      setSelectedDropoffId(defaultDormId);
      return;
    }

    setSelectedDropoffId((current) => current ?? availableNodes[0].id);
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      if (activeOrderRef.current) {
        await fetchActiveOrder();
      } else {
        await Promise.all([loadCatalog(), fetchActiveOrder()]);
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } finally {
      setRefreshing(false);
    }
  }

  async function openCheckout() {
    if (alertIfOffline(isConnected)) return;
    if (!selectedRestaurantId || !selectedDropoffId) {
      Alert.alert('Selection Required', 'Please choose a restaurant and a dropoff dorm.');
      return;
    }
    if (!pickupName.trim()) {
      Alert.alert(
        'Pickup name required',
        'Enter the name on the restaurant order so your courier can claim the bag.'
      );
      return;
    }

    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData?.user) {
      Alert.alert('Authentication', 'Sign in is required before placing an order.');
      return;
    }

    setCheckoutVisible(true);
  }

  async function handleMockPay() {
    if (alertIfOffline(isConnected)) return;
    if (!selectedRestaurantId || !selectedDropoffId) {
      Alert.alert('Selection Required', 'Please choose a restaurant and a dropoff dorm.');
      return;
    }

    const nameOnBag = pickupName.trim();
    if (!nameOnBag) {
      Alert.alert(
        'Pickup name required',
        'Enter the name on the restaurant order so your courier can claim the bag.'
      );
      return;
    }

    setSubmitting(true);
    try {
      await new Promise((resolve) => setTimeout(resolve, 1000));

      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError || !userData?.user) {
        Alert.alert('Authentication', 'Sign in is required before placing an order.');
        return;
      }

      const pickupCode = generatePickupCode();
      const { data: order, error: insertError } = await supabase
        .from('orders')
        .insert({
          requester_id: userData.user.id,
          restaurant_id: selectedRestaurantId,
          dropoff_node_id: selectedDropoffId,
          pickup_code: pickupCode,
          pickup_name: nameOnBag,
          status: 'pending_match',
          base_delivery_fee: BASE_DELIVERY_FEE_CENTS,
          detour_fee: DETOUR_FEE_CENTS,
          platform_fee: PLATFORM_FEE_CENTS,
        })
        .select('*')
        .single();

      if (insertError) throw insertError;

      const created = order as Order;
      setCheckoutVisible(false);
      setPickupName('');
      playSuccessSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setActiveOrder(await hydrateActiveOrder(created));
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Payment could not be completed.');
    } finally {
      setSubmitting(false);
    }
  }

  function resetFeedbackForm() {
    setRating(0);
    setSelectedTipKey(null);
    setCustomTipText('');
    setReviewNote('');
    setSubmittingFeedback(false);
  }

  function tipAmountCents() {
    if (selectedTipKey === 'custom') return parseTipCents(customTipText) ?? 0;
    const preset = TIP_PRESETS.find((item) => item.key === selectedTipKey);
    return preset?.cents ?? 0;
  }

  function handleSkipFeedback() {
    resetFeedbackForm();
    setActiveOrder(null);
  }

  async function handleSubmitFeedback() {
    if (!activeOrder) return;

    if (rating < 1) {
      Alert.alert('Add a rating', 'Tap a star to rate this delivery, or skip.');
      return;
    }

    if (selectedTipKey === 'custom' && customTipText.trim() && parseTipCents(customTipText) === null) {
      Alert.alert('Tip amount', 'Enter a valid tip, or pick a preset.');
      return;
    }

    setSubmittingFeedback(true);
    try {
      const { error } = await supabase
        .from('orders')
        .update({
          rating,
          review_comment: reviewNote.trim() || null,
          tip_amount: tipAmountCents(),
        })
        .eq('id', activeOrder.order.id);

      if (error) throw error;

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      resetFeedbackForm();
      setActiveOrder(null);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to submit feedback.');
      setSubmittingFeedback(false);
    }
  }

  function handleCancelRequest() {
    if (!activeOrder || cancelling) return;

    const pickedUp = activeOrder.order.status === 'picked_up';
    const copy = pickedUp
      ? 'Your courier already picked up the food. If you cancel now, you will not get a refund.'
      : 'This cancels the delivery. You can place a new order anytime.';

    Alert.alert(pickedUp ? 'Cancel without a refund?' : 'Cancel this order?', copy, [
      { text: 'Keep order', style: 'cancel' },
      {
        text: 'Cancel order',
        style: 'destructive',
        onPress: confirmCancelRequest,
      },
    ]);
  }

  async function confirmCancelRequest() {
    if (!activeOrder) return;

    setCancelling(true);
    try {
      const { data, error } = await supabase
        .from('orders')
        .update({ status: 'cancelled' })
        .eq('id', activeOrder.order.id)
        .in('status', ['pending_match', 'matched', 'picked_up'])
        .select('id')
        .maybeSingle();

      if (error) throw error;
      if (!data) {
        throw new Error('This order could not be cancelled. It may already be delivered or cancelled.');
      }

      setChatVisible(false);
      setSafetyVisible(false);
      setCourierArrived(false);
      setActiveOrder(null);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to cancel this order.');
    } finally {
      setCancelling(false);
    }
  }

  const canSubmit =
    Boolean(selectedRestaurantId) &&
    Boolean(selectedDropoffId) &&
    pickupName.trim().length > 0 &&
    !submitting &&
    !loading &&
    isConnected;
  const contentStyle = [
    styles.content,
    { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 110 },
  ];
  const refreshControl = (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={handleRefresh}
      tintColor={colors.accent}
      colors={[colors.accent]}
      progressViewOffset={insets.top + 12}
    />
  );
  const waitingForWalkerGps =
    Boolean(activeOrder?.order.walker_id) &&
    (activeOrder?.order.status === 'matched' || activeOrder?.order.status === 'picked_up') &&
    !walkerPoint;
  const historyModal = (
    <OrderHistoryModal visible={historyVisible} onClose={() => setHistoryVisible(false)} />
  );

  if (loading) {
    return (
      <>
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.loadingLabel, { color: colors.muted }]}>
          Loading campus kitchens…
        </Text>
      </View>
      {historyModal}
      </>
    );
  }

  if (activeOrder && activeOrder.order.status === 'delivered') {
    const selectedTipCents = tipAmountCents();

    return (
      <>
      <ScrollView
        style={[styles.screen, { backgroundColor: colors.background }]}
        contentContainerStyle={contentStyle}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical
        refreshControl={refreshControl}
      >
        <Text style={[styles.eyebrow, { color: colors.accent }]}>COMPLETE</Text>
        <Text style={[styles.title, { color: colors.text }]}>Delivered!</Text>
        <Text style={[styles.subtitle, { color: colors.muted }]}>
          Your walker dropped the order at {activeOrder.dropoffName}. Rate the drop and add a tip if you want.
        </Text>

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
          <StatusBadge {...statusMeta('delivered')} colors={colors} />
          <View style={styles.timelineWrap}>
            <StatusTimeline status="delivered" colors={colors} />
          </View>
          {activeOrder.order.dropoff_photo_url ? (
            <CachedImage
              uri={activeOrder.order.dropoff_photo_url}
              style={styles.proofImage}
              highPriority
            />
          ) : (
            <View style={[styles.proofPlaceholder, { borderColor: colors.border, backgroundColor: colors.inputBg }]}>
              <Ionicons name="image-outline" size={26} color={colors.hint} />
              <Text style={[styles.emptyText, { color: colors.muted }]}>
                Dropoff photo is not available.
              </Text>
            </View>
          )}
          <Text style={[styles.metaLabel, { color: colors.muted }]}>Restaurant</Text>
          <Text style={[styles.metaValue, { color: colors.text }]}>{activeOrder.restaurantName}</Text>
          <Text style={[styles.metaLabel, { color: colors.muted }]}>Dropoff</Text>
          <Text style={[styles.metaValue, { color: colors.text }]}>{activeOrder.dropoffName}</Text>
        </View>

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
          <Text style={[styles.sectionLabel, { color: colors.text }]}>How was the drop?</Text>
          <View style={styles.starRow}>
            {[1, 2, 3, 4, 5].map((value) => {
              const selected = value <= rating;
              return (
                <TouchableOpacity
                  key={value}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    setRating(value);
                  }}
                  activeOpacity={0.8}
                  hitSlop={8}
                >
                  <Ionicons
                    name={selected ? 'star' : 'star-outline'}
                    size={34}
                    color={selected ? colors.warning : colors.hint}
                  />
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={[styles.metaLabel, { color: colors.muted }]}>Quick tip</Text>
          <View style={styles.tipRow}>
            {TIP_PRESETS.map((preset) => {
              const selected = selectedTipKey === preset.key;
              return (
                <TouchableOpacity
                  key={preset.key}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    setSelectedTipKey((current) => (current === preset.key ? null : preset.key));
                    if (preset.key !== 'custom') setCustomTipText('');
                  }}
                  activeOpacity={0.85}
                  style={[
                    styles.tipPill,
                    {
                      backgroundColor: selected ? colors.selectedBg : colors.inputBg,
                      borderColor: selected ? colors.selectedBg : colors.border,
                    },
                  ]}
                >
                  <Text style={[styles.tipPillText, { color: selected ? colors.selectedText : colors.text }]}>
                    {preset.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
          {selectedTipKey === 'custom' ? (
            <View style={[styles.customTipField, { backgroundColor: colors.inputBg, borderColor: colors.border }]}>
              <Text style={[styles.customTipPrefix, { color: colors.muted }]}>$</Text>
              <TextInput
                value={customTipText}
                onChangeText={setCustomTipText}
                placeholder="0.00"
                placeholderTextColor={colors.hint}
                keyboardType="decimal-pad"
                style={[styles.customTipInput, { color: colors.text }]}
              />
            </View>
          ) : null}
          <View style={styles.tipSummary}>
            <Text style={[styles.priceLabel, { color: colors.muted }]}>Tip added</Text>
            <Text style={[styles.priceValue, { color: colors.text }]}>{formatCents(selectedTipCents)}</Text>
          </View>

          <Text style={[styles.metaLabel, { color: colors.muted }]}>Note (optional)</Text>
          <TextInput
            value={reviewNote}
            onChangeText={setReviewNote}
            placeholder="Short note about the dropoff"
            placeholderTextColor={colors.hint}
            multiline
            maxLength={280}
            style={[
              styles.reviewInput,
              { color: colors.text, backgroundColor: colors.inputBg, borderColor: colors.border },
            ]}
          />
        </View>

        <TouchableOpacity
          onPress={handleSubmitFeedback}
          disabled={submittingFeedback}
          activeOpacity={0.85}
          style={[
            styles.button,
            { backgroundColor: colors.buttonBg },
            submittingFeedback && styles.buttonDisabled,
          ]}
        >
          {submittingFeedback ? (
            <ActivityIndicator color={colors.buttonText} />
          ) : (
            <Text style={[styles.buttonText, { color: colors.buttonText }]}>
              Submit Feedback & Complete
            </Text>
          )}
        </TouchableOpacity>
        <TouchableOpacity
          onPress={handleSkipFeedback}
          disabled={submittingFeedback}
          activeOpacity={0.8}
          style={styles.cancelTextButton}
        >
          <Text style={[styles.cancelText, { color: colors.muted }]}>Skip</Text>
        </TouchableOpacity>
      </ScrollView>
      {historyModal}
      </>
    );
  }

  if (activeOrder) {
    const meta =
      courierArrived && activeOrder.order.status === 'picked_up'
        ? { label: 'Courier arrived', tone: 'warning' as const }
        : statusMeta(activeOrder.order.status);
    return (
      <>
      <ScrollView
        style={[styles.screen, { backgroundColor: colors.background }]}
        contentContainerStyle={contentStyle}
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical
        refreshControl={refreshControl}
      >
        <Text style={[styles.eyebrow, { color: colors.accent }]}>IN PROGRESS</Text>
        <Text style={[styles.title, { color: colors.text }]}>Order status</Text>
        <Text style={[styles.subtitle, { color: colors.muted }]}>
          {courierArrived && activeOrder.order.status === 'picked_up'
            ? 'Your courier is at the dorm. Share the 4-digit handoff PIN now.'
            : requesterStatusCopy(activeOrder.order.status)}
        </Text>

        <ActiveOrderCard
          colors={colors}
          elevation={elevation}
          statusLabel={meta.label}
          statusTone={meta.tone}
          restaurantName={activeOrder.restaurantName}
          dropoffName={activeOrder.dropoffName}
          pickup={activeOrder.restaurantPoint}
          dropoff={activeOrder.dropoffPoint}
          walker={walkerPoint}
          isDark={isDark}
          isPendingMatch={activeOrder.order.status === 'pending_match'}
          orderStatus={activeOrder.order.status}
          pickupCode={
            activeOrder.order.status === 'matched' || activeOrder.order.status === 'picked_up'
              ? activeOrder.order.pickup_code
              : null
          }
          waitingForWalkerGps={waitingForWalkerGps}
          onOpenChat={openChat}
          onOpenSafety={openSafety}
        />

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
          <Text style={[styles.metaLabel, { color: colors.muted }]}>Pickup name</Text>
          <Text style={[styles.metaValue, { color: colors.text }]}>
            {activeOrder.order.pickup_name?.trim() || 'Not provided'}
          </Text>
          <Text style={[styles.hint, { color: colors.hint }]}>
            This is the name on the restaurant order bag.
          </Text>
        </View>
        <TouchableOpacity
          onPress={handleCancelRequest}
          disabled={cancelling}
          activeOpacity={0.8}
          style={styles.cancelTextButton}
        >
          {cancelling ? (
            <ActivityIndicator color={colors.muted} />
          ) : (
            <Text style={[styles.cancelText, { color: colors.muted }]}>Cancel order</Text>
          )}
        </TouchableOpacity>
      </ScrollView>
      <OrderChatModal
        orderId={activeOrder.order.id}
        visible={chatVisible}
        onClose={() => setChatVisible(false)}
      />
      <SafetySheetModal
        visible={safetyVisible}
        orderId={activeOrder.order.id}
        onClose={() => setSafetyVisible(false)}
      />
      {historyModal}
      </>
    );
  }

  return (
    <>
    <ScrollView
      style={[styles.screen, { backgroundColor: colors.background }]}
      contentContainerStyle={contentStyle}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      alwaysBounceVertical
      refreshControl={refreshControl}
    >
      <Text style={[styles.eyebrow, { color: colors.accent }]}>ORDER</Text>
      <Text style={[styles.title, { color: colors.text }]}>Campus delivery</Text>
      <Text style={[styles.subtitle, { color: colors.muted }]}>
        Pick a kitchen and a dorm. We’ll match a courier already walking that way.
      </Text>

      <Text style={[styles.sectionLabel, { color: colors.text }]}>Restaurant</Text>
      <View style={styles.list}>
        {restaurants.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.emptyText, { color: colors.muted }]}>
              No active restaurants available right now.
            </Text>
          </View>
        ) : (
          restaurants.map((restaurant) => {
            const isSelected = selectedRestaurantId === restaurant.id;
            return (
              <TouchableOpacity
                key={restaurant.id}
                onPress={() => {
                  if (restaurant.id !== selectedRestaurantId) {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  }
                  setSelectedRestaurantId(restaurant.id);
                }}
                activeOpacity={0.85}
                style={[
                  styles.selectRow,
                  {
                    backgroundColor: isSelected ? colors.accentSoft : colors.card,
                    borderColor: isSelected ? colors.accent : colors.border,
                  },
                  elevation,
                ]}
              >
                <View style={[styles.iconChip, { backgroundColor: isSelected ? colors.card : colors.inputBg }]}>
                  <Ionicons
                    name="fast-food-outline"
                    size={18}
                    color={isSelected ? colors.accent : colors.muted}
                  />
                </View>
                <View style={styles.selectCopy}>
                  <Text style={[styles.selectTitle, { color: colors.text }]}>{restaurant.name}</Text>
                  <Text style={[styles.selectSubtitle, { color: colors.muted }]}>
                    Open now · campus pickup
                  </Text>
                </View>
                <Ionicons
                  name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
                  size={20}
                  color={isSelected ? colors.accent : colors.hint}
                />
              </TouchableOpacity>
            );
          })
        )}
      </View>

      <Text style={[styles.sectionLabel, { color: colors.text }]}>Dropoff dorm</Text>
      <View style={styles.list}>
        {nodes.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.emptyText, { color: colors.muted }]}>
              No campus locations available right now.
            </Text>
          </View>
        ) : (
          nodes.map((node) => {
            const isSelected = selectedDropoffId === node.id;
            return (
              <TouchableOpacity
                key={node.id}
                onPress={() => {
                  if (node.id !== selectedDropoffId) {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  }
                  dropoffTouchedRef.current = true;
                  setSelectedDropoffId(node.id);
                }}
                activeOpacity={0.85}
                style={[
                  styles.selectRow,
                  {
                    backgroundColor: isSelected ? colors.accentSoft : colors.card,
                    borderColor: isSelected ? colors.accent : colors.border,
                  },
                  elevation,
                ]}
              >
                <View style={[styles.iconChip, { backgroundColor: isSelected ? colors.card : colors.inputBg }]}>
                  <Ionicons
                    name="home-outline"
                    size={18}
                    color={isSelected ? colors.accent : colors.muted}
                  />
                </View>
                <View style={styles.selectCopy}>
                  <Text style={[styles.selectTitle, { color: colors.text }]}>{node.name}</Text>
                  <Text style={[styles.selectSubtitle, { color: colors.muted }]}>
                    Residence dropoff
                  </Text>
                </View>
                <Ionicons
                  name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
                  size={20}
                  color={isSelected ? colors.accent : colors.hint}
                />
              </TouchableOpacity>
            );
          })
        )}
      </View>

      <Text style={[styles.sectionLabel, { color: colors.text }]}>Pickup name</Text>
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
        <TextInput
          value={pickupName}
          onChangeText={setPickupName}
          placeholder="e.g., John D. (as placed on Chipotle app)"
          placeholderTextColor={colors.hint}
          autoCapitalize="words"
          autoCorrect={false}
          maxLength={80}
          style={[
            styles.nameInput,
            { color: colors.text, backgroundColor: colors.inputBg, borderColor: colors.border },
          ]}
        />
        <Text style={[styles.hint, { color: colors.hint }]}>
          Required. Your courier uses this name to claim the bag at the restaurant.
        </Text>
      </View>

      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
        <Text style={[styles.sectionLabel, { color: colors.text }]}>Price preview</Text>
        <View style={styles.priceRow}>
          <Text style={[styles.priceLabel, { color: colors.muted }]}>Base fee</Text>
          <Text style={[styles.priceValue, { color: colors.text }]}>
            {formatCents(BASE_DELIVERY_FEE_CENTS)}
          </Text>
        </View>
        <View style={styles.priceRow}>
          <Text style={[styles.priceLabel, { color: colors.muted }]}>Service fee</Text>
          <Text style={[styles.priceValue, { color: colors.text }]}>
            {formatCents(PLATFORM_FEE_CENTS)}
          </Text>
        </View>
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <View style={styles.priceRow}>
          <Text style={[styles.totalLabel, { color: colors.text }]}>Total</Text>
          <View style={[styles.metricPill, { backgroundColor: colors.accentSoft }]}>
            <Text style={[styles.metricPillText, { color: colors.accentText }]}>
              {formatCents(TOTAL_FEE_CENTS)}
            </Text>
          </View>
        </View>
      </View>

      <TouchableOpacity
        onPress={openCheckout}
        disabled={!canSubmit && isConnected}
        activeOpacity={0.85}
        style={[
          styles.button,
          { backgroundColor: colors.buttonBg },
          !canSubmit && styles.buttonDisabled,
        ]}
      >
        <Text style={[styles.buttonText, { color: colors.buttonText }]}>Place delivery order</Text>
      </TouchableOpacity>

      <Modal
        visible={checkoutVisible}
        transparent
        animationType="slide"
        onRequestClose={() => !submitting && setCheckoutVisible(false)}
      >
        <View style={styles.sheetRoot}>
          <Pressable
            style={styles.sheetBackdrop}
            onPress={() => !submitting && setCheckoutVisible(false)}
          />
          <View
            style={[
              styles.sheet,
              {
                backgroundColor: colors.card,
                borderColor: colors.border,
                paddingBottom: insets.bottom + 16,
              },
            ]}
          >
            <View style={[styles.sheetHandle, { backgroundColor: colors.track }]} />
            <View style={styles.sheetHeader}>
              <Text style={[styles.sheetTitle, { color: colors.text }]}>Checkout</Text>
              <TouchableOpacity
                onPress={() => !submitting && setCheckoutVisible(false)}
                disabled={submitting}
                hitSlop={12}
              >
                <Ionicons name="close" size={22} color={colors.muted} />
              </TouchableOpacity>
            </View>
            <Text style={[styles.sheetMerchant, { color: colors.muted }]}>Campus Corridor</Text>

            <Text style={[styles.methodLabel, { color: colors.muted }]}>Pickup name</Text>
            <TextInput
              value={pickupName}
              onChangeText={setPickupName}
              placeholder="e.g., John D. (as placed on Chipotle app)"
              placeholderTextColor={colors.hint}
              autoCapitalize="words"
              autoCorrect={false}
              maxLength={80}
              editable={!submitting}
              style={[
                styles.nameInput,
                {
                  color: colors.text,
                  backgroundColor: colors.inputBg,
                  borderColor: colors.border,
                  marginBottom: 16,
                },
              ]}
            />

            <View style={[styles.sheetCard, { backgroundColor: colors.inputBg, borderColor: colors.border }]}>
              <View style={styles.priceRow}>
                <Text style={[styles.priceLabel, { color: colors.muted }]}>Base fee</Text>
                <Text style={[styles.priceValue, { color: colors.text }]}>
                  {formatCents(BASE_DELIVERY_FEE_CENTS)}
                </Text>
              </View>
              <View style={styles.priceRow}>
                <Text style={[styles.priceLabel, { color: colors.muted }]}>Service fee</Text>
                <Text style={[styles.priceValue, { color: colors.text }]}>
                  {formatCents(PLATFORM_FEE_CENTS)}
                </Text>
              </View>
              <View style={[styles.divider, { backgroundColor: colors.border }]} />
              <View style={styles.priceRow}>
                <Text style={[styles.totalLabel, { color: colors.text }]}>Total</Text>
                <Text style={[styles.totalLabel, { color: colors.text }]}>
                  {formatCents(TOTAL_FEE_CENTS)}
                </Text>
              </View>
            </View>

            <Text style={[styles.methodLabel, { color: colors.muted }]}>Payment method</Text>
            <TouchableOpacity
              onPress={() => setPaymentMethod('apple_pay')}
              activeOpacity={0.85}
              style={[
                styles.methodRow,
                {
                  backgroundColor: paymentMethod === 'apple_pay' ? colors.accentSoft : colors.inputBg,
                  borderColor: paymentMethod === 'apple_pay' ? colors.accent : colors.border,
                },
              ]}
            >
              <View style={[styles.iconChip, { backgroundColor: colors.card }]}>
                <Ionicons name="logo-apple" size={18} color={colors.text} />
              </View>
              <View style={styles.methodCopy}>
                <Text style={[styles.methodTitle, { color: colors.text }]}>Apple Pay</Text>
                <Text style={[styles.methodSubtitle, { color: colors.muted }]}>
                  Instant checkout · mock
                </Text>
              </View>
              <Ionicons
                name={paymentMethod === 'apple_pay' ? 'checkmark-circle' : 'ellipse-outline'}
                size={20}
                color={paymentMethod === 'apple_pay' ? colors.accent : colors.hint}
              />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setPaymentMethod('test_card')}
              activeOpacity={0.85}
              style={[
                styles.methodRow,
                {
                  backgroundColor: paymentMethod === 'test_card' ? colors.accentSoft : colors.inputBg,
                  borderColor: paymentMethod === 'test_card' ? colors.accent : colors.border,
                },
              ]}
            >
              <View style={[styles.iconChip, { backgroundColor: colors.card }]}>
                <Ionicons name="card-outline" size={18} color={colors.text} />
              </View>
              <View style={styles.methodCopy}>
                <Text style={[styles.methodTitle, { color: colors.text }]}>Test Card</Text>
                <Text style={[styles.methodSubtitle, { color: colors.muted }]}>
                  Visa •••• 4242
                </Text>
              </View>
              <Ionicons
                name={paymentMethod === 'test_card' ? 'checkmark-circle' : 'ellipse-outline'}
                size={20}
                color={paymentMethod === 'test_card' ? colors.accent : colors.hint}
              />
            </TouchableOpacity>

            <TouchableOpacity
              onPress={handleMockPay}
              disabled={(submitting || !pickupName.trim()) && isConnected}
              activeOpacity={0.85}
              style={[
                styles.button,
                styles.payButton,
                { backgroundColor: colors.buttonBg },
                (submitting || !isConnected || !pickupName.trim()) && styles.buttonDisabled,
              ]}
            >
              {submitting ? (
                <View style={styles.payLoading}>
                  <ActivityIndicator color={colors.buttonText} />
                  <Text style={[styles.buttonText, { color: colors.buttonText }]}>Authorizing…</Text>
                </View>
              ) : (
                <Text style={[styles.buttonText, { color: colors.buttonText }]}>
                  Pay {formatCents(TOTAL_FEE_CENTS)}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </ScrollView>
    {historyModal}
    </>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 20,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  loadingLabel: {
    fontSize: 14,
    letterSpacing: 0.2,
  },
  eyebrow: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    marginBottom: 8,
  },
  title: {
    fontSize: 30,
    fontWeight: '700',
    letterSpacing: -0.6,
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 24,
  },
  sectionLabel: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
    marginBottom: 12,
  },
  list: {
    gap: 10,
    marginBottom: 24,
  },
  selectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
  selectCopy: {
    flex: 1,
  },
  selectTitle: {
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  selectSubtitle: {
    fontSize: 13,
    marginTop: 2,
  },
  emptyCard: {
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
  },
  emptyText: {
    fontSize: 14,
  },
  card: {
    padding: 18,
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 20,
  },
  priceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  priceLabel: {
    fontSize: 14,
  },
  priceValue: {
    fontSize: 14,
    fontWeight: '600',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 8,
  },
  totalLabel: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  metricPill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  metricPillText: {
    fontSize: 13,
    fontWeight: '700',
  },
  button: {
    width: '100%',
    paddingVertical: 16,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 54,
  },
  buttonDisabled: {
    opacity: 0.42,
  },
  buttonText: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  badge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  timelineWrap: {
    marginTop: 20,
    marginBottom: 8,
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
  },
  timelineLabel: {
    fontSize: 11,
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
  routeCopy: {
    flex: 1,
  },
  iconChip: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginTop: 12,
  },
  metaValue: {
    fontSize: 16,
    fontWeight: '600',
    marginTop: 4,
    letterSpacing: -0.2,
  },
  pickupCode: {
    fontSize: 40,
    fontWeight: '700',
    letterSpacing: 8,
    marginTop: 6,
    marginBottom: 8,
  },
  hint: {
    fontSize: 13,
  },
  nameInput: {
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    minHeight: 48,
    marginBottom: 8,
  },
  proofImage: {
    width: '100%',
    height: 220,
    borderRadius: 16,
    marginTop: 16,
  },
  proofPlaceholder: {
    height: 160,
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 16,
  },
  sheetRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheetBackdrop: {
    ...StyleSheet.absoluteFillObject,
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
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  sheetTitle: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  sheetMerchant: {
    fontSize: 13,
    marginBottom: 18,
  },
  sheetCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    marginBottom: 20,
  },
  methodLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginBottom: 10,
  },
  methodRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 10,
  },
  methodCopy: {
    flex: 1,
  },
  methodTitle: {
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  methodSubtitle: {
    fontSize: 13,
    marginTop: 2,
  },
  payButton: {
    marginTop: 8,
  },
  payLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  safetyHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  chatButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 18,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
    minHeight: 46,
  },
  chatButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  cancelTextButton: {
    alignSelf: 'center',
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  cancelText: {
    fontSize: 14,
    fontWeight: '600',
    textDecorationLine: 'underline',
  },
  starRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 16,
    paddingHorizontal: 8,
  },
  tipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 10,
  },
  tipPill: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  tipPillText: {
    fontSize: 13,
    fontWeight: '700',
  },
  customTipField: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    marginTop: 12,
    minHeight: 48,
  },
  customTipPrefix: {
    fontSize: 16,
    fontWeight: '700',
    marginRight: 6,
  },
  customTipInput: {
    flex: 1,
    fontSize: 16,
    fontWeight: '600',
    paddingVertical: 10,
  },
  tipSummary: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 14,
  },
  reviewInput: {
    marginTop: 10,
    minHeight: 96,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    fontSize: 15,
    textAlignVertical: 'top',
  },
});
