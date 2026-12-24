/**
 * Client-side order selection for matching.
 *
 * Pure logic only — no React Native, Supabase, or network access — so it can
 * be unit-tested in plain Node.
 *
 * The actual detour distance is computed server-side by the Postgres RPC
 * `find_orders_within_detour` (spatial math never runs on the client, per
 * project rules). This module covers the client-side half of matching:
 * given the RPC's already-filtered, detour-ordered candidates, pick the
 * first order the walker may still be offered.
 */
import type { Order } from '@/types/database';

/**
 * Pick the first candidate order that is still offerable to this walker:
 * not in the walker's excluded set (already seen / dismissed) and not
 * previously declined by this walker. Returns null when nothing qualifies.
 */
export function selectNextOrderForWalker(
  candidates: readonly Order[],
  excludeIds: readonly string[] = [],
  walkerId?: string | null
): Order | null {
  const excluded = new Set(excludeIds);
  for (const order of candidates) {
    if (excluded.has(order.id)) continue;
    if (walkerId && order.declined_by?.includes(walkerId)) continue;
    return order;
  }
  return null;
}
