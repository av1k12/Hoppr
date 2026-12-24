-- 20261223190000_orders_merge_update_policy.sql
--
-- Fix: walkers could not accept pending orders at all (core flow broken).
-- The accept path is a direct REST update by a non-party walker
-- (lib/matching.ts acceptPendingOrder): PATCH orders setting
-- status='matched', walker_id=<self>, matched_at=now where
-- status='pending_match'. Live, that PATCH returned 200 with 0 rows.
-- The cause was the interaction of the two UPDATE policies on
-- public.orders (orders_update_party + orders_update_accept_pending):
-- empirically the effective scan filter required the caller to already
-- be a party, so a non-party walker could never claim. Replacing both
-- with a single policy removes any cross-policy combination.
--
-- The WITH CHECK deliberately has NO `status = 'pending_match'` arm:
-- no client-side direct UPDATE needs it. Release goes through the
-- release-order Edge Function as service_role (bypasses RLS), and every
-- other direct update (accept, picked_up, arrived, photo URLs, rating,
-- cancel) keeps the caller as requester_id or walker_id on the new row.
-- Omitting the arm also closes a hole the old pair had: a stranger could
-- mutate updatable columns (rating, review_comment, dropoff_photo_url,
-- declined_by) on any pending order. payment_status is additionally
-- protected by the column grant (authenticated has SELECT only).
--
-- Preserved behavior:
--   * accept: old row pending_match (USING) -> new row matched with
--     walker_id = auth.uid() (CHECK).
--   * party updates: old and new rows keep requester_id / walker_id.
--   * the status-transition trigger still enforces the state machine and
--     the actor rules on top of this policy.

drop policy if exists orders_update_party on public.orders;
drop policy if exists orders_update_accept_pending on public.orders;

create policy orders_update_merged
  on public.orders for update to authenticated
  using (
    requester_id = auth.uid()
    or walker_id = auth.uid()
    or status = 'pending_match'
  )
  with check (
    requester_id = auth.uid()
    or walker_id = auth.uid()
    or (status = 'matched' and walker_id = auth.uid())
  );
