import ActiveRouteSheet from '@/components/ActiveRouteSheet';
import CourierDeliveryPanel from '@/components/CourierDeliveryPanel';
import LocationSearchBar, { SelectedLocation } from '@/components/LocationSearchBar';
import { BASE_EARNING_CENTS } from '@/components/EarningsSummary';
import MapViewContainer from '@/components/MapViewContainer';
import ProfileHeaderButton from '@/components/ProfileHeaderButton';
import { useOrdererLocationBias } from '@/hooks/useOrdererLocationBias';
import { useRealtimeReconnect } from '@/hooks/useRealtimeReconnect';
import { useWalkerLocationWatch } from '@/hooks/useWalkerLocationWatch';
import { playAlertSound, playCompleteSound, playSuccessSound } from '@/lib/audio';
import { LatLngPoint, parseGeoPoint, toEwktPoint } from '@/lib/geo';
import { haversineMeters } from '@/lib/detour';
import { reportError } from '@/lib/logger';
import { resolveOrderPlaces } from '@/lib/orderPlace';
import { acceptPendingOrder, findPendingOrdersForDropoff } from '@/lib/matching';
import { EligibleOrderRow, sortEligibleOrders } from '@/lib/matchingSelection';
import { alertIfOffline } from '@/lib/network';
import {
  UPLOAD_RETRY_ATTEMPTS,
  isTransientNetworkError,
  uploadRetryDelayMs,
} from '@/lib/uploadRetry';
import { notifyChatMessage, notifyRequesterOfRelease, notifyRequesterOfStatus, registerExpoPushToken } from '@/lib/orderNotifications';
import { edgeFunctionErrorMessage } from '@/lib/edgeFunctions';
import { removeRealtimeChannel } from '@/lib/realtime';
import { supabase } from '@/lib/supabase';
import { useAppStore } from '@/stores/app';
import { ActiveWalk, CampusNode, Order, OrderMessage, OrderStatus, Profile } from '@/types/database';
import type { RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import { useColorScheme } from '@/components/useColorScheme';
import DeliveryCompleteCelebration from '@/components/DeliveryCompleteCelebration';
import OrderChatModal from '@/components/OrderChatModal';
import SafetySheetModal, { SafetyHeaderButton } from '@/components/SafetySheetModal';
import { theme } from '@/constants/Colors';
import { TAB_BAR_HEIGHT } from '@/constants/tabBar';
import { Ionicons } from '@expo/vector-icons';
import Slider from '@react-native-community/slider';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Easing,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { Text } from '@/components/AppText';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

type ActiveDelivery = {
  order: Order;
  pickupLocation: string;
  dropoffDestination: string;
  pickupPoint: LatLngPoint | null;
  dropoffPoint: LatLngPoint | null;
};

type HopTravelMode = 'walking' | 'bicycling';

type LiveWalk = {
  id: string;
  expiresAt: string;
  destinationNodeId: string | null;
  destinationName: string;
  destinationPlaceId: string | null;
  destinationLat: number | null;
  destinationLng: number | null;
  detourToleranceMeters: number;
  travelMode: HopTravelMode;
};

function normalizeTravelMode(value: unknown): HopTravelMode {
  return value === 'bicycling' ? 'bicycling' : 'walking';
}

function offerPayoutCents(order: Order) {
  return (order.base_delivery_fee ?? BASE_EARNING_CENTS) + (order.detour_fee ?? 0) + (order.tip_amount ?? 0);
}

function formatCountdown(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

const ACTIVE_ORDER_STATUSES: OrderStatus[] = ['matched', 'picked_up', 'arrived'];

const DORM_ARRIVAL_MESSAGE = "I've arrived at the dorm. Please share your 4-digit PIN.";

function orderPickupName(order: Order) {
  const name = order.pickup_name?.trim();
  return name && name.length > 0 ? name : 'the requester';
}

async function hydrateDelivery(order: Order): Promise<ActiveDelivery> {
  const places = await resolveOrderPlaces(order);

  return {
    order,
    pickupLocation: places.restaurant.name,
    dropoffDestination: places.dropoff.name,
    pickupPoint: places.restaurant.point,
    dropoffPoint: places.dropoff.point,
  };
}

function isMissingColumnError(error: { message?: string; code?: string } | null) {
  const message = (error?.message ?? '').toLowerCase();
  return (
    Boolean(error?.code === 'PGRST204' || error?.code === '42703') ||
    message.includes('pickup_photo_url') ||
    message.includes('schema cache') ||
    message.includes('could not find the')
  );
}

function isMissingBucketError(error: { message?: string } | null) {
  const message = (error?.message ?? '').toLowerCase();
  return message.includes('bucket') && (message.includes('not found') || message.includes('does not exist'));
}

const PICKUP_PHOTO_BUCKETS = ['deliveries', 'receipts', 'dropoff-photos'] as const;

export default function WalkerScreen() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();
  const [nodes, setNodes] = useState<CampusNode[]>([]);
  const [destination, setDestination] = useState<SelectedLocation | null>(null);
  const [detourMeters, setDetourMeters] = useState(300);
  const [travelMode, setTravelMode] = useState<HopTravelMode>('walking');
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [activeDelivery, setActiveDelivery] = useState<ActiveDelivery | null>(null);
  const [pickupInput, setPickupInput] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  /** "PIN locked until 9:41 PM" — from pin-lockout-status, shown at the door. */
  const [pinLockoutMessage, setPinLockoutMessage] = useState<string | null>(null);
  const [pickupPhotoUri, setPickupPhotoUri] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [updatingOrder, setUpdatingOrder] = useState(false);
  const [chatVisible, setChatVisible] = useState(false);
  /** Full-screen delivery celebration: set on completion, cleared by Done. */
  const [celebration, setCelebration] = useState<{ amountCents: number | null } | null>(null);
  const [chatUnread, setChatUnread] = useState(false);
  const chatVisibleRef = useRef(false);
  const [safetyVisible, setSafetyVisible] = useState(false);
  const [liveWalk, setLiveWalk] = useState<LiveWalk | null>(null);
  const [walkRemainingMs, setWalkRemainingMs] = useState(0);
  const lastSliderHaptic = useRef(300);
  const expiringWalkRef = useRef(false);
  const activeDeliveryIdRef = useRef<string | null>(null);
  const declinedOrderIdsRef = useRef<Set<string>>(new Set());
  const detourToleranceMetersRef = useRef(300);
  const eligibleOrderIdsRef = useRef<Set<string>>(new Set());
  const trackingWalkIdRef = useRef<string | null>(null);
  const onlinePulse = useRef(new Animated.Value(1)).current;
  /** Eligible orders near the walker's route, closest detour first. */
  const [eligibleOrders, setEligibleOrders] = useState<EligibleOrderRow[]>([]);
  const [eligibleOrdersLoading, setEligibleOrdersLoading] = useState(false);
  const [claimingOrderId, setClaimingOrderId] = useState<string | null>(null);
  const [arrivedAtDorm, setArrivedAtDorm] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const userId = useAppStore((state) => state.userId);
  const { isConnected, realtimeEpoch } = useRealtimeReconnect();
  // Bias the "Where are you heading?" Places search toward the walker's live
  // device location (Purdue center fallback inside LocationSearchBar when
  // unavailable), same as the order screen — so a UC walker sees UC places.
  const walkerBiasCenter = useOrdererLocationBias();

  const clearActiveDeliveryLocal = useCallback(() => {
    activeDeliveryIdRef.current = null;
    setActiveDelivery(null);
    setChatVisible(false);
    setChatUnread(false);
    setSafetyVisible(false);
    setPickupInput('');
    setCodeError(null);
    setPickupPhotoUri(null);
    setPhotoError(null);
    setArrivedAtDorm(false);
  }, []);

  const liveWalkRef = useRef<LiveWalk | null>(null);
  useEffect(() => {
    liveWalkRef.current = liveWalk;
  }, [liveWalk]);

  useEffect(() => {
    activeDeliveryIdRef.current = activeDelivery?.order.id ?? null;
  }, [activeDelivery?.order.id]);

  useEffect(() => {
    chatVisibleRef.current = chatVisible;
  }, [chatVisible]);

  useEffect(() => {
    setArrivedAtDorm(false);
    setPickupPhotoUri(null);
    setPhotoError(null);
  }, [activeDelivery?.order.id]);

  useEffect(() => {
    if (activeDelivery?.order.status === 'arrived') {
      setArrivedAtDorm(true);
      return;
    }

    const orderId = activeDelivery?.order.id;
    if (!orderId || activeDelivery.order.status !== 'picked_up') return;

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
      if (arrived) setArrivedAtDorm(true);
    }

    void hydrateArrival();
    return () => {
      cancelled = true;
    };
  }, [activeDelivery?.order.id, activeDelivery?.order.status]);

  useEffect(() => {
    eligibleOrderIdsRef.current = new Set(eligibleOrders.map((row) => row.order.id));
  }, [eligibleOrders]);

  useEffect(() => {
    detourToleranceMetersRef.current = liveWalk?.detourToleranceMeters ?? 300;
  }, [liveWalk?.detourToleranceMeters]);

  useEffect(() => {
    if (userId) return;
    setActiveDelivery(null);
    setLiveWalk(null);
    setWalkRemainingMs(0);
    setEligibleOrders([]);
    setDestination(null);
    declinedOrderIdsRef.current = new Set();
    setChatVisible(false);
    setProfile(null);
    setPickupInput('');
    setPickupPhotoUri(null);
    setArrivedAtDorm(false);
  }, [userId]);

  useEffect(() => {
    if (!userId || !useAppStore.getState().pushNotificationsEnabled) return;

    void (async () => {
      const token = await registerExpoPushToken();
      if (!token) return;
      await supabase.from('profiles').update({ push_token: token }).eq('id', userId);
    })();
  }, [userId]);

  const isLiveDelivery =
    activeDelivery?.order.status === 'matched' ||
    activeDelivery?.order.status === 'picked_up' ||
    activeDelivery?.order.status === 'arrived';

  useEffect(() => {
    if (liveWalk?.id) trackingWalkIdRef.current = liveWalk.id;
  }, [liveWalk?.id]);

  const handleLocationError = useCallback((message: string) => {
    Alert.alert('Location', message);
  }, []);

  const courierPoint = useWalkerLocationWatch({
    enabled: isLiveDelivery || Boolean(liveWalk),
    walkId: liveWalk?.id ?? trackingWalkIdRef.current,
    onError: handleLocationError,
  });

  useEffect(() => {
    bootstrap();
  }, []);

  useEffect(() => {
    if (!activeDelivery) return;
    const timer = setInterval(() => {
      void fetchActiveDelivery({ silent: true });
    }, 4000);
    return () => clearInterval(timer);
  }, [activeDelivery?.order.id]);

  // PIN lockout visibility: while arrived, poll the lockout state so the
  // walker sees "PIN locked until HH:MM" instead of guessing why the code
  // keeps failing. The requester can reset the PIN from their screen.
  useEffect(() => {
    if (!activeDelivery || activeDelivery.order.status !== 'arrived') {
      setPinLockoutMessage(null);
      return;
    }
    let cancelled = false;
    async function refreshLockout() {
      const { data } = await supabase.functions.invoke('pin-lockout-status', {
        body: { order_id: activeDelivery!.order.id },
      });
      if (cancelled || !data) return;
      const locked = (data as { locked?: boolean }).locked === true;
      const until = (data as { locked_until?: string | null }).locked_until ?? null;
      if (!locked || !until) {
        setPinLockoutMessage(null);
        return;
      }
      const date = new Date(until);
      const hours = date.getHours();
      const hour12 = hours % 12 === 0 ? 12 : hours % 12;
      const ampm = hours < 12 ? 'AM' : 'PM';
      setPinLockoutMessage(
        `PIN locked until ${hour12}:${String(date.getMinutes()).padStart(2, '0')} ${ampm}`
      );
    }
    void refreshLockout();
    const timer = setInterval(() => void refreshLockout(), 30000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeDelivery?.order.id, activeDelivery?.order.status]);

  useEffect(() => {
    if (!liveWalk || activeDelivery) return;

    const tick = () => {
      const remaining = new Date(liveWalk.expiresAt).getTime() - Date.now();
      setWalkRemainingMs(Math.max(0, remaining));
      if (remaining <= 0) {
        expireLiveWalk('timeout');
      }
    };

    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [liveWalk?.id, liveWalk?.expiresAt, activeDelivery]);

  useEffect(() => {
    if (!liveWalk || activeDelivery) {
      onlinePulse.stopAnimation();
      onlinePulse.setValue(1);
      return;
    }

    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(onlinePulse, {
          toValue: 0.35,
          duration: 900,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(onlinePulse, {
          toValue: 1,
          duration: 900,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ])
    );
    pulse.start();
    return () => {
      pulse.stop();
      onlinePulse.setValue(1);
    };
  }, [liveWalk?.id, activeDelivery, onlinePulse]);

  // The walker's eligible-orders list: every pending order within the
  // detour tolerance, closest detour first. No more one-at-a-time offer
  // modals — at scale that spams the walker with a popup per order.
  // Discovery polls the matching RPC (see the effect below for why it
  // cannot subscribe to Realtime INSERTs on orders).
  const loadEligibleOrders = useCallback(async () => {
    const walk = liveWalkRef.current;
    if (
      !walk ||
      activeDeliveryIdRef.current ||
      (walk.destinationLat == null && walk.destinationLng == null && !walk.destinationNodeId)
    ) {
      setEligibleOrders([]);
      return;
    }

    setEligibleOrdersLoading(true);
    try {
      const orders = await findPendingOrdersForDropoff(
        {
          nodeId: walk.destinationNodeId,
          latitude: walk.destinationLat,
          longitude: walk.destinationLng,
        },
        detourToleranceMetersRef.current,
        [...declinedOrderIdsRef.current],
        userId
      );
      if (orders.length === 0) {
        setEligibleOrders([]);
        return;
      }
      const destination = walkerDestinationPoint(walk);
      const rows = await Promise.all(
        orders.map(async (order) => {
          const delivery = await hydrateDelivery(order);
          const detourMeters =
            destination && delivery.dropoffPoint
              ? haversineMeters(destination, delivery.dropoffPoint)
              : null;
          return {
            order,
            restaurantName: delivery.pickupLocation,
            dropoffName: delivery.dropoffDestination,
            payoutCents: offerPayoutCents(order),
            detourMeters,
            waitingMinutes: Math.max(
              0,
              Math.floor((Date.now() - Date.parse(order.created_at)) / 60000)
            ),
          } satisfies EligibleOrderRow;
        })
      );
      setEligibleOrders(sortEligibleOrders(rows));
    } catch (error: any) {
      // A tripped global rate limit is transient: the next 15s tick
      // retries, and the list just stays as it is. Do not report it —
      // reporting every poll would spam Sentry for a self-healing blip.
      const message = typeof error?.message === 'string' ? error.message : '';
      if (!message.includes('Too many requests')) {
        reportError(error, { message: 'Failed to load pending dropoff orders' });
      }
    } finally {
      setEligibleOrdersLoading(false);
    }
  }, [nodes, userId]);

  // The walker's destination as a point: live coordinates when the walk
  // has them, otherwise the seeded campus node's location.
  function walkerDestinationPoint(walk: LiveWalk): LatLngPoint | null {
    if (walk.destinationLat != null && walk.destinationLng != null) {
      return { latitude: walk.destinationLat, longitude: walk.destinationLng };
    }
    const node = nodes.find((n) => n.id === walk.destinationNodeId);
    return node ? parseGeoPoint(node.location) : null;
  }

  const releaseCancelledDelivery = useCallback(async () => {
    clearActiveDeliveryLocal();
    Alert.alert(
      'Order cancelled by requester',
      'If you already picked it up, enjoy the free food!'
    );

    const walk = liveWalkRef.current;
    if (walk?.id) {
      const { error } = await supabase
        .from('active_walks')
        .update({ is_matched: false })
        .eq('id', walk.id);
      if (error) {
        reportError(error, { message: 'Failed to reopen walk after cancel' });
      }
    }

    void loadEligibleOrders();
  }, [clearActiveDeliveryLocal, loadEligibleOrders]);

  const handleIncomingOrderUpdate = useCallback(
    async (payload: RealtimePostgresChangesPayload<Order>) => {
      const next = payload.new as Order;
      const previous = payload.old as Partial<Order>;

      const { data: userData } = await supabase.auth.getUser();
      const currentUserId = userData?.user?.id;
      if (!currentUserId) return;

      const assignedToMe = next.walker_id === currentUserId;
      const wasMine =
        previous.walker_id === currentUserId || activeDeliveryIdRef.current === next.id;

      if (!assignedToMe && wasMine) {
        if (activeDeliveryIdRef.current === next.id) {
          if (next.status === 'cancelled') {
            await releaseCancelledDelivery();
          } else {
            clearActiveDeliveryLocal();
          }
        }
        return;
      }

      if (!assignedToMe) {
        if (
          eligibleOrderIdsRef.current.has(next.id) &&
          next.status !== 'pending_match'
        ) {
          void loadEligibleOrders();
        }
        return;
      }

      if (next.status === 'cancelled') {
        if (activeDeliveryIdRef.current === next.id) {
          await releaseCancelledDelivery();
        }
        return;
      }

      if (next.status === 'delivered') {
        if (activeDeliveryIdRef.current === next.id) {
          clearActiveDeliveryLocal();
        }
        return;
      }

      if (!ACTIVE_ORDER_STATUSES.includes(next.status)) return;

      const delivery = await hydrateDelivery(next);
      setActiveDelivery(delivery);
      setEligibleOrders((rows) => rows.filter((row) => row.order.id !== next.id));
    },
    [clearActiveDeliveryLocal, loadEligibleOrders, releaseCancelledDelivery]
  );

  const openChat = useCallback(() => {
    setChatUnread(false);
    setChatVisible(true);
  }, []);
  const openSafety = useCallback(() => setSafetyVisible(true), []);

  useEffect(() => {
    const orderId = activeDelivery?.order.id;
    if (!orderId || !userId) return;

    const channel = supabase
      .channel(`courier-chat-alerts-${orderId}-${realtimeEpoch}`)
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
          void notifyChatMessage(String(next.body ?? ''));
        }
      )
      .subscribe();

    return () => {
      removeRealtimeChannel(channel);
    };
  }, [activeDelivery?.order.id, userId, realtimeEpoch]);

  useEffect(() => {
    const channel = supabase
      .channel(`walker-order-matches-${realtimeEpoch}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'orders',
        },
        handleIncomingOrderUpdate
      )
      .subscribe();

    return () => {
      removeRealtimeChannel(channel);
    };
  }, [realtimeEpoch, handleIncomingOrderUpdate]);

  useEffect(() => {
    const hasDestination =
      liveWalk?.destinationLat != null ||
      liveWalk?.destinationLng != null ||
      Boolean(liveWalk?.destinationNodeId);
    if (!liveWalk || !hasDestination || activeDelivery) {
      setEligibleOrders([]);
      return;
    }

    // Walker discovery polls the matching RPC instead of subscribing to
    // Realtime INSERT/UPDATE events on orders. Realtime only delivers rows
    // the walker can SELECT, and pending orders are no longer visible to
    // strangers (the orders SELECT policy is party-only) — the RPC is
    // SECURITY DEFINER and returns only orders within the walker's detour,
    // without exposing pickup codes. Updates to the walker's own active
    // delivery still arrive over the walker-order-matches channel above,
    // because the walker is a party to those rows.
    void loadEligibleOrders();

    const timer = setInterval(() => {
      void loadEligibleOrders();
    }, 15000);

    return () => {
      clearInterval(timer);
    };
  }, [
    liveWalk?.destinationNodeId,
    liveWalk?.destinationPlaceId,
    liveWalk?.destinationLat,
    liveWalk?.destinationLng,
    liveWalk?.id,
    activeDelivery,
    loadEligibleOrders,
  ]);

  async function bootstrap() {
    try {
      await Promise.all([
        fetchProfile(),
        fetchNodes(),
        fetchActiveDelivery(),
        fetchLiveWalk(),
      ]);
    } finally {
      setLoading(false);
    }
  }

  async function fetchProfile() {
    const { data: userData } = await supabase.auth.getUser();
    if (!userData?.user) {
      setProfile(null);
      return;
    }

    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', userData.user.id)
      .maybeSingle();

    if (error) {
      Alert.alert('Error', 'Failed to load your campus profile: ' + error.message);
      setProfile(null);
      return;
    }

    setProfile((data as Profile | null) ?? null);
  }

  async function fetchNodes() {
    try {
      const { data, error } = await supabase
        .from('campus_nodes')
        .select('id, name, location');

      if (error) throw error;
      setNodes(data ?? []);
    } catch (err: any) {
      Alert.alert('Error', 'Failed to fetch campus locations: ' + err.message);
    }
  }

  async function fetchActiveDelivery(options?: { silent?: boolean }) {
    const { data: userData } = await supabase.auth.getUser();
    if (!userData?.user) return;

    const { data, error } = await supabase
      .from('orders')
      .select('*')
      .eq('walker_id', userData.user.id)
      .in('status', ACTIVE_ORDER_STATUSES)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      if (!options?.silent) {
        Alert.alert('Error', 'Failed to load active delivery: ' + error.message);
      }
      return;
    }

    if (data) {
      setActiveDelivery(await hydrateDelivery(data as Order));
      return;
    }

    const previousId = activeDeliveryIdRef.current;
    if (!previousId) return;

    const { data: previousOrder } = await supabase
      .from('orders')
      .select('status')
      .eq('id', previousId)
      .maybeSingle();

    if (previousOrder?.status === 'cancelled') {
      await releaseCancelledDelivery();
      return;
    }

    clearActiveDeliveryLocal();
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      if (activeDeliveryIdRef.current) {
        await fetchActiveDelivery({ silent: true });
      } else {
        await Promise.all([
          fetchProfile(),
          fetchNodes(),
          fetchActiveDelivery({ silent: true }),
          fetchLiveWalk(),
        ]);
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } finally {
      setRefreshing(false);
    }
  }

  async function fetchLiveWalk() {
    const { data: userData } = await supabase.auth.getUser();
    if (!userData?.user) {
      setLiveWalk(null);
      return;
    }

    const { data, error } = await supabase
      .from('active_walks')
      .select(
        'id, expires_at, destination_node_id, destination_name, destination_place_id, destination_lat, destination_lng, detour_tolerance_meters, is_matched, travel_mode'
      )
      .eq('walker_id', userData.user.id)
      .eq('is_matched', false)
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      Alert.alert('Error', 'Failed to load your walk session: ' + error.message);
      return;
    }

    if (!data) {
      setLiveWalk(null);
      return;
    }

    const walk = data as Pick<
      ActiveWalk,
      | 'id'
      | 'expires_at'
      | 'destination_node_id'
      | 'destination_name'
      | 'destination_place_id'
      | 'destination_lat'
      | 'destination_lng'
      | 'detour_tolerance_meters'
      | 'travel_mode'
    >;
    setLiveWalk({
      id: walk.id,
      expiresAt: walk.expires_at,
      destinationNodeId: walk.destination_node_id ?? null,
      destinationName: walk.destination_name?.trim() || '',
      destinationPlaceId: walk.destination_place_id ?? null,
      destinationLat: walk.destination_lat ?? null,
      destinationLng: walk.destination_lng ?? null,
      detourToleranceMeters: Math.round(walk.detour_tolerance_meters),
      travelMode: normalizeTravelMode(walk.travel_mode),
    });
  }

  async function handleStartWalk() {
    if (alertIfOffline(isConnected)) return;
    if (!destination) {
      Alert.alert('Selection Required', 'Search for where you are heading.');
      return;
    }

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSubmitting(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert(
          'Permission Denied',
          'Location permission is required to match nearby routes.'
        );
        return;
      }

      const currentLocation = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });

      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError || !userData?.user) {
        Alert.alert('Authentication', 'Sign in is required before declaring a route.');
        return;
      }

      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      const originPoint = toEwktPoint(
        currentLocation.coords.longitude,
        currentLocation.coords.latitude
      );

      const { data: walk, error: insertError } = await supabase
        .from('active_walks')
        .insert({
          walker_id: userData.user.id,
          origin: originPoint,
          current_location: originPoint,
          destination_name: destination.name,
          destination_place_id: destination.placeId,
          destination_lat: destination.lat,
          destination_lng: destination.lng,
          detour_tolerance_meters: Math.round(detourMeters),
          travel_mode: travelMode,
          expires_at: expiresAt,
          is_matched: false,
        })
        .select('id, expires_at, travel_mode')
        .single();

      if (insertError) throw insertError;

      setLiveWalk({
        id: walk.id,
        expiresAt: walk.expires_at,
        destinationNodeId: null,
        destinationName: destination.name,
        destinationPlaceId: destination.placeId,
        destinationLat: destination.lat,
        destinationLng: destination.lng,
        detourToleranceMeters: Math.round(detourMeters),
        travelMode: normalizeTravelMode(walk.travel_mode),
      });
      setWalkRemainingMs(15 * 60 * 1000);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to register walk.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleClaimOrder(orderId: string) {
    if (alertIfOffline(isConnected)) return;
    if (claimingOrderId !== null) return;

    const { data: userData } = await supabase.auth.getUser();
    const walkerId = userData?.user?.id;
    if (!walkerId) {
      Alert.alert('Authentication', 'Sign in is required to accept an order.');
      return;
    }

    setClaimingOrderId(orderId);
    try {
      const accepted = await acceptPendingOrder(orderId, walkerId);
      if (!accepted) {
        Alert.alert(
          'Order taken',
          'This drop was already accepted or cancelled.'
        );
        setEligibleOrders((rows) => rows.filter((row) => row.order.id !== orderId));
        void loadEligibleOrders();
        return;
      }

      if (liveWalk) {
        await supabase
          .from('active_walks')
          .update({ is_matched: true })
          .eq('id', liveWalk.id);
      }

      setEligibleOrders([]);
      setPickupInput('');
      setCodeError(null);
      setPickupPhotoUri(null);
      setPhotoError(null);
      setActiveDelivery(await hydrateDelivery(accepted));
      // Remote push to the requester — the "Hopper matched" signal must
      // reach a closed app, not just the requester's own poll.
      void notifyRequesterOfStatus(accepted.id, 'matched', accepted.restaurant_name);
      playSuccessSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to accept this order.');
    } finally {
      setClaimingOrderId(null);
    }
  }

  function handleHideOrder(orderId: string) {
    declinedOrderIdsRef.current.add(orderId);
    setEligibleOrders((rows) => rows.filter((row) => row.order.id !== orderId));
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }

  async function expireLiveWalk(reason: 'timeout' | 'manual') {
    if (!liveWalk || expiringWalkRef.current) return;
    expiringWalkRef.current = true;

    try {
      const { error } = await supabase
        .from('active_walks')
        .update({
          is_matched: true,
          expires_at: new Date().toISOString(),
        })
        .eq('id', liveWalk.id);

      if (error) throw error;

      setLiveWalk(null);
      setWalkRemainingMs(0);
      setEligibleOrders([]);

      if (reason === 'timeout') {
        Alert.alert(
          'Walk expired',
          'Your walk session has expired. Check in again when ready.'
        );
      }
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to update your walk session.');
    } finally {
      expiringWalkRef.current = false;
    }
  }

  function handleLeaveRoute() {
    Alert.alert(
      'Go offline?',
      'You’ll stop receiving campus matches until you check in again.',
      [
        { text: 'Stay live', style: 'cancel' },
        {
          text: 'Leave route',
          style: 'destructive',
          onPress: () => expireLiveWalk('manual'),
        },
      ]
    );
  }

  function handleReleaseOrder() {
    if (!activeDelivery || activeDelivery.order.status !== 'matched') return;

    Alert.alert(
      'Release this order?',
      'The request will go back to the match pool for another walker.',
      [
        { text: 'Keep it', style: 'cancel' },
        {
          text: 'Release order',
          style: 'destructive',
          onPress: confirmReleaseOrder,
        },
      ]
    );
  }

  async function confirmReleaseOrder() {
    if (!activeDelivery) return;

    const orderId = activeDelivery.order.id;
    setUpdatingOrder(true);
    try {
      const { data: userData } = await supabase.auth.getUser();
      const currentUserId = userData?.user?.id;
      if (!currentUserId) {
        Alert.alert('Authentication', 'Sign in is required to release this order.');
        return;
      }

      declinedOrderIdsRef.current.add(orderId);

      // The release goes through the release-order Edge Function: a direct
      // client UPDATE cannot return an order to the pool, because the RLS
      // policy requires the new row to still satisfy the party check and a
      // released order has walker_id NULL and a requester who is not the
      // caller. The function verifies the caller is the matched walker and
      // performs the update with the service role.
      const { error: releaseError } = await supabase.functions.invoke(
        'release-order',
        { body: { order_id: orderId } }
      );
      if (releaseError) {
        const serverMessage = await edgeFunctionErrorMessage(releaseError);
        throw new Error(serverMessage ?? 'Failed to release this order.');
      }

      void notifyRequesterOfRelease(orderId);

      if (liveWalk) {
        await supabase.from('active_walks').update({ is_matched: false }).eq('id', liveWalk.id);
      }

      setChatVisible(false);
      setActiveDelivery(null);
      setPickupInput('');
      setPickupPhotoUri(null);
      setCodeError(null);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to release this order.');
    } finally {
      setUpdatingOrder(false);
    }
  }

  async function handleAnswerCheckin() {
    if (!activeDelivery || activeDelivery.order.status !== 'matched') return;
    if (!activeDelivery.order.matched_checkin_sent_at) return;

    const orderId = activeDelivery.order.id;
    setUpdatingOrder(true);
    try {
      const { error } = await supabase.functions.invoke('answer-matched-checkin', {
        body: { order_id: orderId },
      });
      if (error) {
        const serverMessage = await edgeFunctionErrorMessage(error);
        throw new Error(serverMessage ?? 'Failed to answer the check-in.');
      }
    } catch (err: any) {
      Alert.alert('Error', err?.message ?? 'Failed to answer the check-in.');
    } finally {
      setUpdatingOrder(false);
      await fetchActiveDelivery({ silent: true });
    }
  }

  async function handleFailDelivery(kind: 'cant_complete' | 'restaurant_problem') {
    if (!activeDelivery || updatingOrder) return;
    const orderId = activeDelivery.order.id;
    const status = activeDelivery.order.status;
    const isRestaurantProblem = kind === 'restaurant_problem';

    const copy = isRestaurantProblem
      ? 'The restaurant can’t fulfil this order. It will be cancelled and the requester refunded in full.'
      : status === 'matched'
        ? 'The order will go back to the match pool for another walker.'
        : 'You’ll be unassigned and the order flagged for support review. No refund is issued automatically.';
    Alert.alert(isRestaurantProblem ? 'Problem at the restaurant?' : 'Can’t complete this delivery?', copy, [
      { text: 'Keep it', style: 'cancel' },
      {
        text: isRestaurantProblem ? 'Cancel & refund' : 'Report problem',
        style: 'destructive',
        onPress: () => void confirmFailDelivery(orderId, kind),
      },
    ]);
  }

  async function confirmFailDelivery(orderId: string, kind: 'cant_complete' | 'restaurant_problem') {
    setUpdatingOrder(true);
    try {
      const { data, error } = await supabase.functions.invoke('fail-delivery', {
        body: { order_id: orderId, kind },
      });
      if (error) {
        const serverMessage = await edgeFunctionErrorMessage(error);
        throw new Error(serverMessage ?? 'Failed to report the problem.');
      }
      const outcome = (data as { outcome?: string }).outcome ?? '';
      if (liveWalk) {
        await supabase.from('active_walks').update({ is_matched: false }).eq('id', liveWalk.id);
      }
      setChatVisible(false);
      setSafetyVisible(false);
      setActiveDelivery(null);
      setPickupInput('');
      setPickupPhotoUri(null);
      setCodeError(null);
      Alert.alert(
        'Reported',
        outcome === 'cancelled_and_refunded'
          ? 'The order was cancelled and the requester refunded.'
          : outcome === 'released_to_pool'
            ? 'The order is back in the match pool for another walker.'
            : 'The order is flagged for support review.'
      );
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to report the problem.');
    } finally {
      setUpdatingOrder(false);
    }
  }

  async function handleConfirmPickup() {
    if (alertIfOffline(isConnected)) return;
    if (!activeDelivery || activeDelivery.order.status !== 'matched') return;

    if (!pickupPhotoUri) {
      setPhotoError('Capture a photo of the order and receipt before confirming pickup.');
      return;
    }

    setCodeError(null);
    setPhotoError(null);
    setUpdatingOrder(true);
    try {
      const pickupPhotoUrl = await uploadPickupPhoto(activeDelivery.order.id, pickupPhotoUri);
      await persistPickupPhotoUrl(activeDelivery.order.id, pickupPhotoUrl);

      const { data, error } = await supabase
        .from('orders')
        .update({ status: 'picked_up' })
        .eq('id', activeDelivery.order.id)
        .eq('status', 'matched')
        .select()
        .single();

      if (error) throw error;

      setActiveDelivery({
        ...activeDelivery,
        order: { ...(data as Order), pickup_photo_url: pickupPhotoUrl },
      });
      setPickupPhotoUri(null);
      void notifyRequesterOfStatus(activeDelivery.order.id, 'picked_up', activeDelivery.order.restaurant_name);
      playSuccessSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to confirm pickup.');
    } finally {
      setUpdatingOrder(false);
    }
  }

  async function captureOrderPhoto() {
    try {
      setPhotoError(null);
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        setPhotoError('Camera permission is required to photograph the order and receipt.');
        return;
      }

      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [4, 3],
        quality: 0.8,
      });

      if (result.canceled || !result.assets[0]?.uri) return;
      setPickupPhotoUri(result.assets[0].uri);
    } catch (err: any) {
      setPhotoError(err.message || 'Failed to capture the order photo.');
    }
  }

  async function uploadPickupPhoto(orderId: string, uri: string) {
    const response = await fetch(uri);
    if (!response.ok) {
      throw new Error('Could not read the captured order photo.');
    }

    const arrayBuffer = await response.arrayBuffer();
    const fileBody = new Uint8Array(arrayBuffer);
    const path = `${orderId}/pickup_${Date.now()}.jpg`;
    let lastError: { message?: string } | null = null;

    for (const bucket of PICKUP_PHOTO_BUCKETS) {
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
            throw new Error('Could not retrieve the pickup photo URL.');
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

    throw lastError ?? new Error('Could not upload the pickup photo.');
  }

  async function persistPickupPhotoUrl(orderId: string, pickupPhotoUrl: string) {
    const { error } = await supabase
      .from('orders')
      .update({ pickup_photo_url: pickupPhotoUrl })
      .eq('id', orderId);

    if (!error) return;
    if (!isMissingColumnError(error)) throw error;

    const { data: userData } = await supabase.auth.getUser();
    const { error: deliveryError } = await supabase.from('deliveries').insert({
      order_id: orderId,
      walker_id: userData?.user?.id ?? null,
      pickup_photo_url: pickupPhotoUrl,
    });

    if (deliveryError) {
      throw new Error(
        'Saved the photo, but could not store its URL. Add pickup_photo_url on orders or a deliveries table.'
      );
    }
  }

  /**
   * Marks the active order arrived (picked_up -> arrived) and posts the
   * dorm-arrival chat message. Returns the refreshed delivery, or null
   * when the move could not be made. complete-delivery only completes
   * from 'arrived', so both the "I've arrived" button and the PIN
   * handoff use this: the handoff marks arrival first when the order is
   * still 'picked_up' instead of failing with a 409.
   */
  async function markArrivedAtDorm(): Promise<ActiveDelivery | null> {
    if (!activeDelivery || activeDelivery.order.status !== 'picked_up') return null;

    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData?.user) {
      Alert.alert('Authentication', 'Sign in is required to mark arrival.');
      return null;
    }

    const { data: arrivedOrder, error: statusError } = await supabase
      .from('orders')
      .update({ status: 'arrived' })
      .eq('id', activeDelivery.order.id)
      .eq('status', 'picked_up')
      .select('*')
      .maybeSingle();

    if (statusError) throw statusError;
    const transitioned = Boolean(arrivedOrder);
    let orderRow = arrivedOrder as Order | null;
    if (!orderRow) {
      // No row matched: the order is already 'arrived' in the database
      // (stale local state) or it moved elsewhere. Re-read it to find out.
      const { data: fresh, error: freshError } = await supabase
        .from('orders')
        .select('*')
        .eq('id', activeDelivery.order.id)
        .maybeSingle();
      if (freshError) throw freshError;
      if (!fresh || (fresh as Order).status !== 'arrived') {
        throw new Error('Could not mark arrival. Refresh and try again.');
      }
      orderRow = fresh as Order;
    }

    if (transitioned) {
      const { error: messageError } = await supabase.from('order_messages').insert({
        order_id: activeDelivery.order.id,
        sender_id: userData.user.id,
        body: DORM_ARRIVAL_MESSAGE,
        content: DORM_ARRIVAL_MESSAGE,
      });

      if (messageError) {
        Alert.alert(
          'You’re marked as arrived',
          'The requester may not have gotten a chat ping. Ask them for the 4-digit PIN at the door.'
        );
      }
    }

    const hydrated = await hydrateDelivery(orderRow);
    setActiveDelivery(hydrated);
    setArrivedAtDorm(true);
    void notifyRequesterOfStatus(orderRow.id, 'arrived', orderRow.restaurant_name);
    return hydrated;
  }

  async function handleArriveAtDorm() {
    if (alertIfOffline(isConnected)) return;
    if (!activeDelivery || activeDelivery.order.status !== 'picked_up') return;

    setUpdatingOrder(true);
    try {
      const arrived = await markArrivedAtDorm();
      if (!arrived) return;
      playAlertSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to notify the requester that you’ve arrived.');
    } finally {
      setUpdatingOrder(false);
    }
  }

  async function handleCompleteDelivery() {
    if (alertIfOffline(isConnected)) return;
    if (!activeDelivery) return;
    if (activeDelivery.order.status !== 'arrived' && activeDelivery.order.status !== 'picked_up') {
      Alert.alert('Arrive first', 'Mark that you’ve arrived at the dorm before completing the handoff.');
      return;
    }
    if (activeDelivery.order.status === 'picked_up') {
      // complete-delivery only completes from 'arrived': mark arrival
      // first (same move as the "I've arrived" button) instead of
      // failing the handoff with a 409.
      try {
        const arrived = await markArrivedAtDorm();
        if (!arrived) {
          Alert.alert('Arrive first', 'Mark that you’ve arrived at the dorm before completing the handoff.');
          return;
        }
      } catch (err: any) {
        Alert.alert('Error', err.message || 'Could not mark arrival. Try again.');
        return;
      }
    }

    const entered = pickupInput.trim();
    if (entered.length !== 4) {
      setCodeError('Enter the 4-digit handoff PIN from the requester.');
      return;
    }

    setCodeError(null);
    setUpdatingOrder(true);
    try {
      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError || !userData?.user) {
        Alert.alert('Authentication', 'Sign in is required to complete a delivery.');
        return;
      }

      // The PIN is verified server-side by the complete-delivery Edge
      // Function, which is the only path to `delivered`: a direct client
      // UPDATE to delivered is rejected by the status trigger, so the PIN
      // cannot be skipped. No client-side comparison happens here.
      const { error: completeError } = await supabase.functions.invoke(
        'complete-delivery',
        { body: { order_id: activeDelivery.order.id, pickup_code: entered } }
      );
      if (completeError) {
        const serverMessage = await edgeFunctionErrorMessage(completeError);
        if (serverMessage && /PIN|code/i.test(serverMessage)) {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
          setCodeError(serverMessage);
          return;
        }
        throw new Error(serverMessage ?? 'Could not complete delivery. Refresh and try again.');
      }

      const { error: walkError } = await supabase
        .from('active_walks')
        .update({ is_matched: false })
        .eq('walker_id', userData.user.id);

      if (walkError) throw walkError;

      setActiveDelivery(null);
      setPickupInput('');
      setCodeError(null);
      setPickupPhotoUri(null);
      setPhotoError(null);
      setArrivedAtDorm(false);
      playCompleteSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      // Full-screen celebration with the payout the walker just earned:
      // base + detour + tip, the same formula payout-walker uses
      // server-side. The amount is corrected below if the server returns
      // a different one.
      const earnedCents =
        (activeDelivery.order.base_delivery_fee ?? 0) +
        (activeDelivery.order.detour_fee ?? 0) +
        (activeDelivery.order.tip_amount ?? 0);
      setCelebration({
        amountCents: Number.isInteger(earnedCents) && earnedCents > 0 ? earnedCents : null,
      });

      // Pay the walker their share (delivery + detour fees, plus tip if set)
      // via a Stripe transfer to their Connect account. The Edge Function
      // verifies delivery, payment, and onboarding server-side, so a failed
      // payout here never blocks the delivery itself.
      void (async () => {
        const { data, error } = await supabase.functions.invoke('payout-walker', {
          body: { order_id: activeDelivery.order.id },
        });
        if (error) {
          // Read the server's actual reason from the response body: a
          // FunctionsHttpError's own message is just the generic
          // "Edge Function returned a non-2xx status code", which never
          // matches the setup check below — so a 409 from an incomplete
          // payout setup used to go silently to Sentry (HOPPR-3) instead
          // of telling the walker to finish setup.
          const serverMessage = await edgeFunctionErrorMessage(error);
          const message = serverMessage ?? String(error.message ?? '');
          if (/payout setup|set up payouts|payout account|onboarding/i.test(message)) {
            Alert.alert(
              'Payout setup needed',
              'Your delivery is complete, but your payout could not be sent. Finish payout setup in your Profile to receive your earnings.'
            );
          } else {
            reportError(error, { message: 'payout-walker failed' });
          }
          return;
        }
        const amountCents = Number((data as { amount_cents?: number })?.amount_cents ?? NaN);
        if (Number.isFinite(amountCents) && amountCents > 0) {
          // Correct the celebration amount with the server's exact figure
          // (only while it is still showing — a no-op if already dismissed).
          setCelebration((current) =>
            current ? { amountCents } : current,
          );
        }
      })();
    } catch (err: any) {
      const message = err.message || 'Failed to complete delivery.';
      setCodeError(message);
      Alert.alert('Error', message);
    } finally {
      setUpdatingOrder(false);
    }
  }

  const canSubmit = Boolean(destination) && !submitting && !loading && isConnected;
  const canConfirmPickup = Boolean(pickupPhotoUri) && !updatingOrder && isConnected;
  const canCompleteDelivery = pickupInput.length === 4 && !updatingOrder && isConnected;
  const isMatched = activeDelivery?.order.status === 'matched';
  const isOnTheWay = activeDelivery?.order.status === 'picked_up';
  const isArrived =
    activeDelivery?.order.status === 'arrived' ||
    (activeDelivery?.order.status === 'picked_up' && arrivedAtDorm);
  const isOnline = Boolean(liveWalk && !activeDelivery);
  const destinationNode = nodes.find((node) => node.id === liveWalk?.destinationNodeId);
  const onlineDestinationName = liveWalk?.destinationName?.trim() || destinationNode?.name || 'campus';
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
          <Text style={[styles.loadingLabel, { color: colors.muted }]}>Finding campus routes…</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (activeDelivery || (isOnline && liveWalk)) {
    const phase = isMatched ? 'matched' : isArrived ? 'arrived' : isOnTheWay ? 'on_the_way' : 'arrived';
    return (
      <View style={[styles.onlineMapShell, { backgroundColor: colors.track }]}>
        <StatusBar style="dark" />
        <MapViewContainer
          pickup={activeDelivery?.pickupPoint ?? null}
          dropoff={activeDelivery?.dropoffPoint ?? null}
          walker={courierPoint}
          pickupTitle="Restaurant"
          dropoffTitle="Dropoff destination"
          colors={colors}
          variant="fullscreen"
          bottomPadding={activeDelivery ? 420 : 360}
          courierPins
          courierOrderStatus={activeDelivery?.order.status ?? null}
          travelMode={liveWalk?.travelMode ?? 'walking'}
        />
        <View pointerEvents="box-none" style={[styles.floatingHeader, { top: insets.top + 8 }]}>
          <View style={styles.headerSide}>
            <SafetyHeaderButton onPress={openSafety} size={40} />
          </View>
          <View
            style={[styles.onlinePill, { shadowColor: colors.shadow }]}
            pointerEvents="none"
          >
            <Animated.View style={[styles.onlineDot, { opacity: onlinePulse }]} />
            <Text style={[styles.onlinePillText, { color: colors.text }]}>Online</Text>
          </View>
          <View style={styles.headerSide}>
            <ProfileHeaderButton floating />
          </View>
        </View>
        {activeDelivery ? (
          <CourierDeliveryPanel
            presentation="sheet"
            colors={colors}
            phase={phase}
            orderStatus={activeDelivery.order.status}
            pickupLocation={activeDelivery.pickupLocation}
            dropoffDestination={activeDelivery.dropoffDestination}
            dropoffInstructions={activeDelivery.order.dropoff_instructions}
            pickupName={orderPickupName(activeDelivery.order)}
            receiptPhotoUrl={
              activeDelivery.order.receipt_photo_url ||
              (activeDelivery.order as { screenshot_url?: string | null }).screenshot_url ||
              null
            }
            pickupPhotoUri={pickupPhotoUri}
            photoError={photoError}
            pickupInput={pickupInput}
            codeError={codeError}
            pinLockoutMessage={pinLockoutMessage}
            updatingOrder={updatingOrder}
            canConfirmPickup={canConfirmPickup}
            canCompleteDelivery={canCompleteDelivery}
            isConnected={isConnected}
            chatUnread={chatUnread}
            onOpenChat={openChat}
            onReleaseOrder={handleReleaseOrder}
            onFailDelivery={handleFailDelivery}
            checkinPending={
              activeDelivery.order.status === 'matched' &&
              Boolean(activeDelivery.order.matched_checkin_sent_at)
            }
            onAnswerCheckin={handleAnswerCheckin}
            onCapturePhoto={captureOrderPhoto}
            onConfirmPickup={handleConfirmPickup}
            onArriveAtDorm={handleArriveAtDorm}
            onCompleteDelivery={handleCompleteDelivery}
            onChangePickupInput={(value) => {
              setPickupInput(value.replace(/[^0-9]/g, '').slice(0, 4));
              if (codeError) setCodeError(null);
            }}
          />
        ) : (
          <ActiveRouteSheet
            colors={colors}
            destinationName={onlineDestinationName}
            remainingLabel={formatCountdown(walkRemainingMs)}
            orders={eligibleOrders}
            ordersLoading={eligibleOrdersLoading}
            claimingOrderId={claimingOrderId}
            onClaimOrder={handleClaimOrder}
            onHideOrder={handleHideOrder}
            onLeaveRoute={handleLeaveRoute}
          />
        )}
        <SafetySheetModal
          visible={safetyVisible}
          role="courier"
          orderId={activeDelivery?.order.id ?? null}
          onClose={() => setSafetyVisible(false)}
          onDeliveryCompleted={() => {
            clearActiveDeliveryLocal();
            setLiveWalk(null);
            setWalkRemainingMs(0);
          }}
        />
        {activeDelivery ? (
          <OrderChatModal
            orderId={activeDelivery.order.id}
            visible={chatVisible}
            onClose={() => setChatVisible(false)}
          />
        ) : null}
        {celebration ? (
          <DeliveryCompleteCelebration
            colors={colors}
            amountCents={celebration.amountCents}
            onDone={() => setCelebration(null)}
          />
        ) : null}
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.safeScreen} edges={['top']}>
      <StatusBar style="dark" />
      {/* Fixed white header: the title row stays pinned below the status
          bar, and the form scrolls behind it — scrolled content disappears
          under this opaque header instead of sliding over the title. */}
      <View
        style={[
          styles.pageHeader,
          { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
        ]}
      >
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={2}>
          {isOnline ? 'Route Active' : 'Start delivering'}
        </Text>
        <View style={styles.headerActions}>
          <SafetyHeaderButton onPress={openSafety} size={36} />
          <ProfileHeaderButton />
        </View>
      </View>

      <ScrollView
          style={[styles.screen, styles.orderScroll, { backgroundColor: colors.background }]}
          contentContainerStyle={[contentStyle, styles.orderFormContent]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          alwaysBounceVertical
          refreshControl={refreshControl}
        >
          <Text style={[styles.sectionLabel, { color: colors.text }]}>Destination</Text>
          <View style={styles.placeSearch}>
            <LocationSearchBar
              placeholder="Where are you heading?"
              onLocationSelect={setDestination}
              biasCenter={walkerBiasCenter}
            />
          </View>

          <Text style={[styles.sectionLabel, { color: colors.text }]}>Travel mode</Text>
          <View style={styles.modeRow}>
            <TouchableOpacity
              onPress={() => {
                if (travelMode === 'walking') return;
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                setTravelMode('walking');
              }}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityState={{ selected: travelMode === 'walking' }}
              style={[
                styles.modeOption,
                { borderColor: colors.border },
                travelMode === 'walking' && {
                  backgroundColor: colors.selectedBg,
                  borderColor: colors.selectedBg,
                  shadowColor: colors.shadowAccent,
                  shadowOpacity: 0.35,
                  shadowRadius: 8,
                  shadowOffset: { width: 0, height: 3 },
                  elevation: 3,
                },
              ]}
            >
              <Ionicons
                name="walk-outline"
                size={20}
                color={travelMode === 'walking' ? colors.selectedText : colors.text}
              />
              <Text
                style={[
                  styles.modeOptionText,
                  { color: travelMode === 'walking' ? colors.selectedText : colors.text },
                ]}
              >
                Walk
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => {
                if (travelMode === 'bicycling') return;
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                setTravelMode('bicycling');
              }}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityState={{ selected: travelMode === 'bicycling' }}
              style={[
                styles.modeOption,
                { borderColor: colors.border },
                travelMode === 'bicycling' && {
                  backgroundColor: colors.selectedBg,
                  borderColor: colors.selectedBg,
                  shadowColor: colors.shadowAccent,
                  shadowOpacity: 0.35,
                  shadowRadius: 8,
                  shadowOffset: { width: 0, height: 3 },
                  elevation: 3,
                },
              ]}
            >
              <Ionicons
                name="bicycle-outline"
                size={20}
                color={travelMode === 'bicycling' ? colors.selectedText : colors.text}
              />
              <Text
                style={[
                  styles.modeOptionText,
                  { color: travelMode === 'bicycling' ? colors.selectedText : colors.text },
                ]}
              >
                Bike / scooter
              </Text>
            </TouchableOpacity>
          </View>

          <View
            style={[
              styles.card,
              {
                backgroundColor: '#FFFFFF',
                borderColor: colors.border,
                borderRadius: colors.cardRadius,
                shadowColor: colors.shadow,
                shadowOpacity: 0.06,
                shadowRadius: 8,
                shadowOffset: { width: 0, height: 2 },
                elevation: 1,
              },
            ]}
          >
            <View style={styles.sliderHeader}>
              <View style={styles.sliderHeaderText}>
                <Text style={[styles.sectionLabel, { color: colors.text }]}>Detour limit</Text>
              </View>
              <View style={[styles.metricPill, { backgroundColor: colors.selectedBg }]}>
                <Text style={[styles.metricPillText, { color: colors.selectedText }]}>
                  ~{Math.round(detourMeters / 80)} min extra{' '}
                  {travelMode === 'bicycling' ? 'ride' : 'walk'}
                </Text>
              </View>
            </View>
            <Slider
              minimumValue={100}
              maximumValue={800}
              step={50}
              value={detourMeters}
              onValueChange={(value) => {
                const stepped = Math.round(value);
                if (stepped !== lastSliderHaptic.current) {
                  lastSliderHaptic.current = stepped;
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                }
                setDetourMeters(value);
              }}
              minimumTrackTintColor={colors.accent}
              maximumTrackTintColor={colors.track}
              thumbTintColor={colors.accent}
            />
          </View>

          <TouchableOpacity
            onPress={handleStartWalk}
            // No destination means a dead button, whatever the connection.
            // The old condition (`!canSubmit && isConnected`) left it
            // tappable whenever the phone was offline, so it answered with
            // an alert instead of staying greyed out. With a destination
            // entered but offline it stays tappable so the offline alert
            // can still explain why.
            disabled={!destination || submitting || loading}
            activeOpacity={0.85}
            style={[
              styles.button,
              {
                backgroundColor: colors.buttonBg,
                shadowColor: colors.shadowAccent,
                shadowOpacity: 0.35,
                shadowRadius: 10,
                shadowOffset: { width: 0, height: 4 },
                elevation: 4,
              },
              !canSubmit && styles.buttonDisabled,
            ]}
          >
            {submitting ? (
              <ActivityIndicator color={colors.buttonText} />
            ) : (
              <Text style={[styles.buttonText, { color: colors.buttonText }]}>
                Go online & find orders
              </Text>
            )}
          </TouchableOpacity>
        </ScrollView>

      <SafetySheetModal
        visible={safetyVisible}
        role="courier"
        orderId={null}
        onClose={() => setSafetyVisible(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeScreen: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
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
  verifyBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: 1,
  },
  verifyBannerText: {
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  sectionLabel: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3,
    marginBottom: 12,
  },
  modeRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 20,
  },
  modeOption: {
    flex: 1,
    minHeight: 76,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 12,
  },
  modeOptionText: {
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
    letterSpacing: -0.2,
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
  sliderHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 12,
  },
  sliderHeaderText: {
    flex: 1,
    marginRight: 12,
  },
  metricPill: {
    flexShrink: 0,
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  metricPillText: {
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.2,
    fontVariant: ['tabular-nums'],
  },
  button: {
    width: '100%',
    paddingVertical: 16,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    height: 56,
  },
  cardButton: {
    marginTop: 16,
  },
  fullWidthButton: {
    flex: 0,
    width: '100%',
  },
  declineButton: {
    marginTop: 10,
  },
  buttonDisabled: {
    opacity: 0.42,
  },
  buttonText: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  modalOverlay: {
    flex: 1,
    zIndex: 50,
    elevation: 50,
    justifyContent: 'center',
    paddingHorizontal: 24,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  modalCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 24,
  },
  modalTitle: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.5,
    lineHeight: 30,
    marginTop: 0,
    marginBottom: 16,
  },
  matchDetails: {
    marginBottom: 20,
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
    fontSize: 36,
    fontWeight: '700',
    letterSpacing: 8,
    marginTop: 6,
  },
  pickupNameHero: {
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.4,
    lineHeight: 32,
    marginTop: 8,
    marginBottom: 8,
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
  routeLine: {
    width: 2,
    height: 16,
    marginLeft: 19,
    marginTop: 8,
    borderRadius: 999,
  },
  iconChip: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  codeInput: {
    marginTop: 4,
    borderWidth: 1,
    borderRadius: 16,
    paddingVertical: 16,
    paddingHorizontal: 16,
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: 10,
    textAlign: 'center',
  },
  errorText: {
    fontSize: 13,
    marginTop: 8,
    lineHeight: 18,
  },
  photoPreview: {
    width: '100%',
    height: 188,
    borderRadius: 16,
    marginTop: 12,
  },
  photoPlaceholder: {
    height: 164,
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 12,
  },
  photoActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
  },
  secondaryButton: {
    flex: 1,
    flexDirection: 'row',
    gap: 6,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 46,
  },
  secondaryButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  buttonLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  earningsBlock: {
    marginTop: 28,
  },
  earningsMetrics: {
    flexDirection: 'row',
    gap: 10,
  },
  earningsMetric: {
    flex: 1,
    borderRadius: 16,
    paddingVertical: 16,
    paddingHorizontal: 14,
  },
  earningsAmount: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.5,
  },
  earningsCaption: {
    fontSize: 13,
    fontWeight: '600',
    marginTop: 4,
  },
  earningsBreakdown: {
    marginTop: 16,
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  earningsBreakdownRow: {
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
  historyList: {
    gap: 10,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1,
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
  onlineMapShell: {
    flex: 1,
    overflow: 'visible',
  },
  floatingHeader: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  headerSide: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  onlinePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
    shadowOpacity: 0.12,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  onlinePillText: {
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  onlineDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#FF5A1F',
  },
  cancelTextButton: {
    alignSelf: 'center',
    paddingVertical: 12,
    paddingHorizontal: 8,
  },
  cancelText: {
    fontSize: 13,
    fontWeight: '600',
    textDecorationLine: 'underline',
  },
});
