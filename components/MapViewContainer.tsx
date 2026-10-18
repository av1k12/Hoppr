import OrderTrackingMap from '@/components/OrderTrackingMap';
import { ThemeColors } from '@/constants/Colors';
import { LatLngPoint } from '@/lib/geo';
import { memo } from 'react';

export type MapViewContainerProps = {
  pickup: LatLngPoint | null;
  dropoff: LatLngPoint | null;
  walker: LatLngPoint | null;
  pickupTitle: string;
  dropoffTitle: string;
  colors: ThemeColors;
  isDark: boolean;
};

function samePoint(a: LatLngPoint | null, b: LatLngPoint | null) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.latitude === b.latitude && a.longitude === b.longitude;
}

function mapPropsEqual(prev: MapViewContainerProps, next: MapViewContainerProps) {
  return (
    samePoint(prev.pickup, next.pickup) &&
    samePoint(prev.dropoff, next.dropoff) &&
    samePoint(prev.walker, next.walker) &&
    prev.pickupTitle === next.pickupTitle &&
    prev.dropoffTitle === next.dropoffTitle &&
    prev.isDark === next.isDark &&
    prev.colors === next.colors
  );
}

const MapViewContainer = memo(function MapViewContainer(props: MapViewContainerProps) {
  return <OrderTrackingMap {...props} />;
}, mapPropsEqual);

export default MapViewContainer;
