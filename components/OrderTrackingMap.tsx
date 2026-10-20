import { LatLngPoint } from '@/lib/geo';
import { ThemeColors } from '@/constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import { memo, useEffect, useMemo, useRef } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import MapView, { Marker, PROVIDER_DEFAULT } from 'react-native-maps';

const CAMPUS_FALLBACK = {
  latitude: 40.4237,
  longitude: -86.9212,
  latitudeDelta: 0.03,
  longitudeDelta: 0.03,
};

type OrderTrackingMapProps = {
  pickup: LatLngPoint | null;
  dropoff: LatLngPoint | null;
  walker: LatLngPoint | null;
  pickupTitle: string;
  dropoffTitle: string;
  colors: ThemeColors;
  isDark?: boolean;
  variant?: 'card' | 'fullscreen';
  bottomPadding?: number;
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
}: OrderTrackingMapProps) {
  const mapRef = useRef<MapView>(null);
  const readyRef = useRef(false);
  const fullscreen = variant === 'fullscreen';

  const coordinates = useMemo(
    () => [pickup, dropoff, walker].filter((point): point is LatLngPoint => point !== null),
    [pickup, dropoff, walker]
  );

  const followPoints = useMemo(() => {
    if (walker && dropoff) return [walker, dropoff];
    if (dropoff && !walker && fullscreen) return [dropoff];
    return coordinates;
  }, [walker, dropoff, coordinates, fullscreen]);

  const edgePadding = useMemo(
    () => ({
      top: fullscreen ? 72 : 56,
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
    if (!center) return CAMPUS_FALLBACK;
    return {
      latitude: center.latitude,
      longitude: center.longitude,
      latitudeDelta: 0.02,
      longitudeDelta: 0.02,
    };
  }, [followPoints, walker, pickup, dropoff]);

  useEffect(() => {
    if (!readyRef.current) return;
    if (followPoints.length >= 2) {
      mapRef.current?.fitToCoordinates(followPoints, {
        edgePadding,
        animated: true,
      });
      return;
    }
    if (followPoints.length === 1) {
      mapRef.current?.animateToRegion(
        {
          latitude: followPoints[0].latitude,
          longitude: followPoints[0].longitude,
          latitudeDelta: 0.012,
          longitudeDelta: 0.012,
        },
        450
      );
    }
  }, [followPoints, edgePadding]);

  if (Platform.OS === 'web') {
    return (
      <View
        style={[
          fullscreen ? styles.fallbackFull : styles.fallback,
          { backgroundColor: colors.inputBg, borderColor: colors.border },
        ]}
      >
        <Ionicons name="map-outline" size={22} color={colors.muted} />
        <Text style={[styles.fallbackText, { color: colors.muted }]}>
          Live tracking map is available on iOS and Android.
        </Text>
      </View>
    );
  }

  return (
    <View
      style={[
        fullscreen ? styles.wrapFull : styles.wrap,
        !fullscreen && { borderColor: colors.border },
      ]}
    >
      <MapView
        ref={mapRef}
        provider={PROVIDER_DEFAULT}
        style={fullscreen ? styles.mapFull : styles.map}
        initialRegion={initialRegion}
        userInterfaceStyle="light"
        liteMode={false}
        pitchEnabled={false}
        rotateEnabled={false}
        toolbarEnabled={false}
        moveOnMarkerPress={false}
        onMapReady={() => {
          readyRef.current = true;
          if (followPoints.length >= 2) {
            mapRef.current?.fitToCoordinates(followPoints, {
              edgePadding,
              animated: false,
            });
            return;
          }
          if (followPoints.length === 1) {
            mapRef.current?.animateToRegion(
              {
                latitude: followPoints[0].latitude,
                longitude: followPoints[0].longitude,
                latitudeDelta: 0.012,
                longitudeDelta: 0.012,
              },
              0
            );
          }
        }}
      >
        {pickup ? (
          <Marker
            coordinate={pickup}
            title={pickupTitle}
            description="Pickup"
            pinColor={colors.accent}
          />
        ) : null}
        {dropoff ? (
          <Marker
            coordinate={dropoff}
            title={dropoffTitle}
            description="Dropoff"
            pinColor={colors.text}
          />
        ) : null}
        {walker ? (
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
      </MapView>
      {!fullscreen ? (
        <View style={[styles.legend, { backgroundColor: colors.background, borderTopColor: colors.border }]}>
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
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: 1,
  },
  wrapFull: {
    ...StyleSheet.absoluteFill,
  },
  map: {
    width: '100%',
    height: 228,
  },
  mapFull: {
    ...StyleSheet.absoluteFill,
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
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  fallbackFull: {
    ...StyleSheet.absoluteFill,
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
