import { WalkerActiveOrderCard } from '@/components/ActiveOrderCard';
import CachedImage from '@/components/CachedImage';
import { BASE_EARNING_CENTS } from '@/components/EarningsSummary';
import { useRealtimeReconnect } from '@/hooks/useRealtimeReconnect';
import { useWalkerLocationWatch } from '@/hooks/useWalkerLocationWatch';
import { playAlertSound, playCompleteSound, playSuccessSound } from '@/lib/audio';
import { LatLngPoint, parseGeoPoint, toEwktPoint } from '@/lib/geo';
import { acceptPendingOrder, findPendingOrderForDropoff } from '@/lib/matching';
import { alertIfOffline } from '@/lib/network';
import { removeRealtimeChannel } from '@/lib/realtime';
import { supabase } from '@/lib/supabase';
import { useAppStore } from '@/stores/app';
import { ActiveWalk, CampusNode, Order, OrderStatus, Profile } from '@/types/database';
import type { RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import { useColorScheme } from '@/components/useColorScheme';
import OrderChatModal from '@/components/OrderChatModal';
import SafetySheetModal, { SafetyHeaderButton } from '@/components/SafetySheetModal';
import VerificationModal from '@/components/VerificationModal';
import { theme, ThemeColors } from '@/constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import Slider from '@react-native-community/slider';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type ActiveDelivery = {
  order: Order;
  pickupLocation: string;
  dropoffDestination: string;
  pickupPoint: LatLngPoint | null;
  dropoffPoint: LatLngPoint | null;
};

type LiveWalk = {
  id: string;
  expiresAt: string;
  destinationNodeId: string;
};

type IncomingOffer = {
  order: Order;
  restaurantName: string;
  dropoffName: string;
  payoutCents: number;
};

