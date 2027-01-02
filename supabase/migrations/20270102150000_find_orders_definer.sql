-- find_orders_within_detour is the walker discovery query: it lists
-- pending_match orders near the walker's destination. A walker is not yet
-- a party to those orders, so the orders_select_party RLS policy
-- (requester_id = auth.uid() OR walker_id = auth.uid()) hides every row
-- when the function runs as SECURITY INVOKER — the list came back empty
-- for every real walker, and the privileged-endpoint checks used to verify
-- it bypass RLS, so the breakage was invisible until a phone test.
-- SECURITY DEFINER lets the function read pending orders on the caller's
-- behalf; it still returns only pending_match orders within the detour
-- tolerance. auth.uid() still reflects the caller, so the per-user
-- rate-limit guard inside is unaffected.
alter function public.find_orders_within_detour(uuid, double precision, double precision, double precision)
  security definer;
