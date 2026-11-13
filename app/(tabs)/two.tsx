import CachedImage from '@/components/CachedImage';
import LocationSearchBar, { SelectedLocation } from '@/components/LocationSearchBar';
import MapViewContainer from '@/components/MapViewContainer';
import OrderTrackingSheet from '@/components/OrderTrackingSheet';
import ProfileHeaderButton from '@/components/ProfileHeaderButton';
import { useRealtimeReconnect } from '@/hooks/useRealtimeReconnect';
import { useWalkerLiveLocation } from '@/hooks/useWalkerLiveLocation';
import { playAlertSound, playCompleteSound, playSuccessSound } from '@/lib/audio';
import { LatLngPoint } from '@/lib/geo';
import { resolveOrderPlaces } from '@/lib/orderPlace';
import { alertIfOffline } from '@/lib/network';
import {
  configureOrderNotifications,
  ensureNotificationPermissions,
  notifyChatMessage,
  notifyCourierOfCancellation,
  notifyOrderStatusChange,
  notifyUnattendedDoorDrop,
  registerExpoPushToken,
} from '@/lib/orderNotifications';
import { removeRealtimeChannel } from '@/lib/realtime';
import { supabase } from '@/lib/supabase';
import type { RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import { useAppStore } from '@/stores/app';
import { Order, OrderMessage, OrderStatus } from '@/types/database';
import { useColorScheme } from '@/components/useColorScheme';
import OrderChatModal from '@/components/OrderChatModal';
import SafetySheetModal, { SafetyHeaderButton } from '@/components/SafetySheetModal';
import { theme, ThemeColors } from '@/constants/Colors';
import { TAB_BAR_HEIGHT } from '@/constants/tabBar';
import { Ionicons } from '@expo/vector-icons';
import BottomSheet, {
  BottomSheetBackdrop,
  BottomSheetView,
  type BottomSheetBackdropProps,
} from '@gorhom/bottom-sheet';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

const BASE_DELIVERY_FEE_CENTS = 249;
const PLATFORM_FEE_CENTS = 99;
const DETOUR_FEE_CENTS = 0;
const TOTAL_FEE_CENTS = BASE_DELIVERY_FEE_CENTS + PLATFORM_FEE_CENTS + DETOUR_FEE_CENTS;
const RECEIPT_PHOTO_BUCKETS = ['receipts', 'deliveries', 'dropoff-photos'] as const;

configureOrderNotifications();

function isMissingBucketError(error: { message?: string } | null) {
  const message = (error?.message ?? '').toLowerCase();
  return message.includes('bucket') && (message.includes('not found') || message.includes('does not exist'));
}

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

const ACTIVE_ORDER_STATUSES: OrderStatus[] = [
  'pending_match',
  'matched',
  'picked_up',
  'arrived',
];

const TIMELINE_STEPS: { key: OrderStatus; label: string }[] = [
  { key: 'pending_match', label: 'Placed' },
  { key: 'matched', label: 'Matched' },
  { key: 'picked_up', label: 'En route' },
  { key: 'arrived', label: 'Arrived' },
  { key: 'delivered', label: 'Done' },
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
      return { label: 'Finding a Hopper', tone: 'warning' as const };
    case 'matched':
      return { label: 'Courier matched', tone: 'info' as const };
    case 'picked_up':
      return { label: 'En route', tone: 'info' as const };
    case 'arrived':
      return { label: 'Arrived', tone: 'warning' as const };
    case 'delivered':
      return { label: 'Delivered', tone: 'success' as const };
    default:
      return { label: 'Cancelled', tone: 'warning' as const };
  }
}

function isUnattendedDoorDrop(order: Order) {
  return (
    order.status === 'delivered' &&
    (Boolean(order.unattended_dropoff) || Boolean(order.dropoff_photo_url?.trim()))
  );
}

