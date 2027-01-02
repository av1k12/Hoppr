import CachedImage from '@/components/CachedImage';
import LocationSearchBar, { SelectedLocation } from '@/components/LocationSearchBar';
import MapViewContainer from '@/components/MapViewContainer';
import OrderTrackingSheet from '@/components/OrderTrackingSheet';
import ProfileHeaderButton from '@/components/ProfileHeaderButton';
import { StripePayButton } from '@/components/StripePayButton';
import { isStripeConfigured } from '@/lib/stripePayments';
import {
  BASE_DELIVERY_FEE_CENTS,
  DETOUR_FEE_CENTS,
  PLATFORM_FEE_CENTS,
  TOTAL_FEE_CENTS,
} from '@/lib/fees';
import { useRealtimeReconnect } from '@/hooks/useRealtimeReconnect';
import { useOrdererLocationBias } from '@/hooks/useOrdererLocationBias';
import { useWalkerLiveLocation } from '@/hooks/useWalkerLiveLocation';
import { playAlertSound, playCompleteSound, playSuccessSound } from '@/lib/audio';
import { campusCenterForEmail } from '@/lib/campusBias';
import { LatLngPoint, parseGeoPoint } from '@/lib/geo';
import {
  dedupeRecentOrders,
  missingOrderFields,
  recentOrderFromOrder,
  type RecentOrder,
} from '@/lib/reorder';
import { resolveOrderPlaces } from '@/lib/orderPlace';
import { alertIfOffline } from '@/lib/network';
import {
  UPLOAD_RETRY_ATTEMPTS,
  isTransientNetworkError,
  uploadRetryDelayMs,
} from '@/lib/uploadRetry';
import {
  configureOrderNotifications,
  ensureNotificationPermissions,
  notifyChatMessage,
  notifyCourierOfCancellation,
  notifyOrderStatusChange,
  notifyUnattendedDoorDrop,
  notifyWalkerOfDropoffChange,
  registerExpoPushToken,
} from '@/lib/orderNotifications';
import { edgeFunctionErrorMessage } from '@/lib/edgeFunctions';
import { canEditDropoff, validateDropoffEdit } from '@/lib/orderFeedback';
import { generateIdempotencyKey, isIdempotencyConflictError } from '@/lib/orderIdempotency';
import { formatLockedUntil } from '@/lib/pinReset';
import { removeRealtimeChannel } from '@/lib/realtime';
import { supabase } from '@/lib/supabase';
import {
  buildWalkerRatingInsert,
  isDuplicateRatingError,
  shouldShowRatingPrompt,
} from '@/lib/walkerRatings';
import type { RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import { useAppStore } from '@/stores/app';
import { Order, OrderMessage, OrderStatus } from '@/types/database';
import { useColorScheme } from '@/components/useColorScheme';
import OrderChatModal from '@/components/OrderChatModal';
import SafetySheetModal, { SafetyHeaderButton } from '@/components/SafetySheetModal';
import { theme, ThemeColors } from '@/constants/Colors';
import { SHEET_SPRING } from '@/constants/motion';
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
  KeyboardAvoidingView,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Text, TextInput } from '@/components/AppText';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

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

/** The Order form in steps (Reel 3, Miller's Law): restaurant → dropoff →
 *  details → confirm. One screen, one job, one main button. */
const ORDER_STEPS = [
  { title: 'Choose a restaurant' },
  { title: 'Where should it go?' },
  { title: 'Your details' },
  { title: 'Review your order' },
] as const;

