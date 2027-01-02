import { ThemeColors } from '@/constants/Colors';
import { LatLngPoint } from '@/lib/geo';
import { OrderStatus } from '@/types/database';
import { Ionicons } from '@expo/vector-icons';
import { memo, useEffect, useMemo, useRef } from 'react';
import { Linking, Platform, StyleSheet, View } from 'react-native';
import { Text } from '@/components/AppText';
import MapView, { Marker } from 'react-native-maps';

/** Purdue campus — never leave MapView without a valid region. */
const PURDUE_FALLBACK = {
  latitude: 40.4258,
  longitude: -86.9195,
  latitudeDelta: 0.05,
  longitudeDelta: 0.05,
};

function isValidPoint(point: LatLngPoint | null | undefined): point is LatLngPoint {
  return (
    !!point &&
    typeof point.latitude === 'number' &&
    typeof point.longitude === 'number' &&
    Number.isFinite(point.latitude) &&
    Number.isFinite(point.longitude)
  );
}

/** Searching shows only the courier. Matched adds the restaurant. Picked up or arrived adds the dorm. */
export type CourierPinPhase = 'searching' | 'to_restaurant' | 'to_dorm';

export function courierPinPhase(status: OrderStatus | null | undefined): CourierPinPhase {
  if (status === 'matched') return 'to_restaurant';
  if (status === 'picked_up' || status === 'arrived') return 'to_dorm';
  return 'searching';
}

export type MapTravelMode = 'walking' | 'bicycling';

function isBicyclingMode(travelMode: MapTravelMode | null | undefined) {
  return travelMode === 'bicycling';
}

function openDirections(point: LatLngPoint, travelMode: MapTravelMode | null | undefined) {
  const isBiking = isBicyclingMode(travelMode);
  const destination = `${point.latitude},${point.longitude}`;
  // dirflg=b is not a valid Apple Maps mode, so Maps falls back to driving.
  const appleMode = isBiking ? 'cycling' : 'walking';
  const googleTravelMode = isBiking ? 'bicycling' : 'walking';
  const appleUrl = `https://maps.apple.com/directions?destination=${destination}&mode=${appleMode}`;
  const googleUrl = `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=${googleTravelMode}`;

  const openGoogle = () => {
    Linking.openURL(googleUrl).catch(() => undefined);
  };

  if (Platform.OS !== 'ios') {
    openGoogle();
    return;
  }

  Linking.openURL(appleUrl).catch(openGoogle);
}

export type OrderTrackingMapProps = {
  pickup: LatLngPoint | null;
  dropoff: LatLngPoint | null;
  walker: LatLngPoint | null;
  pickupTitle: string;
  dropoffTitle: string;
  colors: ThemeColors;
  isDark?: boolean;
  variant?: 'card' | 'fullscreen';
  bottomPadding?: number;
  /** Courier active map uses the order status to choose which pins are visible. */
  courierPins?: boolean;
  courierOrderStatus?: OrderStatus | null;
  /** Active hop mode. Bicycle hops open bicycling directions from the pins. */
  travelMode?: MapTravelMode | null;
};

