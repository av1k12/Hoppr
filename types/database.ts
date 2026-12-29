export type OrderStatus =
  /** Created, waiting for the requester's payment to confirm. Not matchable. */
  | 'awaiting_payment'
  | 'pending_match'
  | 'matched'
  | 'picked_up'
  | 'arrived'
  | 'delivered'
  | 'cancelled';

/** Lifecycle of the money attached to an order (integer cents throughout). */
export type PaymentStatus =
  | 'unpaid'
  | 'requires_payment'
  | 'paid'
  | 'failed'
  | 'refunded'
  | 'partially_refunded';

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
  /** True once Stripe reports payouts enabled on the Connect account. */
  stripe_onboarding_complete?: boolean | null;
  rating_avg: number;
  /** Ratings received as a walker; 0 until the first one lands. */
  rating_count?: number | null;
  /** No-show strikes from the stale-order sweeper (matched 10+ min). */
  no_show_strikes?: number | null;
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
  /** Last walker location publish (trigger-maintained on writes). */
  last_location_at?: string | null;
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
  payment_status?: PaymentStatus | null;
  /** Stripe transfer id once the walker has been paid out for this order. */
  stripe_transfer_id?: string | null;
  /** Stripe refund id once a cancelled order has been refunded. */
  stripe_refund_id?: string | null;
  /** Integer cents actually transferred to the walker (base + detour + tip if set). */
  walker_payout_cents?: number | null;
  /** When the PaymentIntent succeeded (set by the Stripe webhook). */
  paid_at?: string | null;
  pickup_photo_url?: string | null;
  dropoff_photo_url?: string | null;
  /** True when the courier photographed an unattended door drop. */
  unattended_dropoff?: boolean | null;
  receipt_photo_url?: string | null;
  matched_at?: string | null;
  /** "Are you still there?" check-in sent by the sweeper (matched, 10+ min, no pickup). */
  matched_checkin_sent_at?: string | null;
  /** Last time the walker answered a matched check-in ("I'm here"). */
  matched_checkin_answered_at?: string | null;
  /** Walker ids who released this order and should not be offered it again. */
  declined_by?: string[] | null;
  rating?: number | null;
  review_comment?: string | null;
  tip_amount?: number | null; // in cents
  /** Client-generated idempotency key for the place-order insert. */
  idempotency_key?: string | null;
  /** Set by trigger when the order transitions to arrived. */
  arrived_at?: string | null;
  /** Last write to the row (trigger-maintained). */
  updated_at?: string | null;
  /** True once any report is filed (order_reports trigger). */
  has_open_report?: boolean | null;
  report_count?: number | null;
  /** Flagged for support review (report, walker failure, sweeper). */
  flagged_for_support?: boolean | null;
  /** Latest support flag reason, e.g. 'walker_cant_complete: ...'. */
  support_flag?: string | null;
  /** One-time 5-minute arrived nudge (sweeper) has been sent. */
  arrived_nudge_sent_at?: string | null;
  /** Sweeper flagged the walker offline (no location update 5+ min). */
  walker_offline_at?: string | null;
  created_at: string;
}

export interface OrderMessage {
  id: string;
  order_id: string;
  sender_id: string;
  body: string;
  created_at: string;
}

/** One requester's rating of the walker who delivered an order. */
export interface WalkerRating {
  id: string;
  order_id: string;
  requester_id: string;
  walker_id: string;
  stars: number;
  comment?: string | null;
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

/** One user blocking another in chat (Apple Guideline 1.2). */
export interface BlockedUser {
  blocker_id: string;
  blocked_id: string;
  created_at: string;
}