function requesterStatusCopy(status: OrderStatus) {
  switch (status) {
    case 'pending_match':
      return 'We’re looking for a Hopper already walking your way.';
    case 'matched':
      return 'A Hopper is heading to pickup. They’ll claim the bag under your pickup name.';
    case 'picked_up':
      return 'Your food is on the way. You’ll share a 4-digit PIN when they arrive.';
    case 'arrived':
      return 'Your Hopper is at the dorm. Share the 4-digit handoff PIN now.';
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
  restaurantPoint: LatLngPoint | null;
  dropoffPoint: LatLngPoint | null;
};

async function hydrateActiveOrder(order: Order): Promise<ActiveOrderView> {
  const places = await resolveOrderPlaces(order);

  return {
    order,
    restaurantName: places.restaurant.name,
    dropoffName: places.dropoff.name,
    restaurantPoint: places.restaurant.point,
    dropoffPoint: places.dropoff.point,
  };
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

  const [restaurantPlace, setRestaurantPlace] = useState<SelectedLocation | null>(null);
  const [dropoffPlace, setDropoffPlace] = useState<SelectedLocation | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [checkoutVisible, setCheckoutVisible] = useState(false);
  const [pickupName, setPickupName] = useState('');
  const [dropoffInstructions, setDropoffInstructions] = useState('');
  const [receiptPhotoUri, setReceiptPhotoUri] = useState<string | null>(null);
  const [receiptPhotoUrl, setReceiptPhotoUrl] = useState<string | null>(null);
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [isPickerLoading, setIsPickerLoading] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('apple_pay');
  const [activeOrder, setActiveOrder] = useState<ActiveOrderView | null>(null);
  const [chatVisible, setChatVisible] = useState(false);
  const [chatUnread, setChatUnread] = useState(false);
  const chatVisibleRef = useRef(false);
  const [rating, setRating] = useState(0);
  const [selectedTipKey, setSelectedTipKey] = useState<TipPresetKey | null>(null);
  const [customTipText, setCustomTipText] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const walkerPoint = useWalkerLiveLocation(activeOrder?.order.walker_id);
  const userId = useAppStore((state) => state.userId);
  const { isConnected, realtimeEpoch } = useRealtimeReconnect();
  const [safetyVisible, setSafetyVisible] = useState(false);
  const [courierArrived, setCourierArrived] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const activeOrderRef = useRef<ActiveOrderView | null>(null);
  const acknowledgedDropoffIds = useRef<Set<string>>(new Set());

  useEffect(() => {
    activeOrderRef.current = activeOrder;
  }, [activeOrder]);

  useEffect(() => {
    chatVisibleRef.current = chatVisible;
  }, [chatVisible]);

  useEffect(() => {
    setChatUnread(false);
  }, [activeOrder?.order.id]);

  useEffect(() => {
    bootstrap();
  }, []);

  useEffect(() => {
    if (!activeOrder) return;
    void ensureNotificationPermissions();
  }, [activeOrder?.order.id]);

  useEffect(() => {
    if (!userId || !useAppStore.getState().pushNotificationsEnabled) return;

    void (async () => {
      const token = await registerExpoPushToken();
      if (!token) return;
      await supabase.from('profiles').update({ push_token: token }).eq('id', userId);
    })();
  }, [userId]);

  const checkoutSheetRef = useRef<BottomSheet>(null);
  const checkoutOpenedRef = useRef(false);
  const checkoutSnapPoints = useMemo(() => ['64%'], []);

  const renderCheckoutBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        disappearsOnIndex={-1}
        appearsOnIndex={0}
        pressBehavior={submitting || uploadingReceipt ? 'none' : 'close'}
      />
    ),
    [submitting, uploadingReceipt]
  );

  function clearReceiptPhoto() {
    setReceiptPhotoUri(null);
    setReceiptPhotoUrl(null);
    setUploadingReceipt(false);
  }

  function requestCheckoutClose() {
    if (submitting || uploadingReceipt) return;
    checkoutSheetRef.current?.close();
  }

  function handleCheckoutSheetChange(index: number) {
    if (index >= 0) checkoutOpenedRef.current = true;
    if (index === -1 && checkoutOpenedRef.current) {
      checkoutOpenedRef.current = false;
      setCheckoutVisible(false);
    }
  }

  useEffect(() => {
    if (userId) return;
    setActiveOrder(null);
    setChatVisible(false);
    setSafetyVisible(false);
    setCheckoutVisible(false);
    setPickupName('');
    setDropoffInstructions('');
    clearReceiptPhoto();
    setCourierArrived(false);
    setCancelling(false);
    setRestaurantPlace(null);
    setDropoffPlace(null);
    resetFeedbackForm();
  }, [userId]);

  const applyIncomingOrder = useCallback(async (next: Order) => {
    if (!next?.id) return;
    if (acknowledgedDropoffIds.current.has(next.id)) return;

    if (next.status === 'cancelled') {
      setChatVisible(false);
      setSafetyVisible(false);
      setCourierArrived(false);
      setActiveOrder((current) => (current?.order.id === next.id ? null : current));
      return;
    }

    const current = activeOrderRef.current;
    const sameOrder = Boolean(current && current.order.id === next.id);
    // A slower poll can arrive after the door-drop update and would wipe tracking.
    if (sameOrder && current && isUnattendedDoorDrop(current.order) && !isUnattendedDoorDrop(next)) {
      return;
    }
    if (
      sameOrder &&
      current &&
      current.order.status === next.status &&
      current.order.walker_id === next.walker_id &&
      current.order.dropoff_photo_url === next.dropoff_photo_url &&
      Boolean(current.order.unattended_dropoff) === Boolean(next.unattended_dropoff)
    ) {
      return;
    }
    if (
      !sameOrder &&
      next.status !== 'pending_match' &&
      next.status !== 'matched' &&
      next.status !== 'picked_up' &&
      next.status !== 'arrived' &&
      next.status !== 'delivered'
    ) {
      return;
    }

    const previousStatus = sameOrder && current ? current.order.status : undefined;
    const becameUnattended =
      isUnattendedDoorDrop(next) && !(sameOrder && current && isUnattendedDoorDrop(current.order));
    const becameMatched = next.status === 'matched' && previousStatus !== 'matched';
    const becamePickedUp = next.status === 'picked_up' && previousStatus !== 'picked_up';
    const becameArrived = next.status === 'arrived' && previousStatus !== 'arrived';
    const becameDelivered = next.status === 'delivered' && previousStatus !== 'delivered';
    if (becamePickedUp || becameArrived) {
      playAlertSound();
    }
    if (becameDelivered) {
      playCompleteSound();
    }
    if (becameMatched || becamePickedUp || becameArrived || becameDelivered) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
    if (becameArrived) {
      setCourierArrived(true);
    }
    if (next.status === 'pending_match' && previousStatus && previousStatus !== 'pending_match') {
      setCourierArrived(false);
    }

    if (becameUnattended) {
      void notifyUnattendedDoorDrop(useAppStore.getState().pushNotificationsEnabled);
    }

    if (previousStatus !== next.status) {
      const knownRestaurant = sameOrder && current ? current.restaurantName.trim() : '';
      let restaurantName = knownRestaurant || next.restaurant_name?.trim() || null;
      if (next.status === 'matched' && !restaurantName && next.restaurant_id) {
        const { data } = await supabase
          .from('restaurants')
          .select('name')
          .eq('id', next.restaurant_id)
          .maybeSingle();
        restaurantName = data?.name?.trim() || null;
      }
      void notifyOrderStatusChange(
        previousStatus,
        next.status,
        useAppStore.getState().pushNotificationsEnabled,
        restaurantName
      );
    }

    const incoming: Order =
      next.status === 'pending_match'
        ? { ...next, walker_id: null, matched_at: null }
        : {
            ...next,
            unattended_dropoff:
              next.unattended_dropoff ?? (sameOrder ? current?.order.unattended_dropoff : next.unattended_dropoff),
            dropoff_photo_url:
              next.dropoff_photo_url ??
              (sameOrder ? current?.order.dropoff_photo_url ?? null : next.dropoff_photo_url),
          };

    if (sameOrder) {
      setActiveOrder((existing) => {
        if (acknowledgedDropoffIds.current.has(incoming.id)) {
          return existing?.order.id === incoming.id ? null : existing;
        }
        if (!existing || existing.order.id !== incoming.id) return existing;
        return { ...existing, order: { ...existing.order, ...incoming } };
      });
    }
    const hydrated = await hydrateActiveOrder(incoming);
    if (acknowledgedDropoffIds.current.has(incoming.id)) return;
    setActiveOrder(hydrated);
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

    const current = activeOrderRef.current;
    if (current?.order.id && !acknowledgedDropoffIds.current.has(current.order.id)) {
      const { data: latest } = await supabase
        .from('orders')
        .select('*')
        .eq('id', current.order.id)
        .maybeSingle();

      if (latest && isUnattendedDoorDrop(latest as Order)) {
        await applyIncomingOrder(latest as Order);
        return;
      }
    }

    setActiveOrder((existing) => {
      if (!existing) return null;
      if (acknowledgedDropoffIds.current.has(existing.order.id)) return null;
      if (isUnattendedDoorDrop(existing.order)) return existing;
      return existing.order.status === 'delivered' ? existing : null;
    });
  }, [applyIncomingOrder]);

  useFocusEffect(
    useCallback(() => {
      void fetchActiveOrder({ silent: true });
    }, [fetchActiveOrder])
  );

  const handleOrderRealtime = useCallback(
    (payload: RealtimePostgresChangesPayload<Order>) => {
      const next = payload.new as Order;
      if (!next?.id || acknowledgedDropoffIds.current.has(next.id)) return;
      // Unattended door drops stay on the tracking screen until the customer confirms.
      void applyIncomingOrder(next);
    },
    [applyIncomingOrder]
  );

  const openChat = useCallback(() => {
    setChatUnread(false);
    setChatVisible(true);
  }, []);
  const openSafety = useCallback(() => setSafetyVisible(true), []);

  useEffect(() => {
    const orderId = activeOrder?.order.id;
    if (!orderId || !userId) return;

    const channel = supabase
      .channel(`requester-chat-alerts-${orderId}-${realtimeEpoch}`)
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
          if (!next?.sender_id || next.sender_id === userId) return;
          if (chatVisibleRef.current) return;
          setChatUnread(true);
          void notifyChatMessage(
            String(next.body ?? ''),
            useAppStore.getState().pushNotificationsEnabled
          );
        }
      )
      .subscribe();

    return () => {
      removeRealtimeChannel(channel);
    };
  }, [activeOrder?.order.id, userId, realtimeEpoch]);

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
    const orderId = activeOrder?.order?.id;
    const status = activeOrder?.order?.status;

    if (status === 'arrived') {
      setCourierArrived(true);
      return;
    }

    if (!orderId || status !== 'picked_up') {
      if (status !== 'picked_up' && status !== 'arrived') {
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
  }, [activeOrder?.order?.id, activeOrder?.order?.status, realtimeEpoch]);

  async function bootstrap() {
    try {
      await fetchActiveOrder();
    } finally {
      setLoading(false);
    }
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await fetchActiveOrder();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } finally {
      setRefreshing(false);
    }
  }

  async function uploadReceiptPhoto(uri: string, userIdForPath: string) {
    const response = await fetch(uri);
    if (!response.ok) {
      throw new Error('Could not read the order screenshot.');
    }

    const arrayBuffer = await response.arrayBuffer();
    const fileBody = new Uint8Array(arrayBuffer);
    const path = `${userIdForPath}/receipt_${Date.now()}.jpg`;
    let lastError: { message?: string } | null = null;

    for (const bucket of RECEIPT_PHOTO_BUCKETS) {
      const { error: uploadError } = await supabase.storage.from(bucket).upload(path, fileBody, {
        contentType: 'image/jpeg',
        upsert: false,
      });

      if (!uploadError) {
        const { data } = supabase.storage.from(bucket).getPublicUrl(path);
        if (!data?.publicUrl) {
          throw new Error('Could not retrieve the receipt photo URL.');
        }
        return data.publicUrl;
      }

      lastError = uploadError;
      if (!isMissingBucketError(uploadError)) {
        throw uploadError;
      }
    }

    throw lastError ?? new Error('Could not upload the order screenshot.');
  }

  function pickReceiptScreenshot() {
    if (submitting || uploadingReceipt || isPickerLoading) return;

    setIsPickerLoading(true);
    setTimeout(() => {
      void openReceiptLibrary();
    }, 50);
  }

  async function openReceiptLibrary() {
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(
          'Photos required',
          'Allow photo access so you can upload your restaurant order confirmation.'
        );
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: false,
        quality: 0.2,
        selectionLimit: 1,
        legacy: true,
      });

      if (result.canceled || !result.assets[0]?.uri) return;

      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError || !userData?.user) {
        Alert.alert('Authentication', 'Sign in is required to upload a screenshot.');
        return;
      }

      setReceiptPhotoUri(result.assets[0].uri);
      setReceiptPhotoUrl(null);
      setUploadingReceipt(true);

      const uploadedUrl = await uploadReceiptPhoto(result.assets[0].uri, userData.user.id);
      setReceiptPhotoUrl(uploadedUrl);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch (err: any) {
      setReceiptPhotoUri(null);
      setReceiptPhotoUrl(null);
      Alert.alert('Upload failed', err.message || 'Could not upload the order screenshot.');
    } finally {
      setIsPickerLoading(false);
      setUploadingReceipt(false);
    }
  }

  async function openCheckout() {
    if (alertIfOffline(isConnected)) return;
    if (!restaurantPlace || !dropoffPlace) {
      Alert.alert('Selection Required', 'Search for a restaurant and a dropoff location.');
      return;
    }
    if (!pickupName.trim()) {
      Alert.alert(
        'Pickup name required',
        'Enter the name on the restaurant order so your Hopper can claim the bag.'
      );
      return;
    }

    if (!receiptPhotoUrl) {
      Alert.alert(
        'Order screenshot required',
        'Upload a screenshot of your restaurant order confirmation before paying.'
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
    if (!restaurantPlace || !dropoffPlace) {
      Alert.alert('Selection Required', 'Search for a restaurant and a dropoff location.');
      return;
    }

    const nameOnBag = pickupName.trim();
    if (!nameOnBag) {
      Alert.alert(
        'Pickup name required',
        'Enter the name on the restaurant order so your Hopper can claim the bag.'
      );
      return;
    }

    if (!receiptPhotoUrl) {
      Alert.alert(
        'Order screenshot required',
        'Upload a screenshot of your restaurant order confirmation before paying.'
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
          restaurant_name: restaurantPlace.name,
          restaurant_place_id: restaurantPlace.placeId,
          restaurant_lat: restaurantPlace.lat,
          restaurant_lng: restaurantPlace.lng,
          dropoff_name: dropoffPlace.name,
          dropoff_place_id: dropoffPlace.placeId,
          dropoff_lat: dropoffPlace.lat,
          dropoff_lng: dropoffPlace.lng,
          pickup_code: pickupCode,
          pickup_name: nameOnBag,
          status: 'pending_match',
          base_delivery_fee: BASE_DELIVERY_FEE_CENTS,
          detour_fee: DETOUR_FEE_CENTS,
          platform_fee: PLATFORM_FEE_CENTS,
          receipt_photo_url: receiptPhotoUrl,
          dropoff_instructions: dropoffInstructions.trim() || null,
        })
        .select('*')
        .single();

      if (insertError) throw insertError;

      const created = order as Order;
      setCheckoutVisible(false);
      setRestaurantPlace(null);
      setDropoffPlace(null);
      setPickupName('');
      setDropoffInstructions('');
      clearReceiptPhoto();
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

  function handleAcknowledgeDropoff() {
    const orderId = activeOrderRef.current?.order.id;
    if (!orderId || acknowledgedDropoffIds.current.has(orderId)) return;

    acknowledgedDropoffIds.current.add(orderId);
    setChatVisible(false);
    setSafetyVisible(false);
    setCourierArrived(false);
    setActiveOrder((current) => (current?.order.id === orderId ? null : current));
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

    const inTransit =
      activeOrder.order.status === 'picked_up' || activeOrder.order.status === 'arrived';
    const copy = inTransit
      ? 'Your Hopper already picked up the food. If you cancel now, you will not get a refund.'
      : 'This cancels the delivery. You can place a new order anytime.';

    Alert.alert(inTransit ? 'Cancel without a refund?' : 'Cancel this order?', copy, [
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
        .in('status', ['pending_match', 'matched', 'picked_up', 'arrived'])
        .select('id')
        .maybeSingle();

      if (error) throw error;
      if (!data) {
        throw new Error('This order could not be cancelled. It may already be delivered or cancelled.');
      }

      const courierId = activeOrder.order.walker_id;
      if (courierId) {
        void notifyCourierOfCancellation(courierId);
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
    Boolean(restaurantPlace) &&
    Boolean(dropoffPlace) &&
    pickupName.trim().length > 0 &&
    Boolean(receiptPhotoUrl) &&
    !uploadingReceipt &&
    !submitting &&
    !loading &&
    isConnected;
  const contentStyle = [
    styles.content,
    { paddingTop: 8, paddingBottom: 28 + TAB_BAR_HEIGHT },
  ];
  const refreshControl = (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={handleRefresh}
      tintColor={colors.accent}
      colors={[colors.accent]}
      progressViewOffset={8}
    />
  );
  const waitingForWalkerGps =
    Boolean(activeOrder?.order.walker_id) &&
    (activeOrder?.order.status === 'matched' ||
      activeOrder?.order.status === 'picked_up' ||
      activeOrder?.order.status === 'arrived') &&
      !walkerPoint;
  if (loading) {
    return (
      <SafeAreaView style={styles.safeScreen} edges={['top']}>
        <View
          style={[
            styles.centered,
            { backgroundColor: colors.background, paddingBottom: TAB_BAR_HEIGHT },
          ]}
        >
          <ActivityIndicator size="large" color={colors.accent} />
          <Text style={[styles.loadingLabel, { color: colors.muted }]}>
            Loading campus kitchens…
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  if (activeOrder && activeOrder.order.status === 'delivered' && !isUnattendedDoorDrop(activeOrder.order)) {
    const selectedTipCents = tipAmountCents();

    return (
      <SafeAreaView style={styles.safeScreen} edges={['top']}>
      <View style={styles.pageHeader}>
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={2}>
          Delivered!
        </Text>
        <ProfileHeaderButton />
      </View>
      <ScrollView
        style={[styles.screen, { backgroundColor: colors.background }]}
        contentContainerStyle={contentStyle}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical
        refreshControl={refreshControl}
      >
        <Text style={[styles.subtitle, { color: colors.muted }]}>
          Your Hopper dropped the order at {activeOrder.dropoffName}. Rate the drop and add a tip if you want.
        </Text>

        <View style={[styles.card, { backgroundColor: '#FFFFFF', borderColor: colors.border }]}>
          <StatusBadge {...statusMeta('delivered')} colors={colors} />
          <View style={styles.timelineWrap}>
            <StatusTimeline status="delivered" colors={colors} />
          </View>
          <Text style={[styles.metaLabel, { color: colors.muted }]}>Where your food was left</Text>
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

        <View style={[styles.card, { backgroundColor: '#FFFFFF', borderColor: colors.border }]}>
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
      </SafeAreaView>
    );
  }

  if (activeOrder) {
    const unattendedDropoff = isUnattendedDoorDrop(activeOrder.order);
    const statusCopy = unattendedDropoff
      ? 'Delivered: Dropped off at door. Please pick up ASAP!'
      : activeOrder.order.status === 'arrived' ||
          (courierArrived && activeOrder.order.status === 'picked_up')
        ? requesterStatusCopy('arrived')
        : requesterStatusCopy(activeOrder.order.status);
    const pickupName = activeOrder.order.pickup_name?.trim() || 'Not provided';
    const showPickupCode =
      activeOrder.order.status === 'matched' ||
      activeOrder.order.status === 'picked_up' ||
      activeOrder.order.status === 'arrived';

    return (
      <>
        <View style={[styles.trackingScreen, { backgroundColor: colors.background }]}>
          <MapViewContainer
            pickup={activeOrder.restaurantPoint}
            dropoff={activeOrder.dropoffPoint}
            walker={walkerPoint}
            pickupTitle={activeOrder.restaurantName}
            dropoffTitle={activeOrder.dropoffName}
            colors={colors}
            isDark={isDark}
            variant="fullscreen"
            bottomPadding={320}
          />
          <OrderTrackingSheet
            colors={colors}
            dropoffName={activeOrder.dropoffName}
            restaurantName={activeOrder.restaurantName}
            pickupName={pickupName}
            orderStatus={
              unattendedDropoff
                ? 'delivered'
                : courierArrived && activeOrder.order.status === 'picked_up'
                  ? 'arrived'
                  : activeOrder.order.status
            }
            statusCopy={statusCopy}
            pickupCode={showPickupCode ? activeOrder.order.pickup_code : null}
            unattendedDropoff={unattendedDropoff}
            dropoffPhotoUrl={activeOrder.order.dropoff_photo_url}
            isPendingMatch={activeOrder.order.status === 'pending_match'}
            waitingForWalkerGps={waitingForWalkerGps}
            cancelling={cancelling}
            chatUnread={chatUnread}
            onOpenChat={openChat}
            onOpenSafety={openSafety}
            onCancel={handleCancelRequest}
            onConfirmDropoff={handleAcknowledgeDropoff}
          />
          <View pointerEvents="box-none" style={[styles.safetyFloat, { top: insets.top + 8 }]}>
            <SafetyHeaderButton onPress={openSafety} size={40} />
          </View>
        </View>
        <OrderChatModal
          orderId={activeOrder.order.id}
          visible={chatVisible}
          onClose={() => setChatVisible(false)}
        />
        <SafetySheetModal
          visible={safetyVisible}
          role="requester"
          orderId={activeOrder.order.id}
          onClose={() => setSafetyVisible(false)}
        />
      </>
    );
  }

  return (
    <SafeAreaView style={styles.safeScreen} edges={['top']}>
    <ScrollView
      style={[styles.screen, styles.orderScroll, { backgroundColor: '#FFFFFF' }]}
      contentContainerStyle={[contentStyle, styles.orderFormContent]}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      alwaysBounceVertical
      refreshControl={refreshControl}
    >
      <>
      <View style={[styles.pageHeader, styles.orderFormHeader]}>
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={2}>
          Deliver to Your Dorm
        </Text>
        <ProfileHeaderButton />
      </View>
      <Text style={[styles.sectionLabel, { color: colors.text }]}>Restaurant</Text>
      <View style={styles.placeSearch}>
        <LocationSearchBar placeholder="Search restaurants" onLocationSelect={setRestaurantPlace} />
      </View>

      <Text style={[styles.sectionLabel, { color: colors.text }]}>Dropoff destination</Text>
      <View style={styles.placeSearchDropoff}>
        <LocationSearchBar placeholder="Search dorms" onLocationSelect={setDropoffPlace} />
      </View>

      <Text style={[styles.sectionLabel, { color: colors.text }]}>Pickup name</Text>
      <View style={[styles.card, { backgroundColor: '#FFFFFF', borderColor: colors.border }]}>
        <TextInput
          value={pickupName}
          onChangeText={setPickupName}
          placeholder="e.g., John D. (as placed on restaurant app)"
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
          Required. Your Hopper uses this name to claim the bag at the restaurant.
        </Text>
      </View>

      <Text style={[styles.sectionLabel, { color: colors.text }]}>Drop-off instructions (optional)</Text>
      <View style={[styles.card, { backgroundColor: '#FFFFFF', borderColor: colors.border }]}>
        <TextInput
          value={dropoffInstructions}
          onChangeText={setDropoffInstructions}
          placeholder="e.g., Meet at the main lobby, I'm wearing a red jacket"
          placeholderTextColor={colors.hint}
          autoCapitalize="sentences"
          autoCorrect
          maxLength={240}
          multiline
          style={[
            styles.instructionsInput,
            { color: colors.text, backgroundColor: colors.inputBg, borderColor: colors.border },
          ]}
        />
      </View>

      <Text style={[styles.sectionLabel, { color: colors.text }]}>Screenshot</Text>
      <View style={[styles.card, { backgroundColor: '#FFFFFF', borderColor: colors.border }]}>
        <Text style={[styles.hint, { color: colors.hint, marginBottom: 12 }]}>
          Required. Show your restaurant confirmation so the Hopper can claim the right bag.
        </Text>
        {receiptPhotoUri ? (
          <View style={styles.receiptPreviewWrap}>
            <Image source={{ uri: receiptPhotoUri }} style={styles.receiptPreview} />
            <TouchableOpacity
              onPress={pickReceiptScreenshot}
              disabled={uploadingReceipt || isPickerLoading}
              activeOpacity={0.85}
              style={[
                styles.receiptReplaceBtn,
                { borderColor: colors.border, backgroundColor: colors.inputBg },
              ]}
            >
              {uploadingReceipt || isPickerLoading ? (
                <ActivityIndicator color={colors.text} />
              ) : (
                <Text style={[styles.receiptReplaceText, { color: colors.text }]}>
                  Replace screenshot
                </Text>
              )}
            </TouchableOpacity>
          </View>
        ) : (
          <TouchableOpacity
            onPress={pickReceiptScreenshot}
            disabled={uploadingReceipt || isPickerLoading}
            activeOpacity={0.85}
            style={[
              styles.receiptUploadBtn,
              { borderColor: colors.border, backgroundColor: colors.inputBg },
            ]}
          >
            {uploadingReceipt || isPickerLoading ? (
              <ActivityIndicator color={colors.text} />
            ) : (
              <>
                <Ionicons name="image-outline" size={22} color={colors.text} />
                <Text style={[styles.receiptUploadText, { color: colors.text }]}>
                  Choose screenshot
                </Text>
              </>
            )}
          </TouchableOpacity>
        )}
      </View>

      <View style={[styles.card, { backgroundColor: '#FFFFFF', borderColor: colors.border }]}>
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
          <View style={[styles.metricPill, { backgroundColor: colors.selectedBg }]}>
            <Text style={[styles.metricPillText, { color: colors.selectedText }]}>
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
      </>
    </ScrollView>

      <Modal
        visible={checkoutVisible}
        transparent
        animationType="none"
        statusBarTranslucent
        onRequestClose={requestCheckoutClose}
      >
        <GestureHandlerRootView style={styles.checkoutRoot}>
          <BottomSheet
            ref={checkoutSheetRef}
            index={0}
            snapPoints={checkoutSnapPoints}
            enablePanDownToClose={!submitting && !uploadingReceipt}
            enableContentPanningGesture
            onChange={handleCheckoutSheetChange}
            backdropComponent={renderCheckoutBackdrop}
            handleIndicatorStyle={[styles.sheetHandle, { backgroundColor: colors.track }]}
            backgroundStyle={[styles.sheetBackground, { backgroundColor: colors.card }]}
          >
            <BottomSheetView style={[styles.sheetContent, { paddingBottom: insets.bottom + 16 }]}>
            <View style={styles.sheetHeader}>
              <Text style={[styles.sheetTitle, { color: colors.text }]}>Checkout</Text>
              <TouchableOpacity
                onPress={requestCheckoutClose}
                disabled={submitting || uploadingReceipt}
                hitSlop={12}
              >
                <Ionicons name="close" size={22} color={colors.muted} />
              </TouchableOpacity>
            </View>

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
                paymentMethod === 'apple_pay'
                  ? styles.methodRowSelected
                  : { backgroundColor: '#FFFFFF', borderColor: colors.border },
              ]}
            >
              <View
                style={[
                  styles.iconChip,
                  {
                    backgroundColor:
                      paymentMethod === 'apple_pay' ? 'rgba(255,255,255,0.22)' : colors.inputBg,
                  },
                ]}
              >
                <Ionicons
                  name="logo-apple"
                  size={18}
                  color={paymentMethod === 'apple_pay' ? '#FFFFFF' : colors.text}
                />
              </View>
              <View style={styles.methodCopy}>
                <Text
                  style={[
                    styles.methodTitle,
                    { color: paymentMethod === 'apple_pay' ? '#FFFFFF' : colors.text },
                  ]}
                >
                  Apple Pay
                </Text>
                <Text
                  style={[
                    styles.methodSubtitle,
                    { color: paymentMethod === 'apple_pay' ? '#FFFFFF' : colors.muted },
                  ]}
                >
                  Instant checkout · mock
                </Text>
              </View>
              <Ionicons
                name={paymentMethod === 'apple_pay' ? 'checkmark-circle' : 'ellipse-outline'}
                size={20}
                color={paymentMethod === 'apple_pay' ? '#FFFFFF' : colors.hint}
              />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setPaymentMethod('test_card')}
              activeOpacity={0.85}
              style={[
                styles.methodRow,
                paymentMethod === 'test_card'
                  ? styles.methodRowSelected
                  : { backgroundColor: '#FFFFFF', borderColor: colors.border },
              ]}
            >
              <View
                style={[
                  styles.iconChip,
                  {
                    backgroundColor:
                      paymentMethod === 'test_card' ? 'rgba(255,255,255,0.22)' : colors.inputBg,
                  },
                ]}
              >
                <Ionicons
                  name="card-outline"
                  size={18}
                  color={paymentMethod === 'test_card' ? '#FFFFFF' : colors.text}
                />
              </View>
              <View style={styles.methodCopy}>
                <Text
                  style={[
                    styles.methodTitle,
                    { color: paymentMethod === 'test_card' ? '#FFFFFF' : colors.text },
                  ]}
                >
                  Test Card
                </Text>
                <Text
                  style={[
                    styles.methodSubtitle,
                    { color: paymentMethod === 'test_card' ? '#FFFFFF' : colors.muted },
                  ]}
                >
                  Visa •••• 4242
                </Text>
              </View>
              <Ionicons
                name={paymentMethod === 'test_card' ? 'checkmark-circle' : 'ellipse-outline'}
                size={20}
                color={paymentMethod === 'test_card' ? '#FFFFFF' : colors.hint}
              />
            </TouchableOpacity>

            <TouchableOpacity
              onPress={handleMockPay}
              disabled={
                submitting ||
                uploadingReceipt ||
                !pickupName.trim() ||
                !receiptPhotoUrl ||
                !isConnected
              }
              activeOpacity={0.85}
              style={[
                styles.button,
                styles.payButton,
                { backgroundColor: colors.buttonBg },
                (submitting ||
                  uploadingReceipt ||
                  !isConnected ||
                  !pickupName.trim() ||
                  !receiptPhotoUrl) &&
                  styles.buttonDisabled,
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
            </BottomSheetView>
          </BottomSheet>
        </GestureHandlerRootView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeScreen: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  pageHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 4,
    paddingBottom: 16,
    gap: 12,
    backgroundColor: '#FFFFFF',
  },
  orderFormHeader: {
    paddingHorizontal: 0,
  },
  screen: {
    flex: 1,
  },
  trackingScreen: {
    flex: 1,
  },
  safetyFloat: {
    position: 'absolute',
    left: 16,
    zIndex: 20,
  },
  content: {
    paddingHorizontal: 20,
  },
  orderScroll: {
    overflow: 'visible',
  },
  orderFormContent: {
    overflow: 'visible',
  },
  placeSearch: {
    zIndex: 50,
    overflow: 'visible',
  },
  placeSearchDropoff: {
    zIndex: 40,
    overflow: 'visible',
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
    flex: 1,
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.6,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 24,
  },
  sectionLabel: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3,
    color: '#111827',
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
    color: '#6B7280',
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
    height: 56,
  },
  buttonDisabled: {
    opacity: 0.42,
  },
  buttonText: {
    fontSize: 18,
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
    color: '#6B7280',
  },
  nameInput: {
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    minHeight: 48,
    marginBottom: 8,
    letterSpacing: 0,
  },
  instructionsInput: {
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    fontSize: 15,
    minHeight: 72,
    marginBottom: 16,
    textAlignVertical: 'top',
    letterSpacing: 0,
  },
  proofImage: {
    width: '100%',
    height: 220,
    borderRadius: 16,
    marginTop: 8,
    marginBottom: 12,
  },
  proofPlaceholder: {
    height: 160,
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 8,
    marginBottom: 12,
  },
  receiptHint: {
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 10,
  },
  receiptUploadBtn: {
    minHeight: 96,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginBottom: 16,
  },
  receiptUploadText: {
    fontSize: 15,
    fontWeight: '600',
  },
  receiptPreviewWrap: {
    marginBottom: 16,
    gap: 10,
  },
  receiptPreview: {
    width: '100%',
    height: 180,
    borderRadius: 14,
  },
  receiptReplaceBtn: {
    minHeight: 44,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  receiptReplaceText: {
    fontSize: 14,
    fontWeight: '600',
  },
  checkoutRoot: {
    flex: 1,
  },
  sheetBackground: {
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
  },
  sheetHandle: {
    width: 40,
    height: 5,
    borderRadius: 999,
  },
  sheetContent: {
    paddingHorizontal: 20,
    paddingTop: 4,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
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
  methodRowSelected: {
    backgroundColor: '#FF5A1F',
    borderWidth: 0,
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
    letterSpacing: 0,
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
    letterSpacing: 0,
  },
});
