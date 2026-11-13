import OrderTrackingMap, { type MapTravelMode } from '@/components/OrderTrackingMap';
import { ThemeColors } from '@/constants/Colors';
import { LatLngPoint } from '@/lib/geo';
import { OrderStatus } from '@/types/database';
import { memo } from 'react';

export type MapViewContainerProps = {
  pickup: LatLngPoint | null;
  dropoff: LatLngPoint | null;
  walker: LatLngPoint | null;
  pickupTitle: string;
  dropoffTitle: string;
  colors: ThemeColors;
  isDark?: boolean;
  variant?: 'card' | 'fullscreen';
  bottomPadding?: number;
  courierPins?: boolean;
  courierOrderStatus?: OrderStatus | null;
  travelMode?: MapTravelMode | null;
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
    prev.colors === next.colors &&
    prev.variant === next.variant &&
    prev.bottomPadding === next.bottomPadding &&
    prev.courierPins === next.courierPins &&
    prev.courierOrderStatus === next.courierOrderStatus &&
    prev.travelMode === next.travelMode
  );
}

const MapViewContainer = memo(function MapViewContainer(props: MapViewContainerProps) {
  return <OrderTrackingMap {...props} />;
}, mapPropsEqual);

export default MapViewContainer;
