#!/usr/bin/env python3
"""Hoppr delivery-edge-case live verification (TEST mode only).

Covers what hoppr_attack.py cannot: real test-card payments at each
refund stage, the sweeper with backdated timestamps (via the privileged
Management API), and the restaurant-problem refund with a real
PaymentIntent. Everything is API-driven (Auth / REST / Edge Functions /
Stripe API with pm_card_visa); no mobile device is involved.

Prereq: setup_test_data.py has run (fixture at /tmp/hoppr-sectest-fixture.json),
and HOPPR_TEST_PASSWORD_A / HOPPR_TEST_PASSWORD_B are exported.
Teardown (teardown_test_data.py) removes every order this script creates:
all orders belong to the fixture requester, so they are deleted with the
fixture. Run hoppr_attack.py first, then this script, then payment_flow.py.

Checks:
  R1  pay 348c -> accept (matched) -> cancel + refund-order:
      expect refunded + stripe_refund_id set.
  R2  pay 348c -> accept -> picked_up -> refund-order:
      expect 409 "can no longer be refunded", money kept.
  R3  pay 348c -> accept -> fail-delivery restaurant_problem:
      expect cancelled + refunded + stripe_refund_id set (real refund).
  S1  matched order with matched_at backdated 11 min -> sweep (JWT path):
      expect no_shows=1, order back in pending_match, walker declined,
      profiles.no_show_strikes=1.
  S2  arrived order with arrived_at backdated 6 min -> sweep:
      expect arrived_nudges=1 and arrived_nudge_sent_at set; a second
      sweep is a no-op (0 nudges).
  S3  picked_up order + walk row with last_location_at backdated 6 min
      -> sweep: expect stale_walkers=1, walker_offline_at set; then
      refund-order as the requester succeeds (stalled-walker exception).
  S0  sweeper auth: no credential -> 401; wrong sweeper key -> 401.
  C0  pg_cron job hoppr-sweep-stale-orders exists and is active.

Exit 0 only if every check passes. No real money moves: test card,
test-mode keys, test accounts.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hoppr_attack as ha  # noqa: E402  (transport + sign-in helpers)
from payment_flow import stripe_confirm_pi  # noqa: E402

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response  # noqa: E402

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DEFAULT_ENV = os.path.join(REPO_ROOT, ".env")
DEFAULT_FIXTURE = "/tmp/hoppr-sectest-fixture.json"
PROJECT_REF = "vtemiouwlmgrmnbbgmcf"


def priv_sql(query: str):
    body = json.dumps({"query": query}).encode()
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{PROJECT_REF}/database/query",
        data=body, headers={"Content-Type": "application/json"}, method="POST")
    add_surrogate_to_request(req, "custom.supabase", allowed_hosts=["api.supabase.com"])
    try:
        return read_json_response(urllib.request.urlopen(req, timeout=60))
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"privileged SQL failed: HTTP {e.code} {e.read().decode()[:500]}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fixture", default=DEFAULT_FIXTURE)
    ap.add_argument("--env", default=DEFAULT_ENV)
    args = ap.parse_args()

    env = ha.load_dotenv(args.env)
    base = env["EXPO_PUBLIC_SUPABASE_URL"].rstrip("/")
    anon = env["EXPO_PUBLIC_SUPABASE_ANON_KEY"]
    pubkey = env.get("EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY") or ""
    ha.ANON_KEY = anon

    with open(args.fixture) as f:
        fx = json.load(f)
    user_a, user_b = fx["user_a"], fx["user_b"]
    pw_a = os.environ["HOPPR_TEST_PASSWORD_A"]
    pw_b = os.environ["HOPPR_TEST_PASSWORD_B"]

    def sign_in(email, pw):
        s, b = ha.http("POST", f"{base}/auth/v1/token?grant_type=password", anon, anon,
                       {"email": email, "password": pw})
        assert s == 200 and b.get("access_token"), f"sign-in failed for {email}: HTTP {s}"
        return b["access_token"]

    tok_a = sign_in(user_a["email"], pw_a)
    tok_b = sign_in(user_b["email"], pw_b)
    rest = f"{base}/rest/v1"
    fn = f"{base}/functions/v1"

    def rc(method, path, token, body=None, extra=None):
        return ha.http(method, f"{rest}{path}", token, anon, body, extra)

    def fc(slug, token, body):
        return ha.http("POST", f"{fn}/{slug}", token, anon, body)

    results = []

    def step(name, ok, detail):
        results.append((name, ok, detail))
        print(f"[{'OK' if ok else 'FAIL'}] {name}  {detail}", flush=True)

    def pay_for_order(tag: str, pin: str):
        """Create an order as A, pay it with the test card, promote to pending_match."""
        s, b = rc("POST", "/orders", tok_a,
                  {"requester_id": user_a["id"], "status": "awaiting_payment",
                   "pickup_code": pin, "restaurant_name": "SecTest Diner",
                   "dropoff_name": "SecTest Dorm",
                   "base_delivery_fee": 249, "detour_fee": 0, "platform_fee": 99},
                  {"Prefer": "return=representation"})
        assert s == 201 and isinstance(b, list) and b, f"order create failed: HTTP {s} {ha.err_text(b)}"
        oid = b[0]["id"]
        s, b = fc("create-payment-intent", tok_a, {"order_id": oid})
        assert s == 200 and b.get("amount_cents") == 348, f"create-payment-intent failed: HTTP {s} {ha.err_text(b)}"
        pi_id = b["payment_intent_id"]
        client_secret = b.get("client_secret")
        s, pi = stripe_confirm_pi(pubkey, pi_id, client_secret)
        assert pi.get("status") == "succeeded", f"test-card confirm failed: {pi}"
        promoted = False
        for _ in range(10):
            time.sleep(2)
            s, b = rc("GET", f"/orders?id=eq.{oid}&select=status,payment_status", tok_a)
            if isinstance(b, list) and b and b[0].get("payment_status") == "paid":
                promoted = True
                break
        if not promoted:
            s, b = fc("confirm-order-payment", tok_a, {"order_id": oid})
            promoted = s == 200 and b.get("status") == "pending_match"
        assert promoted, f"{tag}: order was not promoted to pending_match"
        return oid

    def accept(oid):
        s, b = rc("POST", "/rpc/accept_order", tok_b, {"p_order_id": oid})
        assert s == 200 and b.get("status") == "matched", f"accept failed: HTTP {s} {ha.err_text(b)}"

    def advance(oid, nxt):
        s, b = rc("PATCH", f"/orders?id=eq.{oid}", tok_b, {"status": nxt},
                  {"Prefer": "return=representation"})
        assert s == 200 and isinstance(b, list) and b and b[0].get("status") == nxt, \
            f"advance to {nxt} failed: HTTP {s} {ha.err_text(b)}"

    # ---- S0. sweeper auth ----
    s, b = ha.http("POST", f"{fn}/sweep-stale-orders", anon, anon, {})
    step("S0: sweeper without credential is refused (401)", s == 401, f"HTTP {s} {ha.err_text(b)}")
    s, b = ha.http("POST", f"{fn}/sweep-stale-orders", anon, anon, {},
                   {"x-hoppr-sweeper-key": "wrong-key"})
    step("S0: sweeper with a wrong key is refused (401)", s == 401, f"HTTP {s} {ha.err_text(b)}")

    # ---- C0. pg_cron job exists and is active ----
    jobs = priv_sql("select jobname, schedule, active from cron.job "
                    "where jobname='hoppr-sweep-stale-orders'")
    ok = len(jobs) == 1 and jobs[0]["schedule"] == "*/5 * * * *" and jobs[0]["active"] is True
    step("C0: pg_cron job hoppr-sweep-stale-orders exists, every 5 min, active",
         ok, f"jobs={jobs}")

    # ---- R1. refund at matched ----
    oid1 = pay_for_order("R1", "8801")
    accept(oid1)
    s, b = rc("PATCH", f"/orders?id=eq.{oid1}", tok_a, {"status": "cancelled"},
              {"Prefer": "return=representation"})
    step("R1: requester cancels a matched order", s == 200, f"HTTP {s} {ha.err_text(b)}")
    s, b = fc("refund-order", tok_a, {"order_id": oid1})
    ok = s == 200 and bool(b.get("refund_id")) and b.get("amount_cents") == 348
    step("R1: refund-order at matched refunds in full (348c)",
         ok, f"HTTP {s} refund_id={b.get('refund_id')} amount_cents={b.get('amount_cents')}")
    s, b = rc("GET", f"/orders?id=eq.{oid1}&select=status,payment_status,stripe_refund_id,walker_id", tok_a)
    row = b[0] if isinstance(b, list) and b else {}
    step("R1: order is cancelled + refunded + walker cleared",
         row.get("status") == "cancelled" and row.get("payment_status") == "refunded"
         and bool(row.get("stripe_refund_id")) and row.get("walker_id") is None,
         f"row={row}")

    # ---- R2. no refund at picked_up ----
    oid2 = pay_for_order("R2", "8802")
    accept(oid2)
    advance(oid2, "picked_up")
    s, b = fc("refund-order", tok_a, {"order_id": oid2})
    step("R2: refund-order at picked_up is refused (409)",
         s == 409, f"HTTP {s} {ha.err_text(b)}")
    s, b = rc("GET", f"/orders?id=eq.{oid2}&select=status,payment_status,stripe_refund_id", tok_a)
    row = b[0] if isinstance(b, list) and b else {}
    step("R2: money kept (still picked_up, still paid, no refund id)",
         row.get("status") == "picked_up" and row.get("payment_status") == "paid"
         and not row.get("stripe_refund_id"),
         f"row={row}")

    # ---- R3. restaurant problem with a real PaymentIntent ----
    oid3 = pay_for_order("R3", "8803")
    accept(oid3)
    s, b = fc("fail-delivery", tok_b,
              {"order_id": oid3, "kind": "restaurant_problem", "reason": "Restaurant closed"})
    ok = (s == 200 and isinstance(b, dict) and b.get("status") == "cancelled"
          and b.get("outcome") == "cancelled_and_refunded" and bool(b.get("refund_id")))
    step("R3: fail-delivery restaurant_problem cancels + refunds (real Stripe refund)",
         ok, f"HTTP {s} {ha.err_text(b)}")
    s, b = rc("GET", f"/orders?id=eq.{oid3}&select=status,payment_status,stripe_refund_id", tok_a)
    row = b[0] if isinstance(b, list) and b else {}
    step("R3: order is cancelled + refunded with a Stripe refund id",
         row.get("status") == "cancelled" and row.get("payment_status") == "refunded"
         and bool(row.get("stripe_refund_id")),
         f"row={row}")

    # ---- S1. matched no-show (backdated matched_at) ----
    oid_s1 = pay_for_order("S1", "8804")
    accept(oid_s1)
    priv_sql(f"update public.orders set matched_at = now() - interval '11 minutes' "
             f"where id = '{oid_s1}'")
    s, b = fc("sweep-stale-orders", tok_a, {})
    swept = b.get("swept", {}) if isinstance(b, dict) else {}
    step("S1: sweeper releases a 11-min matched order (no_shows=1)",
         s == 200 and swept.get("no_shows") == 1, f"HTTP {s} swept={swept}")
    s, b = rc("GET", f"/orders?id=eq.{oid_s1}&select=status,walker_id,declined_by", tok_a)
    row = b[0] if isinstance(b, list) and b else {}
    step("S1: order is pending_match, walker cleared + declined",
         row.get("status") == "pending_match" and row.get("walker_id") is None
         and user_b["id"] in (row.get("declined_by") or []),
         f"row={row}")
    strikes = priv_sql(f"select no_show_strikes from public.profiles where id='{user_b['id']}'")
    step("S1: walker has a no-show strike",
         strikes and (strikes[0]["no_show_strikes"] or 0) >= 1,
         f"no_show_strikes={strikes[0]['no_show_strikes'] if strikes else '?'}")

    # ---- S2. arrived nudge (backdated arrived_at), once-only ----
    oid_s2 = pay_for_order("S2", "8805")
    accept(oid_s2)
    advance(oid_s2, "picked_up")
    advance(oid_s2, "arrived")
    priv_sql(f"update public.orders set arrived_at = now() - interval '6 minutes' "
             f"where id = '{oid_s2}'")
    s, b = fc("sweep-stale-orders", tok_a, {})
    swept = b.get("swept", {}) if isinstance(b, dict) else {}
    step("S2: sweeper nudges a 6-min arrived order (arrived_nudges=1)",
         s == 200 and swept.get("arrived_nudges") == 1, f"HTTP {s} swept={swept}")
    s, b = fc("sweep-stale-orders", tok_a, {})
    swept = b.get("swept", {}) if isinstance(b, dict) else {}
    step("S2: second sweep is a no-op for the same order (arrived_nudges=0)",
         s == 200 and swept.get("arrived_nudges") == 0, f"HTTP {s} swept={swept}")
    s, b = rc("GET", f"/orders?id=eq.{oid_s2}&select=arrived_nudge_sent_at", tok_a)
    row = b[0] if isinstance(b, list) and b else {}
    step("S2: arrived_nudge_sent_at is set",
         bool(row.get("arrived_nudge_sent_at")), f"row={row}")

    # ---- S3. stalled walker (backdated last_location_at) + refund exception ----
    oid_s3 = pay_for_order("S3", "8806")
    accept(oid_s3)
    advance(oid_s3, "picked_up")
    priv_sql(
        "insert into public.active_walks (walker_id, origin, current_location, "
        "destination_name, detour_tolerance_meters, expires_at, is_matched, last_location_at) "
        f"values ('{user_b['id']}', "
        "ST_GeogFromText('SRID=4326;POINT(-86.9212 40.4237)'), "
        "ST_GeogFromText('SRID=4326;POINT(-86.9212 40.4237)'), "
        "'SecTest Dorm', 500, now() + interval '15 minutes', true, now() - interval '6 minutes')")
    s, b = fc("sweep-stale-orders", tok_a, {})
    swept = b.get("swept", {}) if isinstance(b, dict) else {}
    # >= 1, not == 1: earlier runs leave other picked_up / arrived test
    # orders with the same walker, and the sweeper correctly flags every
    # order whose walker has not shared a location for 5+ min. The
    # order-specific check below proves THIS order was flagged.
    step("S3: sweeper flags walkers with no location update for 6 min (stale_walkers>=1)",
         s == 200 and (swept.get("stale_walkers") or 0) >= 1, f"HTTP {s} swept={swept}")
    s, b = rc("GET", f"/orders?id=eq.{oid_s3}&select=walker_offline_at", tok_a)
    row = b[0] if isinstance(b, list) and b else {}
    step("S3: walker_offline_at is set", bool(row.get("walker_offline_at")), f"row={row}")
    s, b = rc("PATCH", f"/orders?id=eq.{oid_s3}", tok_a, {"status": "cancelled"},
              {"Prefer": "return=representation"})
    step("S3: requester cancels the stalled picked_up order", s == 200, f"HTTP {s} {ha.err_text(b)}")
    s, b = fc("refund-order", tok_a, {"order_id": oid_s3})
    ok = s == 200 and bool(b.get("refund_id")) and b.get("amount_cents") == 348
    step("S3: stalled-walker cancel refunds in full (348c, exception to the post-pickup rule)",
         ok, f"HTTP {s} refund_id={b.get('refund_id')} amount_cents={b.get('amount_cents')}")

    fails = [r for r in results if not r[1]]
    print(f"\n==== EDGE CASE VERIFY: {len(results) - len(fails)}/{len(results)} steps OK ====")
    for name, ok, detail in fails:
        print(f"  FAILED: {name}: {detail}")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