function formatCents(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function offerPayoutCents(order: Order) {
  return BASE_EARNING_CENTS + (order.detour_fee ?? 0) + (order.tip_amount ?? 0);
}

function formatCountdown(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

const ACTIVE_ORDER_STATUSES: OrderStatus[] = ['matched', 'picked_up'];

const DORM_ARRIVAL_MESSAGE = "I've arrived at the dorm. Please share your 4-digit PIN.";

function orderPickupName(order: Order) {
  const name = order.pickup_name?.trim();
  return name && name.length > 0 ? name : 'the requester';
}

function deliverySubtitle(status: OrderStatus, atDorm: boolean) {
  if (status === 'matched') {
    return 'Find the bag labeled with this pickup name, then confirm you have the food.';
  }
  if (status === 'picked_up' && atDorm) {
    return 'Enter the requester’s 4-digit PIN to complete the handoff.';
  }
  if (status === 'picked_up') {
    return 'Head to the dropoff dorm. Tap when you’ve arrived.';
  }
  return 'Complete this delivery.';
}

async function hydrateDelivery(order: Order): Promise<ActiveDelivery> {
  const [restaurantResult, dropoffResult] = await Promise.all([
    supabase.from('restaurants').select('name, location').eq('id', order.restaurant_id).single(),
    supabase.from('campus_nodes').select('name, location').eq('id', order.dropoff_node_id).single(),
  ]);

  return {
    order,
    pickupLocation: restaurantResult.data?.name ?? 'Restaurant',
    dropoffDestination: dropoffResult.data?.name ?? 'Campus dropoff',
    pickupPoint: parseGeoPoint(restaurantResult.data?.location),
    dropoffPoint: parseGeoPoint(dropoffResult.data?.location),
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

export default function WalkerScreen() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const isDark = colorScheme === 'dark';
  const insets = useSafeAreaInsets();
  const elevation = cardElevation(colors, isDark);

  const [nodes, setNodes] = useState<CampusNode[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [detourMeters, setDetourMeters] = useState(300);
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [verificationVisible, setVerificationVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [activeDelivery, setActiveDelivery] = useState<ActiveDelivery | null>(null);
  const [pickupInput, setPickupInput] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [pickupPhotoUri, setPickupPhotoUri] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [updatingOrder, setUpdatingOrder] = useState(false);
  const [chatVisible, setChatVisible] = useState(false);
  const [safetyVisible, setSafetyVisible] = useState(false);
  const [liveWalk, setLiveWalk] = useState<LiveWalk | null>(null);
  const [walkRemainingMs, setWalkRemainingMs] = useState(0);
  const lastSliderHaptic = useRef(300);
  const expiringWalkRef = useRef(false);
  const activeDeliveryIdRef = useRef<string | null>(null);
  const declinedOrderIdsRef = useRef<Set<string>>(new Set());
  const destinationNodeIdRef = useRef<string | null>(null);
  const incomingOfferIdRef = useRef<string | null>(null);
  const trackingWalkIdRef = useRef<string | null>(null);
  const [incomingOffer, setIncomingOffer] = useState<IncomingOffer | null>(null);
  const [respondingOffer, setRespondingOffer] = useState(false);
  const [arrivedAtDorm, setArrivedAtDorm] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const userId = useAppStore((state) => state.userId);
  const { isConnected, realtimeEpoch } = useRealtimeReconnect();

  const clearActiveDeliveryLocal = useCallback(() => {
    setActiveDelivery(null);
    setChatVisible(false);
    setSafetyVisible(false);
    setPickupInput('');
    setCodeError(null);
    setPickupPhotoUri(null);
    setPhotoError(null);
    setArrivedAtDorm(false);
  }, []);

  useEffect(() => {
    activeDeliveryIdRef.current = activeDelivery?.order.id ?? null;
  }, [activeDelivery?.order.id]);

  useEffect(() => {
    setArrivedAtDorm(false);
    setPickupPhotoUri(null);
    setPhotoError(null);
  }, [activeDelivery?.order.id]);

  useEffect(() => {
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
    incomingOfferIdRef.current = incomingOffer?.order.id ?? null;
  }, [incomingOffer?.order.id]);

  useEffect(() => {
    destinationNodeIdRef.current = liveWalk?.destinationNodeId ?? null;
  }, [liveWalk?.destinationNodeId]);

  useEffect(() => {
    if (userId) return;
    setActiveDelivery(null);
    setLiveWalk(null);
    setWalkRemainingMs(0);
    setIncomingOffer(null);
    declinedOrderIdsRef.current = new Set();
    setChatVisible(false);
    setProfile(null);
    setPickupInput('');
    setPickupPhotoUri(null);
    setArrivedAtDorm(false);
  }, [userId]);

  const isLiveDelivery =
    activeDelivery?.order.status === 'matched' ||
    activeDelivery?.order.status === 'picked_up';

  useEffect(() => {
    if (liveWalk?.id) trackingWalkIdRef.current = liveWalk.id;
  }, [liveWalk?.id]);

  const handleLocationError = useCallback((message: string) => {
    Alert.alert('Location', message);
  }, []);

  useWalkerLocationWatch({
    enabled: isLiveDelivery,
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

  const presentIncomingOffer = useCallback(async (order: Order, announce: boolean) => {
    if (declinedOrderIdsRef.current.has(order.id)) return;
    if (incomingOfferIdRef.current && incomingOfferIdRef.current !== order.id) return;
    if (order.status !== 'pending_match') return;
    if (destinationNodeIdRef.current && order.dropoff_node_id !== destinationNodeIdRef.current) {
      return;
    }

    const delivery = await hydrateDelivery(order);
    const offer: IncomingOffer = {
      order,
      restaurantName: delivery.pickupLocation,
      dropoffName: delivery.dropoffDestination,
      payoutCents: offerPayoutCents(order),
    };

    const isNew = incomingOfferIdRef.current !== order.id;
    setIncomingOffer(offer);
    if (announce && isNew) {
      playAlertSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
  }, []);

  const loadIncomingOffer = useCallback(async () => {
    const destinationId = destinationNodeIdRef.current;
    if (!destinationId || activeDeliveryIdRef.current) {
      setIncomingOffer(null);
      return;
    }

    try {
      const order = await findPendingOrderForDropoff(destinationId, [
        ...declinedOrderIdsRef.current,
      ]);
      if (!order) {
        setIncomingOffer(null);
        return;
      }
      await presentIncomingOffer(order, true);
    } catch (error: any) {
      console.warn('Failed to load pending dropoff orders:', error?.message);
    }
  }, [presentIncomingOffer]);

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
          clearActiveDeliveryLocal();
        }
        return;
      }

      if (!assignedToMe) {
        if (
          incomingOfferIdRef.current === next.id &&
          next.status !== 'pending_match'
        ) {
          setIncomingOffer(null);
          void loadIncomingOffer();
        }
        return;
      }

      if (next.status === 'delivered' || next.status === 'cancelled') {
        if (activeDeliveryIdRef.current === next.id) {
          clearActiveDeliveryLocal();
          if (next.status === 'cancelled') {
            Alert.alert('Order cancelled', 'The requester cancelled this delivery.');
          }
        }
        return;
      }

      if (!ACTIVE_ORDER_STATUSES.includes(next.status)) return;

      const delivery = await hydrateDelivery(next);
      setActiveDelivery(delivery);
      setIncomingOffer(null);
    },
    [clearActiveDeliveryLocal, loadIncomingOffer]
  );

  const handlePendingOrderInsert = useCallback(
    async (payload: RealtimePostgresChangesPayload<Order>) => {
      const next = payload.new as Order;
      if (next.status !== 'pending_match') return;
      if (activeDeliveryIdRef.current) return;
      await presentIncomingOffer(next, true);
    },
    [presentIncomingOffer]
  );

  const handlePendingOrderUpdate = useCallback(
    async (payload: RealtimePostgresChangesPayload<Order>) => {
      const next = payload.new as Order;
      if (activeDeliveryIdRef.current) return;

      if (next.status === 'pending_match') {
        await presentIncomingOffer(next, true);
        return;
      }

      if (incomingOfferIdRef.current === next.id) {
        setIncomingOffer(null);
        void loadIncomingOffer();
      }
    },
    [loadIncomingOffer, presentIncomingOffer]
  );

  const openChat = useCallback(() => setChatVisible(true), []);
  const openSafety = useCallback(() => setSafetyVisible(true), []);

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
    const destinationId = liveWalk?.destinationNodeId;
    if (!destinationId || activeDelivery) {
      setIncomingOffer(null);
      return;
    }

    void loadIncomingOffer();

    const channel = supabase
      .channel(`walker-pending-orders-${destinationId}-${realtimeEpoch}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'orders',
          filter: `dropoff_node_id=eq.${destinationId}`,
        },
        handlePendingOrderInsert
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'orders',
          filter: `dropoff_node_id=eq.${destinationId}`,
        },
        handlePendingOrderUpdate
      )
      .subscribe();

    return () => {
      removeRealtimeChannel(channel);
    };
  }, [
    liveWalk?.destinationNodeId,
    liveWalk?.id,
    activeDelivery,
    realtimeEpoch,
    loadIncomingOffer,
    handlePendingOrderInsert,
    handlePendingOrderUpdate,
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
      if (data && data.length > 0) {
        setSelectedNodeId(data[0].id);
      }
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

    clearActiveDeliveryLocal();

    if (previousOrder?.status === 'cancelled') {
      Alert.alert('Order cancelled', 'The requester cancelled this delivery.');
    }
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
      .select('id, expires_at, destination_node_id, is_matched')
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

    const walk = data as Pick<ActiveWalk, 'id' | 'expires_at' | 'destination_node_id'>;
    setLiveWalk({
      id: walk.id,
      expiresAt: walk.expires_at,
      destinationNodeId: walk.destination_node_id,
    });
  }

  async function handleStartWalk() {
    if (alertIfOffline(isConnected)) return;
    if (!selectedNodeId) {
      Alert.alert('Selection Required', 'Please choose a destination dorm.');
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

      if (profile?.is_verified !== true) {
        Alert.alert(
          'Verification required',
          'A verified campus profile is required before accepting delivery walks.'
        );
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
          destination_node_id: selectedNodeId,
          detour_tolerance_meters: Math.round(detourMeters),
          expires_at: expiresAt,
          is_matched: false,
        })
        .select('id, expires_at, destination_node_id')
        .single();

      if (insertError) throw insertError;

      setLiveWalk({
        id: walk.id,
        expiresAt: walk.expires_at,
        destinationNodeId: walk.destination_node_id,
      });
      setWalkRemainingMs(15 * 60 * 1000);

      Alert.alert(
        'Route Active',
        'Your walk is live for the next 15 minutes. Incoming campus drops to this dorm will show up here to accept or decline.'
      );
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to register walk.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAcceptOffer() {
    if (alertIfOffline(isConnected)) return;
    if (!incomingOffer) return;

    const { data: userData } = await supabase.auth.getUser();
    const walkerId = userData?.user?.id;
    if (!walkerId) {
      Alert.alert('Authentication', 'Sign in is required to accept an order.');
      return;
    }

    setRespondingOffer(true);
    try {
      const accepted = await acceptPendingOrder(incomingOffer.order.id, walkerId);
      if (!accepted) {
        Alert.alert(
          'Order taken',
          'This drop was already accepted or cancelled. We’ll look for the next one.'
        );
        setIncomingOffer(null);
        void loadIncomingOffer();
        return;
      }

      if (liveWalk) {
        await supabase
          .from('active_walks')
          .update({ is_matched: true })
          .eq('id', liveWalk.id);
      }

      setIncomingOffer(null);
      setPickupInput('');
      setCodeError(null);
      setPickupPhotoUri(null);
      setPhotoError(null);
      setActiveDelivery(await hydrateDelivery(accepted));
      playSuccessSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to accept this order.');
    } finally {
      setRespondingOffer(false);
    }
  }

  function handleDeclineOffer() {
    if (!incomingOffer) return;
    declinedOrderIdsRef.current.add(incomingOffer.order.id);
    setIncomingOffer(null);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    void loadIncomingOffer();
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
      setIncomingOffer(null);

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

    setUpdatingOrder(true);
    try {
      const { error } = await supabase
        .from('orders')
        .update({
          status: 'pending_match',
          walker_id: null,
          matched_at: null,
        })
        .eq('id', activeDelivery.order.id)
        .eq('status', 'matched');

      if (error) throw error;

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

  async function handleConfirmPickup() {
    if (alertIfOffline(isConnected)) return;
    if (!activeDelivery || activeDelivery.order.status !== 'matched') return;

    if (profile?.is_verified !== true) {
      Alert.alert('Verification required', 'Campus verification is required before confirming pickup.');
      setVerificationVisible(true);
      return;
    }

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
      if (!isMissingBucketError(uploadError)) {
        throw uploadError;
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

  async function handleArriveAtDorm() {
    if (alertIfOffline(isConnected)) return;
    if (!activeDelivery || activeDelivery.order.status !== 'picked_up') return;

    setUpdatingOrder(true);
    try {
      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError || !userData?.user) {
        Alert.alert('Authentication', 'Sign in is required to mark arrival.');
        return;
      }

      const { error } = await supabase.from('order_messages').insert({
        order_id: activeDelivery.order.id,
        sender_id: userData.user.id,
        body: DORM_ARRIVAL_MESSAGE,
        content: DORM_ARRIVAL_MESSAGE,
      });

      setArrivedAtDorm(true);
      playAlertSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

      if (error) {
        Alert.alert(
          'You’re marked as arrived',
          'The requester may not have been notified. Ask them for the 4-digit PIN at the door.'
        );
      }
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to notify the requester that you’ve arrived.');
    } finally {
      setUpdatingOrder(false);
    }
  }

  async function handleCompleteDelivery() {
    if (alertIfOffline(isConnected)) return;
    if (!activeDelivery) return;
    if (activeDelivery.order.status !== 'picked_up' || !arrivedAtDorm) {
      Alert.alert('Arrive first', 'Mark that you’ve arrived at the dorm before completing the handoff.');
      return;
    }

    const entered = pickupInput.trim();
    if (entered.length !== 4) {
      setCodeError('Enter the 4-digit handoff PIN from the requester.');
      return;
    }

    if (entered !== activeDelivery.order.pickup_code) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setCodeError('That PIN does not match this order. Ask the requester for the 4-digit code.');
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

      const { error: orderError } = await supabase
        .from('orders')
        .update({ status: 'delivered' })
        .eq('id', activeDelivery.order.id)
        .eq('status', 'picked_up')
        .eq('pickup_code', entered);

      if (orderError) throw orderError;

      const { error: walkError } = await supabase
        .from('active_walks')
        .update({ is_matched: true })
        .eq('walker_id', userData.user.id);

      if (walkError) throw walkError;

      setActiveDelivery(null);
      setPickupInput('');
      setCodeError(null);
      setPickupPhotoUri(null);
      setPhotoError(null);
      setArrivedAtDorm(false);
      setLiveWalk(null);
      setWalkRemainingMs(0);
      playCompleteSound();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert('Delivery complete', 'The handoff PIN was verified and the order is marked delivered.');
    } catch (err: any) {
      const message = err.message || 'Failed to complete delivery.';
      setCodeError(message);
      Alert.alert('Error', message);
    } finally {
      setUpdatingOrder(false);
    }
  }

  const isVerified = profile?.is_verified === true;
  const canSubmit = isVerified && Boolean(selectedNodeId) && !submitting && !loading && isConnected;
  const canConfirmPickup =
    Boolean(pickupPhotoUri) && !updatingOrder && isConnected && profile?.is_verified === true;
  const canCompleteDelivery = pickupInput.length === 4 && !updatingOrder && isConnected;
  const isMatched = activeDelivery?.order.status === 'matched';
  const isOnTheWay = activeDelivery?.order.status === 'picked_up' && !arrivedAtDorm;
  const isArrived = activeDelivery?.order.status === 'picked_up' && arrivedAtDorm;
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

  const incomingOfferModal = (
    <Modal
      visible={incomingOffer !== null && !activeDelivery}
      transparent
      animationType="fade"
      onRequestClose={handleDeclineOffer}
    >
      <View style={styles.modalOverlay}>
        <View style={[styles.modalCard, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
          <StatusBadge label="Incoming drop" tone="info" colors={colors} />
          <Text style={[styles.modalTitle, { color: colors.text }]}>
            Campus order on your route
          </Text>
          <View style={styles.matchDetails}>
            <Text style={[styles.metaLabel, { color: colors.muted }]}>Pick up for</Text>
            <Text style={[styles.metaValue, { color: colors.text }]}>
              {incomingOffer ? orderPickupName(incomingOffer.order) : ''}
            </Text>
            <Text style={[styles.metaLabel, { color: colors.muted }]}>Restaurant</Text>
            <Text style={[styles.metaValue, { color: colors.text }]}>
              {incomingOffer?.restaurantName}
            </Text>
            <Text style={[styles.metaLabel, { color: colors.muted }]}>Dropoff</Text>
            <Text style={[styles.metaValue, { color: colors.text }]}>
              {incomingOffer?.dropoffName}
            </Text>
            <Text style={[styles.metaLabel, { color: colors.muted }]}>Payout</Text>
            <Text style={[styles.metaValue, { color: colors.success }]}>
              {incomingOffer ? formatCents(incomingOffer.payoutCents) : ''}
            </Text>
          </View>
          <TouchableOpacity
            onPress={handleAcceptOffer}
            disabled={respondingOffer}
            activeOpacity={0.85}
            style={[
              styles.button,
              { backgroundColor: colors.buttonBg },
              respondingOffer && styles.buttonDisabled,
            ]}
          >
            {respondingOffer ? (
              <ActivityIndicator color={colors.buttonText} />
            ) : (
              <Text style={[styles.buttonText, { color: colors.buttonText }]}>Accept Order</Text>
            )}
          </TouchableOpacity>
          <TouchableOpacity
            onPress={handleDeclineOffer}
            disabled={respondingOffer}
            activeOpacity={0.85}
            style={[
              styles.secondaryButton,
              styles.fullWidthButton,
              styles.declineButton,
              { borderColor: colors.border, backgroundColor: colors.inputBg },
              respondingOffer && styles.buttonDisabled,
            ]}
          >
            <Text style={[styles.secondaryButtonText, { color: colors.text }]}>Decline</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );

  if (loading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.loadingLabel, { color: colors.muted }]}>Finding campus routes…</Text>
        {incomingOfferModal}
      </View>
    );
  }

  if (activeDelivery) {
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
          <Text style={[styles.eyebrow, { color: colors.accent }]}>LIVE ROUTE</Text>
          <Text style={[styles.title, { color: colors.text }]}>Active delivery</Text>
          <Text style={[styles.subtitle, { color: colors.muted }]}>
            {deliverySubtitle(activeDelivery.order.status, arrivedAtDorm)}
          </Text>

          {!isOnTheWay ? (
            <WalkerActiveOrderCard
              colors={colors}
              elevation={elevation}
              pickupLocation={activeDelivery.pickupLocation}
              dropoffDestination={activeDelivery.dropoffDestination}
              orderStatus={activeDelivery.order.status}
              atDorm={arrivedAtDorm}
              onOpenChat={openChat}
              onOpenSafety={openSafety}
            />
          ) : null}
          {isMatched ? (
            <TouchableOpacity
              onPress={handleReleaseOrder}
              disabled={updatingOrder}
              activeOpacity={0.8}
              style={styles.cancelTextButton}
            >
              <Text style={[styles.cancelText, { color: colors.muted }]}>
                Can’t pick this up? Release order
              </Text>
            </TouchableOpacity>
          ) : null}

          {isMatched ? (
            <View
              style={[
                styles.card,
                { backgroundColor: colors.accentSoft, borderColor: colors.accent },
                elevation,
              ]}
            >
              <Text style={[styles.metaLabel, { color: colors.accent, marginTop: 0 }]}>
                Restaurant bag
              </Text>
              <Text style={[styles.pickupNameHero, { color: colors.text }]}>
                Pick up for: {orderPickupName(activeDelivery.order)}
              </Text>
              <Text style={[styles.hint, { color: colors.muted }]}>
                Photograph the order so the receipt is clearly visible, then confirm pickup.
              </Text>
              {pickupPhotoUri ? (
                <CachedImage uri={pickupPhotoUri} style={styles.photoPreview} highPriority />
              ) : (
                <View
                  style={[
                    styles.photoPlaceholder,
                    { borderColor: colors.border, backgroundColor: colors.inputBg },
                  ]}
                >
                  <Ionicons name="camera-outline" size={28} color={colors.hint} />
                  <Text style={[styles.emptyText, { color: colors.muted }]}>No order photo yet</Text>
                </View>
              )}
              <TouchableOpacity
                onPress={captureOrderPhoto}
                disabled={updatingOrder}
                activeOpacity={0.85}
                style={[
                  styles.secondaryButton,
                  styles.fullWidthButton,
                  styles.cardButton,
                  { borderColor: colors.border, backgroundColor: colors.inputBg },
                  updatingOrder && styles.buttonDisabled,
                ]}
              >
                <Ionicons name="camera-outline" size={16} color={colors.text} />
                <Text style={[styles.secondaryButtonText, { color: colors.text }]}>
                  Capture Order Photo
                </Text>
              </TouchableOpacity>
              {photoError ? (
                <Text style={[styles.errorText, { color: colors.error }]}>{photoError}</Text>
              ) : null}
              {pickupPhotoUri ? (
                <TouchableOpacity
                  onPress={handleConfirmPickup}
                  disabled={!canConfirmPickup && isConnected}
                  activeOpacity={0.85}
                  style={[
                    styles.button,
                    styles.cardButton,
                    { backgroundColor: colors.buttonBg },
                    !canConfirmPickup && styles.buttonDisabled,
                  ]}
                >
                  {updatingOrder ? (
                    <View style={styles.buttonLoading}>
                      <ActivityIndicator color={colors.buttonText} />
                      <Text style={[styles.buttonText, { color: colors.buttonText }]}>
                        Uploading photo…
                      </Text>
                    </View>
                  ) : (
                    <Text style={[styles.buttonText, { color: colors.buttonText }]}>
                      Confirm Pickup
                    </Text>
                  )}
                </TouchableOpacity>
              ) : null}
            </View>
          ) : null}

          {isOnTheWay ? (
            <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
              <View style={styles.liveHeader}>
                <StatusBadge
                  label={`On the way to ${activeDelivery.dropoffDestination}`}
                  tone="success"
                  colors={colors}
                />
                <SafetyHeaderButton onPress={openSafety} />
              </View>
              <View style={styles.routeRow}>
                <View style={[styles.iconChip, { backgroundColor: colors.infoSoft }]}>
                  <Ionicons name="home-outline" size={18} color={colors.info} />
                </View>
                <View style={styles.routeCopy}>
                  <Text style={[styles.metaLabel, { color: colors.muted }]}>Dropoff dorm</Text>
                  <Text style={[styles.metaValue, { color: colors.text }]}>
                    {activeDelivery.dropoffDestination}
                  </Text>
                </View>
              </View>
              <View style={styles.routeRow}>
                <View style={[styles.iconChip, { backgroundColor: colors.accentSoft }]}>
                  <Ionicons name="person-outline" size={18} color={colors.accent} />
                </View>
                <View style={styles.routeCopy}>
                  <Text style={[styles.metaLabel, { color: colors.muted }]}>Pick up for</Text>
                  <Text style={[styles.metaValue, { color: colors.text }]}>
                    {orderPickupName(activeDelivery.order)}
                  </Text>
                </View>
              </View>
              <TouchableOpacity
                onPress={openChat}
                activeOpacity={0.85}
                style={[
                  styles.secondaryButton,
                  styles.fullWidthButton,
                  styles.cardButton,
                  { borderColor: colors.border, backgroundColor: colors.inputBg },
                ]}
              >
                <Ionicons name="chatbubble-ellipses-outline" size={16} color={colors.text} />
                <Text style={[styles.secondaryButtonText, { color: colors.text }]}>
                  Chat with Requester
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleArriveAtDorm}
                disabled={updatingOrder || !isConnected}
                activeOpacity={0.85}
                style={[
                  styles.button,
                  styles.cardButton,
                  { backgroundColor: colors.buttonBg },
                  (updatingOrder || !isConnected) && styles.buttonDisabled,
                ]}
              >
                {updatingOrder ? (
                  <ActivityIndicator color={colors.buttonText} />
                ) : (
                  <Text style={[styles.buttonText, { color: colors.buttonText }]}>
                    I’ve Arrived at Dorm
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          ) : null}

          {isArrived ? (
            <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
              <Text style={[styles.sectionLabel, { color: colors.text }]}>Dropoff verification</Text>
              <Text style={[styles.hint, { color: colors.hint }]}>
                Ask the requester for their 4-digit PIN. The physical handoff is complete once it matches.
              </Text>
              <Text style={[styles.metaLabel, { color: colors.muted }]}>Handoff PIN</Text>
              <TextInput
                value={pickupInput}
                onChangeText={(value) => {
                  setPickupInput(value.replace(/[^0-9]/g, '').slice(0, 4));
                  if (codeError) setCodeError(null);
                }}
                keyboardType="number-pad"
                maxLength={4}
                placeholder="0000"
                placeholderTextColor={colors.hint}
                editable={!updatingOrder}
                style={[
                  styles.codeInput,
                  {
                    color: colors.text,
                    backgroundColor: colors.inputBg,
                    borderColor: codeError ? colors.error : colors.border,
                  },
                ]}
              />
              {codeError ? (
                <Text style={[styles.errorText, { color: colors.error }]}>{codeError}</Text>
              ) : (
                <Text style={[styles.hint, { color: colors.hint }]}>
                  Enter the code from the requester at the door.
                </Text>
              )}
              <TouchableOpacity
                onPress={handleCompleteDelivery}
                disabled={!canCompleteDelivery && isConnected}
                activeOpacity={0.85}
                style={[
                  styles.button,
                  styles.cardButton,
                  { backgroundColor: colors.buttonBg },
                  !canCompleteDelivery && styles.buttonDisabled,
                ]}
              >
                {updatingOrder ? (
                  <ActivityIndicator color={colors.buttonText} />
                ) : (
                  <Text style={[styles.buttonText, { color: colors.buttonText }]}>
                    Complete delivery
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          ) : null}
        </ScrollView>
        {incomingOfferModal}
        <OrderChatModal
          orderId={activeDelivery.order.id}
          visible={chatVisible}
          onClose={() => setChatVisible(false)}
        />
        <SafetySheetModal
          visible={safetyVisible}
          orderId={activeDelivery.order.id}
          onClose={() => setSafetyVisible(false)}
        />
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
        <Text style={[styles.eyebrow, { color: colors.accent }]}>COURIER</Text>
        <Text style={[styles.title, { color: colors.text }]}>Start a walk</Text>
        <Text style={[styles.subtitle, { color: colors.muted }]}>
          Share where you’re headed. Pending drops to that dorm will appear for you to accept or decline.
        </Text>

        {isVerified && liveWalk && !activeDelivery ? (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
            <View style={styles.liveHeader}>
              <StatusBadge label="Live · unmatched" tone="info" colors={colors} />
              <View style={styles.liveActions}>
              <SafetyHeaderButton onPress={openSafety} />
              <View style={[styles.timerBadge, { backgroundColor: colors.warningSoft }]}>
                <Ionicons name="time-outline" size={14} color={colors.warning} />
                <Text style={[styles.timerBadgeText, { color: colors.warning }]}>
                  {formatCountdown(walkRemainingMs)}
                </Text>
              </View>
              </View>
            </View>
            <Text style={[styles.sectionLabel, styles.sectionSpaced, { color: colors.text }]}>
              You’re on route
            </Text>
            <Text style={[styles.unverifiedCopy, { color: colors.muted }]}>
              Heading to{' '}
              {nodes.find((node) => node.id === liveWalk.destinationNodeId)?.name ?? 'campus'}. We’ll
              ping you with Accept / Decline if a drop is headed to this dorm.
            </Text>
            <TouchableOpacity
              onPress={handleLeaveRoute}
              activeOpacity={0.85}
              style={[
                styles.secondaryButton,
                styles.fullWidthButton,
                { borderColor: colors.border, backgroundColor: colors.inputBg },
              ]}
            >
              <Ionicons name="exit-outline" size={16} color={colors.text} />
              <Text style={[styles.secondaryButtonText, { color: colors.text }]}>
                Leave route / Go offline
              </Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {!isVerified ? (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
            <View style={[styles.iconChip, { backgroundColor: colors.warningSoft }]}>
              <Ionicons name="shield-checkmark-outline" size={18} color={colors.warning} />
            </View>
            <Text style={[styles.sectionLabel, styles.sectionSpaced, { color: colors.text }]}>
              Campus verification required
            </Text>
            <Text style={[styles.unverifiedCopy, { color: colors.muted }]}>
              A verified campus profile is required before accepting delivery walks. Check-in stays locked until your student status is confirmed.
            </Text>
            <TouchableOpacity
              onPress={() => setVerificationVisible(true)}
              activeOpacity={0.85}
              style={[styles.verifyBanner, { backgroundColor: colors.warningSoft, borderColor: colors.warning }]}
            >
              <Ionicons name="school-outline" size={18} color={colors.warning} />
              <Text style={[styles.verifyBannerText, { color: colors.warning }]}>
                Get Verified to Walk & Earn
              </Text>
              <Ionicons name="chevron-forward" size={16} color={colors.warning} />
            </TouchableOpacity>
          </View>
        ) : liveWalk ? null : (
          <>
            <Text style={[styles.sectionLabel, { color: colors.text }]}>Destination dorm</Text>
            <View style={styles.list}>
              {nodes.length === 0 ? (
                <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  <Text style={[styles.emptyText, { color: colors.muted }]}>
                    No campus locations available right now.
                  </Text>
                </View>
              ) : (
                nodes.map((node) => {
                  const isSelected = selectedNodeId === node.id;
                  return (
                    <TouchableOpacity
                      key={node.id}
                      onPress={() => {
                        if (node.id !== selectedNodeId) {
                          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                        }
                        setSelectedNodeId(node.id);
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
                          Campus dropoff node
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

            <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
              <View style={styles.sliderHeader}>
                <View>
                  <Text style={[styles.sectionLabel, { color: colors.text }]}>Detour tolerance</Text>
                  <Text style={[styles.hint, { color: colors.hint }]}>
                    About {Math.round(detourMeters / 80)} min extra walk
                  </Text>
                </View>
                <View style={[styles.metricPill, { backgroundColor: colors.accentSoft }]}>
                  <Text style={[styles.metricPillText, { color: colors.accentText }]}>
                    {Math.round(detourMeters)} m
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
              disabled={!canSubmit && isConnected}
              activeOpacity={0.85}
              style={[
                styles.button,
                { backgroundColor: colors.buttonBg },
                !canSubmit && styles.buttonDisabled,
              ]}
            >
              {submitting ? (
                <ActivityIndicator color={colors.buttonText} />
              ) : (
                <Text style={[styles.buttonText, { color: colors.buttonText }]}>
                  Check in & find orders
                </Text>
              )}
            </TouchableOpacity>
          </>
        )}
      </ScrollView>
      {incomingOfferModal}
      <VerificationModal
        visible={verificationVisible}
        initialEmail={profile?.campus_email || profile?.email}
        onClose={() => setVerificationVisible(false)}
        onVerified={(next) => {
          setProfile(next);
          setVerificationVisible(false);
        }}
      />
      <SafetySheetModal
        visible={safetyVisible}
        orderId={null}
        onClose={() => setSafetyVisible(false)}
      />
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
  unverifiedCopy: {
    fontSize: 14,
    lineHeight: 21,
    marginBottom: 16,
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
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
    marginBottom: 12,
  },
  sectionSpaced: {
    marginTop: 14,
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
  metricPill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  metricPillText: {
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  hint: {
    fontSize: 13,
    marginTop: 4,
  },
  button: {
    width: '100%',
    paddingVertical: 16,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 54,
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
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  modalOverlay: {
    flex: 1,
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
    marginTop: 12,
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
  badge: {
    alignSelf: 'flex-start',
    flexShrink: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.2,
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
  liveHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  liveActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  timerBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  timerBadgeText: {
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.3,
    fontVariant: ['tabular-nums'],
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
