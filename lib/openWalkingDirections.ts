import { Alert, Linking, Platform } from 'react-native';

export type WalkingDestination = {
  latitude?: number | null;
  longitude?: number | null;
  /** Used when lat/lng are missing — e.g. "Chipotle West Lafayette, IN". */
  query?: string | null;
  label?: string;
};

function buildQueryFallback(query: string) {
  const encoded = encodeURIComponent(query.trim());
  return {
    appleUrl: `maps://?daddr=${encoded}&dirflg=w`,
    googleUrl: `https://www.google.com/maps/dir/?api=1&destination=${encoded}&travelmode=walking`,
  };
}

function buildCoordUrls(latitude: number, longitude: number) {
  return {
    appleUrl: `maps://?daddr=${latitude},${longitude}&dirflg=w`,
    googleUrl: `https://www.google.com/maps/dir/?api=1&destination=${latitude},${longitude}&travelmode=walking`,
  };
}

export async function openWalkingDirections(destination: WalkingDestination) {
  const { latitude, longitude, query } = destination;
  const hasCoords =
    typeof latitude === 'number' &&
    typeof longitude === 'number' &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude);

  const urls = hasCoords
    ? buildCoordUrls(latitude, longitude)
    : query?.trim()
      ? buildQueryFallback(query)
      : null;

  if (!urls) {
    Alert.alert('Directions', 'Location details are unavailable for this stop.');
    return;
  }

  try {
    if (Platform.OS === 'ios') {
      const canOpenApple = await Linking.canOpenURL(urls.appleUrl);
      if (canOpenApple) {
        await Linking.openURL(urls.appleUrl);
        return;
      }
    }
    await Linking.openURL(urls.googleUrl);
  } catch {
    Alert.alert('Directions', 'Could not open Maps. Please try again.');
  }
}
