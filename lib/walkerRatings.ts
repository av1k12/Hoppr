/**
 * Walker ratings: pure, dependency-free rules for the "Rate your Hopper"
 * prompt. The database is the live enforcement point (walker_ratings RLS
 * + UNIQUE(order_id) + stars CHECK + the profile-aggregate trigger), so
 * these helpers mirror those rules for the UI and for unit tests in plain
 * Node — they never grant anything on their own.
 *
 * This module intentionally does NOT import the Supabase client (lib/
 * supabase.ts pulls in expo-secure-store / react-native, which plain
 * `node --test` cannot load). Screens call Supabase directly with the
 * payloads built here.
 */
import type { OrderStatus } from '../types/database.ts';

export const MIN_RATING_STARS = 1;
export const MAX_RATING_STARS = 5;

/** A star count is submittable only as a whole number from 1 to 5. */
export function isValidStars(stars: unknown): stars is number {
  return (
    typeof stars === 'number' &&
    Number.isInteger(stars) &&
    stars >= MIN_RATING_STARS &&
    stars <= MAX_RATING_STARS
  );
}

/**
 * Mean of a walker's stars, rounded to one decimal — the same rounding
 * the refresh_walker_rating() trigger stores on profiles.rating_avg.
 * Null when there are no ratings yet (a walker with no ratings has no
 * average to show, not a 5.0).
 */
export function computeRatingAverage(stars: readonly number[]): number | null {
  const valid = stars.filter(isValidStars);
  if (valid.length === 0) return null;
  const mean = valid.reduce((sum, value) => sum + value, 0) / valid.length;
  return Math.round(mean * 10) / 10;
}

/** One-line summary for a walker's profile, e.g. "4.5 · 12 ratings". */
export function formatRatingSummary(
  ratingAvg: number | null | undefined,
  ratingCount: number | null | undefined
): string {
  const count = typeof ratingCount === 'number' && ratingCount > 0 ? ratingCount : 0;
  if (count === 0) return 'No ratings yet';
  const avg =
    typeof ratingAvg === 'number' && Number.isFinite(ratingAvg) ? ratingAvg : null;
  const avgText = avg === null ? '–' : avg.toFixed(1);
  return `${avgText} · ${count} rating${count === 1 ? '' : 's'}`;
}

/**
 * The "Rate your Hopper" prompt shows only for a delivered order the
 * signed-in requester has not rated yet. Anything else — in transit,
 * cancelled, already rated, or someone else's order — gets no prompt.
 */
export function shouldShowRatingPrompt(input: {
  orderStatus: OrderStatus;
  hasRated: boolean;
  isRequester: boolean;
}): boolean {
  return input.orderStatus === 'delivered' && !input.hasRated && input.isRequester;
}

export interface WalkerRatingInsert {
  order_id: string;
  requester_id: string;
  walker_id: string;
  stars: number;
  comment: string | null;
}

/**
 * Build the walker_ratings row for a submitted rating. Returns null
 * (instead of a row) when the input cannot be a rating — missing ids, a
 * missing walker, or stars outside 1–5 — so the screen can refuse before
 * it ever talks to Supabase. The comment is trimmed and capped at 280
 * characters, matching the review-note field on the order screen.
 */
export function buildWalkerRatingInsert(input: {
  orderId: string;
  requesterId: string;
  walkerId: string | null | undefined;
  stars: number;
  comment: string;
}): WalkerRatingInsert | null {
  const orderId = input.orderId.trim();
  const requesterId = input.requesterId.trim();
  const walkerId = input.walkerId?.trim() ?? '';
  if (!orderId || !requesterId || !walkerId) return null;
  if (!isValidStars(input.stars)) return null;
  return {
    order_id: orderId,
    requester_id: requesterId,
    walker_id: walkerId,
    stars: input.stars,
    comment: input.comment.trim().slice(0, 280) || null,
  };
}

/**
 * True when a Supabase/PostgREST error is the UNIQUE(order_id) violation
 * — a second rating for an order that already has one. The screen uses
 * this to show "already rated" instead of a generic failure.
 */
export function isDuplicateRatingError(error: { code?: string } | null | undefined): boolean {
  return error?.code === '23505';
}