function OrderTrackingMap({
  pickup,
  dropoff,
  walker,
  pickupTitle,
  dropoffTitle,
  colors,
  variant = 'card',
  bottomPadding = 56,
  courierPins = false,
  courierOrderStatus = null,
  travelMode = 'walking',
}: OrderTrackingMapProps) {
  const mapRef = useRef<MapView>(null);
  const readyRef = useRef(false);
  const fullscreen = variant === 'fullscreen';

  const pinPhase = courierPins ? courierPinPhase(courierOrderStatus) : null;
  const activeDestination =
    pinPhase === 'to_restaurant' ? pickup : pinPhase === 'to_dorm' ? dropoff : null;

  const coordinates = useMemo(
    () => [pickup, dropoff, walker].filter(isValidPoint),
    [pickup, dropoff, walker]
  );

  const followPoints = useMemo(() => {
    if (courierPins) {
      return [walker, activeDestination].filter(isValidPoint);
    }
    if (isValidPoint(walker) && isValidPoint(dropoff)) return [walker, dropoff];
    if (isValidPoint(dropoff) && !walker && fullscreen) return [dropoff];
    return coordinates;
  }, [courierPins, walker, activeDestination, dropoff, coordinates, fullscreen]);

  const frameKey = useMemo(() => {
    const destination = followPoints.length >= 2 ? followPoints[1] : null;
    return [
      pinPhase ?? 'tracking',
      destination ? `${destination.latitude.toFixed(5)},${destination.longitude.toFixed(5)}` : '',
      isValidPoint(followPoints[0]) ? 'has-pin' : 'empty',
      followPoints.length,
    ].join('|');
  }, [pinPhase, followPoints]);

  const edgePadding = useMemo(
    () => ({
      top: fullscreen ? 120 : 56,
      right: 48,
      bottom: fullscreen ? bottomPadding + 24 : 56,
      left: 48,
    }),
    [fullscreen, bottomPadding]
  );

  const initialRegion = useMemo(() => {
    if (followPoints.length >= 2) {
      const lats = followPoints.map((point) => point.latitude);
      const lngs = followPoints.map((point) => point.longitude);
      const minLat = Math.min(...lats);
      const maxLat = Math.max(...lats);
      const minLng = Math.min(...lngs);
      const maxLng = Math.max(...lngs);
      return {
        latitude: (minLat + maxLat) / 2,
        longitude: (minLng + maxLng) / 2,
        latitudeDelta: Math.max(0.01, (maxLat - minLat) * 1.8),
        longitudeDelta: Math.max(0.01, (maxLng - minLng) * 1.8),
      };
    }
    const center = followPoints[0] ?? walker ?? pickup ?? dropoff;
    if (!isValidPoint(center)) return PURDUE_FALLBACK;
    const close = courierPins && followPoints.length < 2;
    return {
      latitude: center.latitude,
      longitude: center.longitude,
      latitudeDelta: close ? 0.008 : 0.02,
      longitudeDelta: close ? 0.008 : 0.02,
    };
  }, [followPoints, walker, pickup, dropoff, courierPins]);

  const fitFollowPoints = (animated: boolean) => {
    if (followPoints.length >= 2) {
      mapRef.current?.fitToCoordinates(followPoints, {
        edgePadding,
        animated,
      });
      return;
    }
    if (followPoints.length === 1) {
      const close = courierPins;
      mapRef.current?.animateToRegion(
        {
          latitude: followPoints[0].latitude,
          longitude: followPoints[0].longitude,
          latitudeDelta: close ? 0.008 : 0.012,
          longitudeDelta: close ? 0.008 : 0.012,
        },
        animated ? 450 : 0
      );
    }
  };

  useEffect(() => {
    if (!readyRef.current) return;
    fitFollowPoints(true);
    // Reframe when the phase or destination changes, not on every GPS tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameKey, edgePadding]);

  if (Platform.OS === 'web') {
    return (
      <View
        style={[
          fullscreen ? styles.fallbackFull : styles.fallback,
          {
            backgroundColor: colors.inputBg,
            borderColor: colors.border,
            borderRadius: colors.cardRadius,
          },
        ]}
      >
        <Ionicons name="map-outline" size={22} color={colors.muted} />
        <Text style={[styles.fallbackText, { color: colors.muted }]}>
          Live tracking map is available on iOS and Android.
        </Text>
      </View>
    );
  }

  const mapRegion = initialRegion ?? PURDUE_FALLBACK;

  return (
    <View
      style={[
        fullscreen ? styles.wrapFull : styles.wrap,
        !fullscreen && { borderColor: colors.border, borderRadius: colors.cardRadius },
        courierPins && !fullscreen && styles.calloutVisible,
      ]}
    >
      <MapView
        ref={mapRef}
        style={fullscreen ? styles.mapFull : styles.map}
        initialRegion={mapRegion}
        userInterfaceStyle="light"
        pitchEnabled={false}
        rotateEnabled={false}
        toolbarEnabled={false}
        moveOnMarkerPress={false}
        onMapReady={() => {
          readyRef.current = true;
          fitFollowPoints(false);
        }}
      >
        {courierPins ? (
          <>
            {isValidPoint(walker) ? (
              <Marker
                coordinate={walker}
                title="Current Location"
                pinColor="#FF5A1F"
                anchor={{ x: 0.5, y: 0.5 }}
                tracksViewChanges
                zIndex={10}
              >
                <View style={[styles.walkerPulse, { borderColor: colors.accentSoft }]}>
                  <View style={[styles.walkerDot, { backgroundColor: '#FF5A1F' }]} />
                </View>
              </Marker>
            ) : null}
            {pinPhase === 'to_dorm' && isValidPoint(dropoff) ? (
              <Marker
                coordinate={dropoff}
                title="Dropoff destination"
                description="Tap to get directions"
                pinColor={colors.text}
                onCalloutPress={() => openDirections(dropoff, travelMode)}
              />
            ) : null}
            {pinPhase === 'to_restaurant' && isValidPoint(pickup) ? (
              <Marker
                coordinate={pickup}
                title="Restaurant"
                description="Tap to get directions"
                pinColor="#F59E0B"
                onCalloutPress={() => openDirections(pickup, travelMode)}
              />
            ) : null}
          </>
        ) : (
          <>
            {isValidPoint(pickup) ? (
              <Marker
                coordinate={pickup}
                title={pickupTitle}
                description="Pickup"
                pinColor={colors.accent}
              />
            ) : null}
            {isValidPoint(dropoff) ? (
              <Marker
                coordinate={dropoff}
                title={dropoffTitle}
                description="Dropoff"
                pinColor={colors.text}
              />
            ) : null}
            {isValidPoint(walker) ? (
              <Marker
                coordinate={walker}
                title="Walker"
                description="Live location"
                anchor={{ x: 0.5, y: 0.5 }}
                tracksViewChanges
                zIndex={10}
              >
                <View style={[styles.walkerPulse, { borderColor: colors.accentSoft }]}>
                  <View style={[styles.walkerDot, { backgroundColor: colors.accent }]} />
                </View>
              </Marker>
            ) : null}
          </>
        )}
      </MapView>
      {!fullscreen && !courierPins ? (
        <View
          style={[styles.legend, { backgroundColor: colors.background, borderTopColor: colors.border }]}
        >
          <LegendSwatch color={colors.accent} label="Pickup" textColor={colors.muted} />
          <LegendSwatch color={colors.text} label="Dropoff" textColor={colors.muted} />
          <LegendSwatch color={colors.accent} label="Walker" textColor={colors.muted} />
        </View>
      ) : null}
    </View>
  );
}

export default memo(OrderTrackingMap);

function LegendSwatch({
  color,
  label,
  textColor,
}: {
  color: string;
  label: string;
  textColor: string;
}) {
  return (
    <View style={styles.legendItem}>
      <View style={[styles.legendDot, { backgroundColor: color }]} />
      <Text style={[styles.legendLabel, { color: textColor }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginTop: 16,
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1,
  },
  calloutVisible: {
    overflow: 'visible',
  },
  wrapFull: {
    flex: 1,
    width: '100%',
    height: '100%',
    minHeight: 1,
  },
  map: {
    width: '100%',
    height: 228,
  },
  mapFull: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  legend: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
  },
  legendLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  walkerPulse: {
    width: 28,
    height: 28,
    borderRadius: 999,
    borderWidth: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  walkerDot: {
    width: 12,
    height: 12,
    borderRadius: 999,
  },
  fallback: {
    marginTop: 16,
    minHeight: 140,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  fallbackFull: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  fallbackText: {
    fontSize: 13,
    textAlign: 'center',
  },
});