function formatCents(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function generatePickupCode() {
  return String(Math.floor(Math.random() * 10000)).padStart(4, '0');
}

function statusMeta(status: OrderStatus) {
  switch (status) {
    case 'pending_match':
      return { label: 'Finding a Hopper', tone: 'warning' as const };
    case 'matched':
      return { label: 'Hopper matched', tone: 'info' as const };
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
                <View style={[styles.timelineLine, { backgroundColor: colors.track }]}>
                  <View
                    style={[
                      styles.timelineLineFill,
                      {
                        // Progress starts partially filled (Goal-Gradient):
                        // past segments full, the current one half, the rest
                        // empty — never a bare zero bar.
                        width:
                          index < activeIndex ? '100%' : index === activeIndex ? '50%' : '0%',
                        backgroundColor: colors.accent,
                      },
                    ]}
                  />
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
  const [activeOrder, setActiveOrder] = useState<ActiveOrderView | null>(null);
  const [chatVisible, setChatVisible] = useState(false);
  const [chatUnread, setChatUnread] = useState(false);
  const chatVisibleRef = useRef(false);
  const [rating, setRating] = useState(0);
  const [selectedTipKey, setSelectedTipKey] = useState<TipPresetKey | null>(null);
  const [customTipText, setCustomTipText] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  // True once this delivered order already has a walker rating from the
  // requester. The prompt must not show twice for the same order.
  const [hasRated, setHasRated] = useState(false);
  const walkerPoint = useWalkerLiveLocation(activeOrder?.order.walker_id);
  // Biases both Places searches toward the orderer's live location; null
  // until it resolves (or when permission is denied), in which case the
  // search bars fall back to the Purdue default. Searching never waits on it.
  const ordererBiasCenter = useOrdererLocationBias();
  const userId = useAppStore((state) => state.userId);
  const { isConnected, realtimeEpoch } = useRealtimeReconnect();
  const [safetyVisible, setSafetyVisible] = useState(false);
  const [courierArrived, setCourierArrived] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  /** "PIN locked until 9:41 PM" — from pin-lockout-status, while arrived. */
  const [pinLockoutMessage, setPinLockoutMessage] = useState<string | null>(null);
  const [resettingPin, setResettingPin] = useState(false);
  const [editingDropoff, setEditingDropoff] = useState(false);
  const [editedDropoff, setEditedDropoff] = useState<SelectedLocation | null>(null);
  const [savingDropoff, setSavingDropoff] = useState(false);
  /** One idempotency key per place-order tap; reused on retry, cleared on payment. */
  const placeOrderKeyRef = useRef<string | null>(null);
  const creatingOrderRef = useRef(false);
  /** Backstop for the pg_cron schedule: sweep at most once a minute. */
  const lastSweepRef = useRef(0);
  const lastLockoutCheckRef = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const [campusEmail, setCampusEmail] = useState<string | null>(null);
  const [recentOrders, setRecentOrders] = useState<RecentOrder[]>([]);
  const [defaultDormApplied, setDefaultDormApplied] = useState(false);
  /** Which step of the Order form is showing (1–4), and the furthest step
   *  reached — earlier steps stay tappable in the progress bar. */
  const [orderStep, setOrderStep] = useState(1);
  const [visitedStep, setVisitedStep] = useState(1);
  // Step 3 shows "Required" under a field only after the student tries to
  // continue without it — the static "Required — ..." hints are gone.
  const [showStep3Errors, setShowStep3Errors] = useState(false);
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

  // A delivered order keeps showing the feedback screen until the
  // requester submits or skips, so check whether this order already has
  // a walker rating (e.g. rated, then the screen re-rendered). The RLS
  // policy + UNIQUE(order_id) are the real guards; this just keeps the
  // prompt from showing twice.
  useEffect(() => {
    const order = activeOrder?.order;
    if (!order || !userId) return;
    if (
      !shouldShowRatingPrompt({
        orderStatus: order.status,
        hasRated: false,
        isRequester: order.requester_id === userId,
      }) ||
      isUnattendedDoorDrop(order)
    ) {
      return;
    }
    let cancelled = false;
    void (async () => {
      const { data } = await supabase
        .from('walker_ratings')
        .select('id')
        .eq('order_id', order.id)
        .maybeSingle();
      if (!cancelled && data) setHasRated(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [activeOrder?.order.id, activeOrder?.order.status, userId]);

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
    setCampusEmail(null);
    setRecentOrders([]);
    setDefaultDormApplied(false);
    resetFeedbackForm();
  }, [userId]);

  /**
   * One-tap reorder: fills the form from a past order (or the saved
   * default dorm). The receipt screenshot is per-order, so it is still
   * collected fresh — the "still needed" line under the order button says
   * so instead of leaving the student guessing.
   */
  const applyRecentOrder = useCallback((recent: RecentOrder) => {
    setRestaurantPlace({
      name: recent.restaurantName,
      lat: recent.restaurantLat,
      lng: recent.restaurantLng,
      placeId: recent.restaurantPlaceId ?? '',
    });
    setDropoffPlace({
      name: recent.dropoffName,
      lat: recent.dropoffLat,
      lng: recent.dropoffLng,
      placeId: recent.dropoffPlaceId ?? '',
    });
    if (recent.pickupName) setPickupName(recent.pickupName);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, []);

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
      // An "Order again" tap in Past orders lands here with the details
      // prefilled; consume it once so a later visit starts fresh.
      const reorder = useAppStore.getState().pendingReorder;
      if (reorder) {
        useAppStore.getState().setPendingReorder(null);
        applyRecentOrder(reorder);
        // Restaurant, dropoff, and name are prefilled: land on Details.
        setOrderStep(3);
        setVisitedStep(3);
      }
    }, [fetchActiveOrder, applyRecentOrder])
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
      const now = Date.now();
      // Backstop for the pg_cron schedule: any open requester app sweeps
      // stale orders at most once a minute. Every sweep action is
      // time-gated and idempotent, so a repeated call is a no-op.
      if (now - lastSweepRef.current > 60000) {
        lastSweepRef.current = now;
        void supabase.functions.invoke('sweep-stale-orders', { body: {} });
      }
      // PIN lockout visibility while arrived: surface "locked until
      // HH:MM" so the requester can reset the PIN (below).
      if (status === 'arrived' && now - lastLockoutCheckRef.current > 15000) {
        lastLockoutCheckRef.current = now;
        void refreshPinLockout();
      }
    }, 4000);

    return () => clearInterval(timer);
  }, [activeOrder?.order.id, activeOrder?.order.status, fetchActiveOrder]);

  const refreshPinLockout = useCallback(async () => {
    const orderId = activeOrderRef.current?.order.id;
    if (!orderId || activeOrderRef.current?.order.status !== 'arrived') {
      setPinLockoutMessage(null);
      return;
    }
    const { data } = await supabase.functions.invoke('pin-lockout-status', {
      body: { order_id: orderId },
    });
    if (!data) return;
    const locked = (data as { locked?: boolean }).locked === true;
    const until = (data as { locked_until?: string | null }).locked_until ?? null;
    if (!locked || !until) {
      setPinLockoutMessage(null);
      return;
    }
    setPinLockoutMessage(`PIN locked until ${formatLockedUntil(Date.parse(until))}`);
  }, []);

  async function handleResetPin() {
    if (!activeOrder || resettingPin) return;
    setResettingPin(true);
    try {
      const { data, error } = await supabase.functions.invoke('reset-pickup-code', {
        body: { order_id: activeOrder.order.id },
      });
      if (error) {
        const serverMessage = await edgeFunctionErrorMessage(error);
        throw new Error(serverMessage ?? 'Could not reset the PIN.');
      }
      const newCode = String((data as { pickup_code?: string }).pickup_code ?? '');
      if (!/^\d{4}$/.test(newCode)) throw new Error('Could not reset the PIN.');
      setActiveOrder((current) =>
        current ? { ...current, order: { ...current.order, pickup_code: newCode } } : current
      );
      setPinLockoutMessage(null);
      Alert.alert('PIN reset', `Your new handoff PIN is ${newCode}. Share it with your Hopper.`);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Could not reset the PIN.');
    } finally {
      setResettingPin(false);
    }
  }

  function handleEditDropoff() {
    if (!activeOrder) return;
    const decision = canEditDropoff(activeOrder.order.status);
    if (!decision.ok) {
      Alert.alert('Cannot change dropoff', decision.error);
      return;
    }
    setEditedDropoff(null);
    setEditingDropoff(true);
  }

  async function handleSaveDropoff() {
    if (!activeOrder || !editedDropoff || savingDropoff) return;
    const validation = validateDropoffEdit({
      name: editedDropoff.name,
      lat: editedDropoff.lat,
      lng: editedDropoff.lng,
    });
    if (!validation.ok) {
      Alert.alert('Dropoff', validation.error);
      return;
    }
    setSavingDropoff(true);
    try {
      const { data, error } = await supabase
        .from('orders')
        .update({
          dropoff_name: editedDropoff.name,
          dropoff_place_id: editedDropoff.placeId || null,
          dropoff_lat: editedDropoff.lat,
          dropoff_lng: editedDropoff.lng,
        })
        .eq('id', activeOrder.order.id)
        .in('status', ['pending_match', 'matched'])
        .select('*')
        .single();
      if (error) throw error;
      if (!data) {
        throw new Error('The dropoff could not be changed. The order may have been picked up already.');
      }
      void notifyWalkerOfDropoffChange(activeOrder.order.id, editedDropoff.name);
      setActiveOrder(await hydrateActiveOrder(data as Order));
      setEditingDropoff(false);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Could not change the dropoff.');
    } finally {
      setSavingDropoff(false);
    }
  }

  useEffect(() => {
    const orderId = activeOrder?.order?.id;
    const status = activeOrder?.order?.status;

    if (status === 'arrived') {
      setCourierArrived(true);
      return;
    }

    if (!orderId || status !== 'picked_up') {
      // 'arrived' already returned above, so it cannot reach this branch.
      if (status !== 'picked_up') {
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

  async function loadOrderShortcuts() {
    const { data: userData } = await supabase.auth.getUser();
    if (!userData?.user) return;

    const { data: profileData } = await supabase
      .from('profiles')
      .select('campus_email, email, default_dorm_id')
      .eq('id', userData.user.id)
      .maybeSingle();
    const profileRow = profileData as {
      campus_email?: string | null;
      email?: string | null;
      default_dorm_id?: string | null;
    } | null;
    setCampusEmail(profileRow?.campus_email ?? profileRow?.email ?? null);

    // Prefill the dropoff from the student's saved default dorm, once.
    if (profileRow?.default_dorm_id && !defaultDormApplied) {
      const { data: nodeData } = await supabase
        .from('campus_nodes')
        .select('id, name, location')
        .eq('id', profileRow.default_dorm_id)
        .maybeSingle();
      const node = nodeData as { name?: string; location?: unknown } | null;
      const point = parseGeoPoint(node?.location);
      if (node?.name && point) {
        setDropoffPlace({
          name: node.name,
          lat: point.latitude,
          lng: point.longitude,
          placeId: '',
        });
        setDefaultDormApplied(true);
      }
    }

    const { data: historyData } = await supabase
      .from('orders')
      .select(
        'restaurant_name, restaurant_place_id, restaurant_lat, restaurant_lng, dropoff_name, dropoff_place_id, dropoff_lat, dropoff_lng, pickup_name'
      )
      .eq('requester_id', userData.user.id)
      .eq('status', 'delivered')
      .order('created_at', { ascending: false })
      .limit(6);
    setRecentOrders(
      dedupeRecentOrders(
        ((historyData ?? []) as Order[])
          .map(recentOrderFromOrder)
          .filter((recent): recent is RecentOrder => recent !== null)
      ).slice(0, 3)
    );
  }

  async function bootstrap() {
    try {
      await fetchActiveOrder();
      await loadOrderShortcuts();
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
      // Transient failures (airplane mode mid-upload, dropped connection)
      // retry the same bucket a few times before surfacing "Upload failed";
      // a missing bucket still falls through to the next bucket immediately.
      for (let attempt = 0; attempt < UPLOAD_RETRY_ATTEMPTS; attempt++) {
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
        if (isMissingBucketError(uploadError)) break;
        if (!isTransientNetworkError(uploadError)) throw uploadError;
        if (attempt < UPLOAD_RETRY_ATTEMPTS - 1) {
          await new Promise((resolve) => setTimeout(resolve, uploadRetryDelayMs(attempt)));
        }
      }
      // Retries exhausted on a transient error: fail instead of trying the
      // next bucket with the same broken connection.
      if (lastError && !isMissingBucketError(lastError)) {
        throw lastError;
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

  /**
   * Creates the order in `awaiting_payment` — it is NOT matchable yet.
   * The PaymentSheet (StripePayButton) charges it next; only after the
   * sheet reports success does handlePaymentSucceeded confirm the payment
   * server-side (confirm-order-payment), which flips it to `pending_match`.
   * The charge amount is derived server-side from the fee columns below,
   * never from anything the app sends.
   *
   * Double-tap safety: one idempotency key per place-order tap, reused
   * on retry. A second insert with the same key conflicts on the unique
   * index (23505) and the existing order is re-read instead of creating
   * a second order (and a second charge).
   */
  async function createAwaitingPaymentOrder(): Promise<Order | null> {
    if (alertIfOffline(isConnected)) return null;
    if (!restaurantPlace || !dropoffPlace) {
      Alert.alert('Selection Required', 'Search for a restaurant and a dropoff location.');
      return null;
    }

    const nameOnBag = pickupName.trim();
    if (!nameOnBag) {
      Alert.alert(
        'Pickup name required',
        'Enter the name on the restaurant order so your Hopper can claim the bag.'
      );
      return null;
    }

    if (!receiptPhotoUrl) {
      Alert.alert(
        'Order screenshot required',
        'Upload a screenshot of your restaurant order confirmation before paying.'
      );
      return null;
    }

    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData?.user) {
      Alert.alert('Authentication', 'Sign in is required before placing an order.');
      return null;
    }

    if (creatingOrderRef.current) return null;
    creatingOrderRef.current = true;
    try {
      const idempotencyKey = placeOrderKeyRef.current ?? generateIdempotencyKey();
      placeOrderKeyRef.current = idempotencyKey;

      const pickupCode = generatePickupCode();
      const { data: order, error: insertError } = await supabase
        .from('orders')
        .insert({
          requester_id: userData.user.id,
          idempotency_key: idempotencyKey,
          restaurant_name: restaurantPlace.name,
          restaurant_place_id: restaurantPlace.placeId || null,
          restaurant_lat: restaurantPlace.lat,
          restaurant_lng: restaurantPlace.lng,
          dropoff_name: dropoffPlace.name,
          dropoff_place_id: dropoffPlace.placeId || null,
          dropoff_lat: dropoffPlace.lat,
          dropoff_lng: dropoffPlace.lng,
          pickup_code: pickupCode,
          pickup_name: nameOnBag,
          status: 'awaiting_payment',
          base_delivery_fee: BASE_DELIVERY_FEE_CENTS,
          detour_fee: DETOUR_FEE_CENTS,
          platform_fee: PLATFORM_FEE_CENTS,
          receipt_photo_url: receiptPhotoUrl,
          dropoff_instructions: dropoffInstructions.trim() || null,
        })
        .select('*')
        .single();

      if (insertError) {
        if (isIdempotencyConflictError(insertError)) {
          // A previous tap already created this order — re-read it
          // instead of creating a second order and a second charge.
          const { data: existing } = await supabase
            .from('orders')
            .select('*')
            .eq('requester_id', userData.user.id)
            .eq('idempotency_key', idempotencyKey)
            .maybeSingle();
          if (existing) return existing as Order;
        }
        Alert.alert('Error', insertError.message || 'Could not place the order.');
        return null;
      }
      placeOrderKeyRef.current = null;
      return order as Order;
    } finally {
      creatingOrderRef.current = false;
    }
  }

  /** PaymentSheet succeeded: confirm the payment server-side. */
  async function handlePaymentSucceeded(order: Order) {
    // confirm-order-payment verifies the PaymentIntent with Stripe and
    // flips the order to pending_match. The client must not flip it
    // directly: the status trigger rejects awaiting_payment -> pending_match
    // for an unpaid order, so a crafted client cannot get a free delivery.
    // The stripe-webhook promotes the order too, so if confirmation fails
    // or is slow, poll briefly for the webhook to land before giving up.
    let confirmed: Order | null = null;
    const { error: confirmError } = await supabase.functions.invoke(
      'confirm-order-payment',
      { body: { order_id: order.id } }
    );
    if (!confirmError) {
      const { data } = await supabase
        .from('orders')
        .select('*')
        .eq('id', order.id)
        .maybeSingle();
      confirmed = (data as Order | null) ?? null;
    }
    if (!confirmed || confirmed.status !== 'pending_match') {
      for (let attempt = 0; attempt < 4; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const { data } = await supabase
          .from('orders')
          .select('*')
          .eq('id', order.id)
          .maybeSingle();
        const latest = (data as Order | null) ?? null;
        if (latest?.status === 'pending_match') {
          confirmed = latest;
          break;
        }
      }
    }

    if (!confirmed || confirmed.status !== 'pending_match') {
      Alert.alert(
        'Payment received',
        'Your payment went through but the order could not be confirmed. Pull to refresh — if it does not appear, contact support.'
      );
      setCheckoutVisible(false);
      return;
    }

    placeOrderKeyRef.current = null;
    setCheckoutVisible(false);
    setRestaurantPlace(null);
    setDropoffPlace(null);
    setPickupName('');
    setDropoffInstructions('');
    clearReceiptPhoto();
    playSuccessSound();
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setActiveOrder(await hydrateActiveOrder(confirmed));
  }

  /** Sheet cancelled or payment failed: drop the unpaid order so it never matches. */
  async function handlePaymentUnpaid(order: Order) {
    // A fresh tap places a fresh order with a fresh key.
    placeOrderKeyRef.current = null;
    await supabase
      .from('orders')
      .update({ status: 'cancelled' })
      .eq('id', order.id)
      .eq('status', 'awaiting_payment');
  }

  function resetFeedbackForm() {
    setRating(0);
    setSelectedTipKey(null);
    setCustomTipText('');
    setReviewNote('');
    setSubmittingFeedback(false);
    setHasRated(false);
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
      // The walker rating is the record that feeds the Hopper's average
      // on their profile. It goes in first: the RLS policy only lets the
      // order's own requester insert for a delivered order, and the
      // UNIQUE(order_id) constraint rejects a second rating for the same
      // order. A duplicate here means the prompt already did its job.
      const ratingInsert = buildWalkerRatingInsert({
        orderId: activeOrder.order.id,
        requesterId: userId ?? activeOrder.order.requester_id,
        walkerId: activeOrder.order.walker_id,
        stars: rating,
        comment: reviewNote,
      });
      if (!ratingInsert) {
        throw new Error('This delivery cannot be rated.');
      }
      const { error: ratingError } = await supabase
        .from('walker_ratings')
        .insert(ratingInsert);
      if (ratingError) {
        if (isDuplicateRatingError(ratingError)) {
          setHasRated(true);
          Alert.alert('Already rated', 'You already rated this Hopper.');
          setSubmittingFeedback(false);
          return;
        }
        throw ratingError;
      }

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

    const walkerOffline = Boolean(activeOrder.order.walker_offline_at);
    const inTransit =
      activeOrder.order.status === 'picked_up' || activeOrder.order.status === 'arrived';
    const copy = walkerOffline
      ? 'Your Hopper’s location hasn’t updated in a while. If you cancel now, you’ll get a refund.'
      : inTransit
        ? 'Your Hopper already picked up the food. If you cancel now, you will not get a refund.'
        : 'This cancels the delivery and refunds your payment. You can place a new order anytime.';

    Alert.alert(
      walkerOffline ? 'Cancel with a refund?' : inTransit ? 'Cancel without a refund?' : 'Cancel this order?',
      copy, [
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

    const orderId = activeOrder.order.id;
    const previousStatus = activeOrder.order.status;
    const hadPaymentIntent = Boolean(activeOrder.order.stripe_payment_intent_id);

    setCancelling(true);
    try {
      const { data, error } = await supabase
        .from('orders')
        .update({ status: 'cancelled' })
        .eq('id', orderId)
        .in('status', ['pending_match', 'matched', 'picked_up', 'arrived'])
        .select('id')
        .maybeSingle();

      if (error) throw error;
      if (!data) {
        throw new Error('This order could not be cancelled. It may already be delivered or cancelled.');
      }

      const courierId = activeOrder.order.walker_id;
      if (courierId) {
        void notifyCourierOfCancellation(orderId);
      }

      // Refundable before pickup: return the payment via the refund-order
      // Edge Function. A failed refund must not un-cancel the order.
      // Stalled-walker exception: when the sweeper flagged the walker
      // offline, a picked_up / arrived cancel refunds too.
      const walkerOffline = Boolean(activeOrder.order.walker_offline_at);
      const refundable =
        previousStatus === 'pending_match' ||
        previousStatus === 'matched' ||
        (walkerOffline &&
          (previousStatus === 'picked_up' || previousStatus === 'arrived'));
      if (refundable && hadPaymentIntent) {
        const { error: refundError } = await supabase.functions.invoke('refund-order', {
          body: { order_id: orderId },
        });
        if (refundError) {
          Alert.alert(
            'Order cancelled',
            'The order is cancelled, but the refund could not be processed automatically. Contact support for help.'
          );
        }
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

  // Places search follows the device location when known; with location
  // denied it falls back to the student's own campus (UC for uc.edu) so a
  // UC student without location still sees UC places, not Purdue's.
  const effectiveBiasCenter = ordererBiasCenter ?? campusCenterForEmail(campusEmail);
  // What the form still needs, in plain words, shown under the order
  // button so a student never taps a dead button wondering why.
  const missingFields = missingOrderFields({
    hasRestaurant: Boolean(restaurantPlace),
    hasDropoff: Boolean(dropoffPlace),
    hasPickupName: pickupName.trim().length > 0,
    hasReceipt: Boolean(receiptPhotoUrl),
  });
  // One step, one requirement: Continue stays greyed out (never hidden)
  // until its step is done. The Place button needs the whole form.
  const stepReady =
    orderStep === 1
      ? Boolean(restaurantPlace)
      : orderStep === 2
        ? Boolean(dropoffPlace)
        : orderStep === 3
          ? pickupName.trim().length > 0 && Boolean(receiptPhotoUrl)
          : true;
  const canPlaceOrder =
    Boolean(restaurantPlace) &&
    Boolean(dropoffPlace) &&
    pickupName.trim().length > 0 &&
    Boolean(receiptPhotoUrl) &&
    !submitting &&
    !uploadingReceipt &&
    !loading &&
    isConnected;
  function goNextStep() {
    // Step 3 validates on attempt instead of greying Continue out: tapping
    // with the name or screenshot missing just flags the empty fields.
    if (orderStep === 3 && !stepReady) {
      setShowStep3Errors(true);
      return;
    }
    setShowStep3Errors(false);
    const next = Math.min(ORDER_STEPS.length, orderStep + 1);
    setOrderStep(next);
    setVisitedStep((visited) => Math.max(visited, next));
  }
  function goBackStep() {
    setShowStep3Errors(false);
    setOrderStep((step) => Math.max(1, step - 1));
  }
  function jumpToStep(step: number) {
    if (step <= visitedStep) setOrderStep(step);
  }
  const contentStyle = [
    styles.content,
    { paddingTop: 8, paddingBottom: 28 + TAB_BAR_HEIGHT + insets.bottom },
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
            { backgroundColor: colors.background, paddingBottom: TAB_BAR_HEIGHT + insets.bottom },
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

    // Rated already: the prompt must not show twice for the same order.
    // The tip and note went in with the rating, so there is nothing left
    // to collect — just thank them and close the screen.
    if (hasRated) {
      return (
        <SafeAreaView style={styles.safeScreen} edges={['top']}>
          <StatusBar style="dark" />
          <View style={styles.pageHeader}>
            <Text style={[styles.title, { color: colors.text }]} numberOfLines={2}>
              Delivered!
            </Text>
            <ProfileHeaderButton />
          </View>
          <ScrollView
            style={[styles.screen, { backgroundColor: colors.background }]}
            contentContainerStyle={contentStyle}
            showsVerticalScrollIndicator={false}
            alwaysBounceVertical
            refreshControl={refreshControl}
          >
            <Text style={[styles.subtitle, { color: colors.muted }]}>
              Thanks for rating your Hopper. Your rating is on their profile now.
            </Text>
            <TouchableOpacity
              onPress={handleSkipFeedback}
              activeOpacity={0.85}
              style={[styles.button, { backgroundColor: colors.buttonBg }]}
            >
              <Text style={[styles.buttonText, { color: colors.buttonText }]}>Done</Text>
            </TouchableOpacity>
          </ScrollView>
        </SafeAreaView>
      );
    }

    return (
      <SafeAreaView style={styles.safeScreen} edges={['top']}>
        <StatusBar style="dark" />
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
          <Text style={[styles.sectionLabel, { color: colors.text }]}>Rate your Hopper</Text>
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
              Submit & finish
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
        <StatusBar style="light" />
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
            pinLockoutMessage={pinLockoutMessage}
            onResetPin={handleResetPin}
            resettingPin={resettingPin}
            walkerOffline={Boolean(activeOrder.order.walker_offline_at)}
            supportFlagged={Boolean(activeOrder.order.flagged_for_support)}
            dropoffEditable={
              activeOrder.order.status === 'pending_match' ||
              activeOrder.order.status === 'matched'
            }
            onEditDropoff={handleEditDropoff}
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
        <Modal
          visible={editingDropoff}
          animationType="slide"
          presentationStyle="pageSheet"
          onRequestClose={() => setEditingDropoff(false)}
        >
          <SafeAreaView style={[styles.safeScreen, { backgroundColor: colors.background }]}>
            <View style={{ padding: 20, gap: 12 }}>
              <Text style={[styles.title, { color: colors.text }]}>Change dropoff</Text>
              <Text style={{ color: colors.muted }}>
                You can move the dropoff until your Hopper picks the food up. Your Hopper will be notified.
              </Text>
              <LocationSearchBar
                placeholder="Search dorms or apartments"
                onLocationSelect={setEditedDropoff}
                biasCenter={effectiveBiasCenter}
                selectedLabel={editedDropoff?.name ?? activeOrder.dropoffName}
              />
              <TouchableOpacity
                onPress={handleSaveDropoff}
                disabled={!editedDropoff || savingDropoff}
                activeOpacity={0.85}
                style={{
                  paddingVertical: 16,
                  borderRadius: 16,
                  alignItems: 'center',
                  backgroundColor: colors.buttonBg,
                  opacity: !editedDropoff || savingDropoff ? 0.42 : 1,
                }}
              >
                <Text style={{ fontSize: 18, fontWeight: '700', color: colors.buttonText }}>
                  {savingDropoff ? 'Saving…' : 'Save dropoff'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setEditingDropoff(false)}
                disabled={savingDropoff}
                activeOpacity={0.8}
                style={{ paddingVertical: 12, alignItems: 'center' }}
              >
                <Text style={{ color: colors.muted }}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </SafeAreaView>
        </Modal>
      </>
    );
  }

  return (
    <SafeAreaView style={styles.safeScreen} edges={['top']}>
      <StatusBar style="dark" />
      {/* Fixed white header: the title and the step indicator stay pinned
          below the status bar, and the form scrolls behind them — scrolled
          content disappears under this opaque header instead of sliding
          over the title text. */}
      <View style={[styles.fixedHeader, { borderBottomColor: colors.border }]}>
        <View style={styles.pageHeader}>
          <Text style={[styles.title, { color: colors.text }]} numberOfLines={2}>
            Deliver to Your Dorm
          </Text>
          <ProfileHeaderButton />
        </View>
        <View style={styles.stepHeader}>
          <Text style={[styles.stepEyebrow, { color: colors.accent }]}>
            STEP {orderStep} OF {ORDER_STEPS.length}
          </Text>
          <Text style={[styles.stepTitle, { color: colors.text }]}>
            {ORDER_STEPS[orderStep - 1].title}
          </Text>
          <View
            style={styles.stepProgress}
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 1, max: ORDER_STEPS.length, now: orderStep }}
          >
            {ORDER_STEPS.map((step, index) => (
              <TouchableOpacity
                key={step.title}
                disabled={index + 1 > visitedStep}
                onPress={() => jumpToStep(index + 1)}
                activeOpacity={0.8}
                style={styles.stepSegmentHit}
              >
                <View
                  style={[
                    styles.stepSegment,
                    { backgroundColor: index < orderStep ? colors.accent : colors.track },
                  ]}
                />
              </TouchableOpacity>
            ))}
          </View>
        </View>
      </View>
      <KeyboardAvoidingView
        style={styles.keyboardView}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={0}
      >
      <ScrollView
        style={[styles.screen, styles.orderScroll, { backgroundColor: '#FFFFFF' }]}
        contentContainerStyle={[styles.content, styles.orderFormContent, { paddingTop: 8, paddingBottom: 20 }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical
        refreshControl={refreshControl}
      >
        {orderStep === 1 ? (
          <>
      {recentOrders.length > 0 ? (
        <>
          <View style={styles.sectionLabelRow}>
            <Ionicons name="time-outline" size={18} color={colors.accent} />
            <Text style={[styles.sectionLabelInline, { color: colors.text }]}>Order again</Text>
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.recentRow}
          >
            {recentOrders.map((recent) => (
              <TouchableOpacity
                key={`${recent.restaurantName}|${recent.dropoffName}`}
                onPress={() => {
                  applyRecentOrder(recent);
                  // Land on step 2, not step 3: the dropoff stays prefilled
                  // from the last order, but the student still sees the
                  // "Where should it go?" page and can confirm or change it
                  // instead of it being silently skipped.
                  setOrderStep(2);
                  setVisitedStep(2);
                }}
                activeOpacity={0.85}
                style={[
                  styles.recentChip,
                  { borderColor: colors.selectedBg, backgroundColor: colors.selectedBg },
                ]}
              >
                <Text style={[styles.recentChipTitle, { color: colors.selectedText }]} numberOfLines={1}>
                  {recent.restaurantName}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </>
      ) : null}
      <View style={styles.sectionLabelRow}>
        <Ionicons name="restaurant-outline" size={18} color={colors.accent} />
        <Text style={[styles.sectionLabelInline, { color: colors.text }]}>Restaurant</Text>
      </View>
      <View style={styles.placeSearch}>
        <LocationSearchBar
          placeholder="Search restaurants"
          onLocationSelect={setRestaurantPlace}
          biasCenter={effectiveBiasCenter}
          selectedLabel={restaurantPlace?.name ?? null}
          dropdownMode="inline"
        />
      </View>
          </>
        ) : null}
        {orderStep === 2 ? (
          <>
      <View style={styles.sectionLabelRow}>
        <Ionicons name="location-outline" size={18} color={colors.accent} />
        <Text style={[styles.sectionLabelInline, { color: colors.text }]}>Dropoff</Text>
      </View>
      <View style={styles.placeSearchDropoff}>
        <LocationSearchBar
          placeholder="Search dorms or apartments"
          onLocationSelect={setDropoffPlace}
          biasCenter={effectiveBiasCenter}
          selectedLabel={dropoffPlace?.name ?? null}
          dropdownMode="inline"
        />
      </View>
          </>
        ) : null}
        {orderStep === 3 ? (
          <>
      <View style={styles.sectionLabelRow}>
        <Ionicons name="person-outline" size={18} color={colors.accent} />
        <Text style={[styles.sectionLabelInline, { color: colors.text }]}>Order name</Text>
      </View>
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
        {showStep3Errors && pickupName.trim().length === 0 ? (
          <Text style={[styles.requiredText, { color: colors.error }]}>Required</Text>
        ) : null}
      </View>

      <View style={styles.sectionLabelRow}>
        <Ionicons name="chatbox-ellipses-outline" size={18} color={colors.accent} />
        <Text style={[styles.sectionLabelInline, { color: colors.text }]}>Instructions (optional)</Text>
      </View>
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

      <View style={styles.sectionLabelRow}>
        <Ionicons name="image-outline" size={18} color={colors.accent} />
        <Text style={[styles.sectionLabelInline, { color: colors.text }]}>Order screenshot</Text>
      </View>
      <View style={[styles.card, { backgroundColor: '#FFFFFF', borderColor: colors.border }]}>
        {showStep3Errors && !receiptPhotoUrl ? (
          <Text style={[styles.requiredText, { color: colors.error, marginBottom: 12 }]}>
            Required
          </Text>
        ) : null}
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
          </>
        ) : null}
        {orderStep === 4 ? (
          <>
      <View style={[styles.card, { backgroundColor: '#FFFFFF', borderColor: colors.border }]}>
        <View style={styles.sectionLabelRow}>
          <Ionicons name="receipt-outline" size={18} color={colors.accent} />
          <Text style={[styles.sectionLabelInline, { color: colors.text }]}>Your order</Text>
        </View>
        <View style={styles.previewRow}>
          <Text style={[styles.previewLabel, { color: colors.muted }]}>Restaurant</Text>
          <Text style={[styles.previewValue, { color: colors.text }]} numberOfLines={2}>
            {restaurantPlace?.name}
          </Text>
        </View>
        <View style={styles.previewRow}>
          <Text style={[styles.previewLabel, { color: colors.muted }]}>Dropoff</Text>
          <Text style={[styles.previewValue, { color: colors.text }]} numberOfLines={2}>
            {dropoffPlace?.name}
          </Text>
        </View>
        <View style={styles.previewRow}>
          <Text style={[styles.previewLabel, { color: colors.muted }]}>Order name</Text>
          <Text style={[styles.previewValue, { color: colors.text }]} numberOfLines={1}>
            {pickupName.trim()}
          </Text>
        </View>
        {dropoffInstructions.trim() ? (
          <View style={styles.previewRow}>
            <Text style={[styles.previewLabel, { color: colors.muted }]}>Instructions</Text>
            <Text style={[styles.previewValue, { color: colors.text }]} numberOfLines={2}>
              {dropoffInstructions.trim()}
            </Text>
          </View>
        ) : null}
        {receiptPhotoUri ? (
          <View style={styles.previewRow}>
            <Text style={[styles.previewLabel, { color: colors.muted }]}>Screenshot</Text>
            <Image source={{ uri: receiptPhotoUri }} style={styles.previewThumb} />
          </View>
        ) : null}
      </View>

      <View style={[styles.card, { backgroundColor: '#FFFFFF', borderColor: colors.border }]}>
        <View style={styles.sectionLabelRow}>
          <Ionicons name="receipt-outline" size={18} color={colors.accent} />
          <Text style={[styles.sectionLabelInline, { color: colors.text }]}>Order total</Text>
        </View>
        <View style={styles.priceRow}>
          <Text style={[styles.priceLabel, { color: colors.muted }]}>Delivery fee</Text>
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
        <Text style={[styles.hint, { color: colors.hint }]}>
          Delivery only — you pay the restaurant separately for the food.
        </Text>
      </View>
          </>
        ) : null}
    </ScrollView>
      <View
        style={[
          styles.stepFooter,
          {
            backgroundColor: '#FFFFFF',
            borderTopColor: colors.border,
            marginBottom: TAB_BAR_HEIGHT + insets.bottom,
          },
        ]}
      >
        {orderStep === 4 && missingFields.length > 0 ? (
          <Text style={[styles.missingHint, { color: colors.muted }]}>
            Still needed: {missingFields.join(', ')}.
          </Text>
        ) : null}
        <View style={styles.stepFooterRow}>
          {orderStep > 1 ? (
            <TouchableOpacity
              onPress={goBackStep}
              activeOpacity={0.8}
              style={[styles.backButton, { borderColor: colors.border }]}
            >
              <Text style={[styles.backButtonText, { color: colors.text }]}>Back</Text>
            </TouchableOpacity>
          ) : null}
          {orderStep < ORDER_STEPS.length ? (
            <TouchableOpacity
              onPress={goNextStep}
              disabled={orderStep !== 3 && !stepReady}
              activeOpacity={0.85}
              style={[
                styles.footerButton,
                { backgroundColor: colors.buttonBg },
                orderStep !== 3 && !stepReady && styles.buttonDisabled,
              ]}
            >
              <Text style={[styles.buttonText, { color: colors.buttonText }]}>Continue</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              onPress={openCheckout}
              disabled={!canPlaceOrder}
              activeOpacity={0.85}
              style={[
                styles.footerButton,
                { backgroundColor: colors.buttonBg },
                !canPlaceOrder && styles.buttonDisabled,
              ]}
            >
              <Text style={[styles.buttonText, { color: colors.buttonText }]}>Place delivery order</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
      </KeyboardAvoidingView>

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
            animationConfigs={SHEET_SPRING}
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
                <Text style={[styles.priceLabel, { color: colors.muted }]}>Delivery fee</Text>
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
              <Text style={[styles.hint, { color: colors.hint }]}>
                Delivery only — you pay the restaurant separately for the food.
              </Text>
            </View>

            <Text style={[styles.methodLabel, { color: colors.muted }]}>Payment method</Text>
            <Text style={[styles.hint, { color: colors.muted, marginBottom: 12 }]}>
              Pay securely with Apple Pay or a card. Stripe handles your payment details —
              Hoppr never sees your card number.
            </Text>

            {isStripeConfigured() ? (
              <StripePayButton
                disabled={
                  submitting ||
                  uploadingReceipt ||
                  !pickupName.trim() ||
                  !receiptPhotoUrl ||
                  !isConnected
                }
                label={`Pay ${formatCents(TOTAL_FEE_CENTS)}`}
                onCreateOrder={createAwaitingPaymentOrder}
                onPaid={handlePaymentSucceeded}
                onUnpaid={handlePaymentUnpaid}
                onProcessingChange={setSubmitting}
              />
            ) : (
              <View
                style={[
                  styles.button,
                  styles.payButton,
                  { backgroundColor: colors.buttonBg, opacity: 0.42 },
                ]}
              >
                <Text style={[styles.buttonText, { color: colors.buttonText }]}>
                  Card payments aren’t set up yet
                </Text>
              </View>
            )}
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
  keyboardView: {
    flex: 1,
  },
  fixedHeader: {
    backgroundColor: '#FFFFFF',
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingBottom: 12,
  },
  stepHeader: {
    paddingHorizontal: 20,
  },
  stepEyebrow: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    marginBottom: 6,
  },
  stepTitle: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.4,
    marginBottom: 12,
  },
  stepProgress: {
    flexDirection: 'row',
    gap: 6,
  },
  stepSegmentHit: {
    flex: 1,
    paddingVertical: 4,
  },
  stepSegment: {
    height: 4,
    borderRadius: 999,
  },
  stepFooter: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 12,
    // marginBottom is set inline where the footer renders: it must clear
    // the tab bar (TAB_BAR_HEIGHT + the bottom safe-area inset).
  },
  stepFooterRow: {
    flexDirection: 'row',
    gap: 12,
  },
  backButton: {
    width: 88,
    height: 56,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backButtonText: {
    fontSize: 16,
    fontWeight: '600',
  },
  footerButton: {
    flex: 1,
    height: 56,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 16,
    marginBottom: 12,
  },
  previewLabel: {
    fontSize: 14,
    paddingTop: 1,
  },
  previewValue: {
    fontSize: 14,
    fontWeight: '600',
    textAlign: 'right',
    flex: 1,
  },
  previewThumb: {
    width: 96,
    height: 64,
    borderRadius: 10,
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
    flex: 1,
  },
  orderFormContent: {
    // No overflow visible here on purpose: with it, scrolled content
    // painted outside the ScrollView's frame, over the fixed header and
    // the status bar. Clipped, content slides under the opaque header.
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
  sectionLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 12,
  },
  sectionLabelInline: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3,
    color: '#111827',
  },
  recentRow: {
    gap: 10,
    // The trailing padding is what makes the row end cleanly: without it
    // the last chip is sliced by the screen edge and reads as a bug. Sized
    // so two chips fit fully and the next one peeks by about half — the
    // peek is the "scroll for more" signal, not a cut-off card.
    paddingRight: 20,
    marginBottom: 20,
  },
  recentChip: {
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minWidth: 148,
    maxWidth: 200,
    gap: 2,
  },
  recentChipTitle: {
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  missingHint: {
    fontSize: 13,
    textAlign: 'center',
    marginBottom: 10,
  },
  requiredText: {
    fontSize: 13,
    fontWeight: '600',
    marginTop: 8,
  },
  list: {
    gap: 10,
    marginBottom: 24,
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
    fontVariant: ['tabular-nums'],
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 8,
  },
  totalLabel: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
    fontVariant: ['tabular-nums'],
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
    overflow: 'hidden',
  },
  timelineLineFill: {
    height: '100%',
    borderRadius: 999,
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
