import { OrderStatus } from '@/types/database';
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

function copyForStatus(status: OrderStatus): { title: string; body: string } | null {
  switch (status) {
    case 'matched':
      return {
        title: 'Hopper matched',
        body: 'Your Hopper is on the way!',
      };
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

export async function notifyOrderStatusChange(
  previousStatus: OrderStatus | undefined,
  nextStatus: OrderStatus,
  enabled = true
) {
  if (!enabled) return;
  if (previousStatus === nextStatus) return;

  const copy = copyForStatus(nextStatus);
  if (!copy) return;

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
      title: copy.title,
      body: copy.body,
      sound: true,
    },
    trigger: null,
  });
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
