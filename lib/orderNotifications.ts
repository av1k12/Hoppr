import { supabase } from '@/lib/supabase';
import { OrderStatus } from '@/types/database';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export function configureOrderNotifications() {
  // Handler is registered at module load so foreground alerts work as soon as
  // the Order tab (or any importer) is evaluated.
}

export async function ensureNotificationPermissions(): Promise<boolean> {
  const current = await Notifications.getPermissionsAsync();
  if (current.granted || current.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL) {
    return true;
  }

  const requested = await Notifications.requestPermissionsAsync();
  return (
    requested.granted ||
    requested.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL
  );
}

const RELEASED_ORDER_NOTIFICATION = {
  title: 'Looking for a new Hopper',
  body: 'Your Hopper had to release your delivery. We are pinging other nearby Hoppers now!',
};

function copyForStatus(
  status: OrderStatus,
  restaurantName?: string | null,
  previousStatus?: OrderStatus
): { title: string; body: string } | null {
  if (
    status === 'pending_match' &&
    previousStatus &&
    previousStatus !== 'pending_match'
  ) {
    return RELEASED_ORDER_NOTIFICATION;
  }

  switch (status) {
    case 'matched': {
      const place = restaurantName?.trim();
      return {
        title: 'Hopper matched',
        body: place
          ? `Your Hopper is on the way to ${place}!`
          : 'Your Hopper is on the way to the restaurant!',
      };
    }
    case 'picked_up':
      return {
        title: 'Order picked up',
        body: 'Your Hopper picked up your food and is en route.',
      };
    case 'arrived':
      return {
        title: 'Hopper arrived',
        body: 'Your Hopper is at the dorm! Open the app to share your handoff PIN.',
      };
    default:
      return null;
  }
}

const DOOR_DROP_NOTIFICATION = {
  title: '🚨 Order Left at Door!',
  body: 'Your Hopper left your bag at the destination. Please retrieve it ASAP!',
};

async function presentOrderNotification(
  title: string,
  body: string,
  data?: Record<string, unknown>
) {
  const allowed = await ensureNotificationPermissions();
  if (!allowed) return;

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('order-updates', {
      name: 'Order updates',
      importance: Notifications.AndroidImportance.HIGH,
    });
  }

  await Notifications.scheduleNotificationAsync({
    content: {
      title,
      body,
      sound: true,
      data,
    },
    trigger: null,
  });
}

export async function notifyOrderStatusChange(
  previousStatus: OrderStatus | undefined,
  nextStatus: OrderStatus,
  enabled = true,
  restaurantName?: string | null
) {
  if (!enabled) return;
  if (previousStatus === nextStatus) return;

  const copy = copyForStatus(nextStatus, restaurantName, previousStatus);
  if (!copy) return;

  await presentOrderNotification(copy.title, copy.body);
}

export async function notifyUnattendedDoorDrop(enabled = true) {
  if (!enabled) return;
  await presentOrderNotification(DOOR_DROP_NOTIFICATION.title, DOOR_DROP_NOTIFICATION.body, {
    type: 'unattended_dropoff',
  });
}

export async function registerExpoPushToken(): Promise<string | null> {
  const allowed = await ensureNotificationPermissions();
  if (!allowed) return null;

  const projectId =
    Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (!projectId) return null;

  try {
    const token = await Notifications.getExpoPushTokenAsync({ projectId });
    return token.data || null;
  } catch {
    return null;
  }
}

async function sendOrderPush(
  orderId: string,
  title: string,
  body: string,
  data?: Record<string, unknown>
) {
  // Push sending lives in the send-push Edge Function: the other party's
  // push_token is not readable from the client (profiles SELECT is
  // self-only), so the function reads the token with the service role and
  // posts to Expo's push API. The caller must be a party to the order and
  // the recipient is always the other party.
  try {
    await supabase.functions.invoke('send-push', {
      body: { order_id: orderId, title, body, ...(data !== undefined ? { data } : {}) },
    });
  } catch {
    // The order state already changed. A failed push must not block the flow.
  }
}

export async function notifyRequesterOfRelease(orderId: string) {
  await sendOrderPush(
    orderId,
    RELEASED_ORDER_NOTIFICATION.title,
    RELEASED_ORDER_NOTIFICATION.body
  );
}

/**
 * Remote push to the requester when the walker advances the order
 * (matched / picked_up / arrived). The requester's own device also shows
 * a local notification via notifyOrderStatusChange when its poll sees
 * the change, but that only works while the app is open — this push is
 * the one that reaches a closed app, so the "walker arrived" signal
 * cannot silently drop. Call it from the walker's screen right after
 * the transition lands (app/(tabs)/index.tsx). Delivered has no remote
 * push here: the requester sees the delivered screen on next open.
 */
export async function notifyRequesterOfStatus(
  orderId: string,
  status: 'matched' | 'picked_up' | 'arrived',
  restaurantName?: string | null
) {
  const copy = copyForStatus(status, restaurantName);
  if (!copy) return;
  await sendOrderPush(orderId, copy.title, copy.body);
}

/** Push the other party when a report is filed (see SafetySheetModal). */
export async function notifyOtherPartyOfReport(orderId: string, reason: string) {
  await sendOrderPush(
    orderId,
    'Report filed on this order',
    `The other party filed a report (${reason}). The order is flagged for support review.`,
    { type: 'order_report' }
  );
}

/** Push the walker when the requester changes the dropoff pre-pickup. */
export async function notifyWalkerOfDropoffChange(orderId: string, dropoffName: string) {
  await sendOrderPush(
    orderId,
    'Dropoff changed',
    `The requester moved the dropoff to ${dropoffName}.`,
    { type: 'dropoff_changed' }
  );
}

export async function notifyCourierOfCancellation(orderId: string) {
  await sendOrderPush(
    orderId,
    'Order Cancelled',
    'The requester cancelled the order. If you already picked it up, enjoy the free food!'
  );
}

export async function notifyChatMessage(body: string, enabled = true) {
  if (!enabled) return;

  const text = body.trim();
  if (!text) return;

  const allowed = await ensureNotificationPermissions();
  if (!allowed) return;

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('chat-messages', {
      name: 'Chat messages',
      importance: Notifications.AndroidImportance.HIGH,
    });
  }

  await Notifications.scheduleNotificationAsync({
    content: {
      title: 'New message',
      body: text.length > 140 ? `${text.slice(0, 137)}…` : text,
      sound: true,
    },
    trigger: null,
  });
}
