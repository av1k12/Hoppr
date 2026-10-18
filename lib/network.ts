import { Alert } from 'react-native';

export const OFFLINE_ALERT_TITLE = 'No internet connection';
export const OFFLINE_ALERT_MESSAGE =
  'This action needs a connection. Try again when you’re back online.';

export function alertIfOffline(isConnected: boolean) {
  if (isConnected) return false;
  Alert.alert(OFFLINE_ALERT_TITLE, OFFLINE_ALERT_MESSAGE);
  return true;
}
