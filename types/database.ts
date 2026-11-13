export type OrderStatus =
  | 'pending_match'
  | 'matched'
  | 'picked_up'
  | 'arrived'
  | 'delivered'
  | 'cancelled';

export interface Profile {
  id: string;
  email: string;
  full_name: string;
  is_verified: boolean;
  student_id_verified?: boolean | null;
  campus_email?: string | null;
  default_dorm_id?: string | null;
  notifications_enabled?: boolean | null;
  push_token?: string | null;
  stripe_account_id?: string | null;
  rating_avg: number;
  created_at: string;
}

export interface CampusNode {
  id: string;
  name: string;
  location: {
    type: 'Point';
    coordinates: [number, number]; // [longitude, latitude]
  };
}

export interface Restaurant {
  id: string;
  name: string;
  location: {
    type: 'Point';
    coordinates: [number, number]; // [longitude, latitude]
  };
  is_active: boolean;
}

export interface ActiveWalk {
  id: string;
  walker_id: string;
  origin: {
    type: 'Point';
    coordinates: [number, number];
  };
  current_location?: {
    type: 'Point';
    coordinates: [number, number];
  } | null;
  destination_node_id?: string | null;
  destination_name?: string | null;
  destination_place_id?: string | null;
  destination_lat?: number | null;
  destination_lng?: number | null;
  detour_tolerance_meters: number;
  /** walking, or bicycling for bike and electric scooter. */
  travel_mode?: 'walking' | 'bicycling' | null;
  expires_at: string;
  is_matched: boolean;
  created_at: string;
}

export interface Order {
  id: string;
  requester_id: string;
  walker_id?: string | null;
  restaurant_id?: string | null;
  dropoff_node_id?: string | null;
  restaurant_name?: string | null;
  restaurant_place_id?: string | null;
  restaurant_lat?: number | null;
  restaurant_lng?: number | null;
  dropoff_name?: string | null;
  dropoff_place_id?: string | null;
  dropoff_lat?: number | null;
  dropoff_lng?: number | null;
  pickup_code: string;
  pickup_name?: string | null;
  dropoff_instructions?: string | null;
  status: OrderStatus;
  base_delivery_fee: number; // in cents
  detour_fee: number; // in cents
  platform_fee: number; // in cents
  stripe_payment_intent_id?: string | null;
  pickup_photo_url?: string | null;
  dropoff_photo_url?: string | null;
  /** True when the courier photographed an unattended door drop. */
  unattended_dropoff?: boolean | null;
  receipt_photo_url?: string | null;
  matched_at?: string | null;
  /** Walker ids who released this order and should not be offered it again. */
  declined_by?: string[] | null;
  rating?: number | null;
  review_comment?: string | null;
  tip_amount?: number | null; // in cents
  created_at: string;
}

export interface OrderMessage {
  id: string;
  order_id: string;
  sender_id: string;
  body: string;
  created_at: string;
}

export interface OrderReport {
  id: string;
  order_id: string;
  reporter_id: string;
  reason: string;
  details?: string | null;
  created_at: string;
}