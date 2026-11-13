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

async function sendExpoPush(
  pushToken: string,
  title: string,
  body: string,
  options?: { priority?: 'default' | 'high' }
) {
  await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      to: pushToken,
      title,
      body,
      sound: 'default',
      priority: options?.priority ?? 'default',
    }),
  });
}

async function pushTokenForUser(userId: string) {
  const { data, error } = await supabase
    .from('profiles')
    .select('push_token, notifications_enabled')
    .eq('id', userId)
    .maybeSingle();

  if (error || data?.notifications_enabled === false) return null;
  return data?.push_token?.trim() || null;
}

export async function notifyRequesterOfRelease(requesterId: string) {
  const pushToken = await pushTokenForUser(requesterId);
  if (!pushToken) return;

  try {
    await sendExpoPush(
      pushToken,
      RELEASED_ORDER_NOTIFICATION.title,
      RELEASED_ORDER_NOTIFICATION.body
    );
  } catch {
    // The order is already released. A failed push should not block the courier.
  }
}

export async function notifyCourierOfCancellation(courierId: string) {
  const pushToken = await pushTokenForUser(courierId);
  if (!pushToken) return;

  try {
    await sendExpoPush(
      pushToken,
      'Order Cancelled',
      'The requester cancelled the order. If you already picked it up, enjoy the free food!'
    );
  } catch {
    // The order is already cancelled. A failed push should not block the requester.
  }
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
