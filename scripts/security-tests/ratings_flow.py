#!/usr/bin/env python3
"""Hoppr walker-ratings happy path (TEST mode only, live project).

Drives the full order lifecycle with the two test users from the
security-test fixture, then rates the walker through PostgREST exactly
as the app does, and verifies the trigger-maintained aggregates:

  pay (test card 4242) -> webhook paid -> accept via accept_order RPC
  -> picked_up -> arrived -> deliver with correct PIN -> rate (5 stars)
  -> walker's profiles.rating_avg / rating_count update.

Usage:
  HOPPR_TEST_PASSWORD_A='...' HOPPR_TEST_PASSWORD_B='...' \
    python3 ratings_flow.py [--fixture PATH] [--env PATH]

Exit 0 only if every step succeeds. No real money moves anywhere.
Teardown is separate: teardown_test_data.py removes the order, the
rating (via the order's ON DELETE CASCADE), and both test users.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hoppr_attack as ha  # noqa: E402
import payment_flow as pf  # noqa: E402 (stripe_confirm_pi only; main() not run)

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DEFAULT_ENV = os.path.join(REPO_ROOT, ".env")
DEFAULT_FIXTURE = "/tmp/hoppr-sectest-fixture.json"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fixture", default=DEFAULT_FIXTURE)
    ap.add_argument("--env", default=DEFAULT_ENV)
    args = ap.parse_args()

    env = ha.load_dotenv(args.env)
    base = env["EXPO_PUBLIC_SUPABASE_URL"].rstrip("/")
    anon = env["EXPO_PUBLIC_SUPABASE_ANON_KEY"]
    pubkey = env.get("EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY") or ""
    assert pubkey.startswith("pk_test_") and "your_test_key" not in pubkey, \
        "need the real pk_test_ publishable key in .env for the card confirmation"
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

    pin = "9991"
    # -- pay: create order, take a test-card payment, promote to pending_match
    s, b = rc("POST", "/orders", tok_a,
              {"requester_id": user_a["id"], "status": "awaiting_payment",
               "pickup_code": pin, "restaurant_name": "SecTest Diner",
               "dropoff_name": "SecTest Dorm",
               "base_delivery_fee": 249, "detour_fee": 0, "platform_fee": 99},
              {"Prefer": "return=representation"})
    if not (s == 201 and isinstance(b, list) and b):
        step("create awaiting_payment order", False, f"HTTP {s} {ha.err_text(b)}")
        return 1
    oid = b[0]["id"]
    step("create awaiting_payment order", True, f"order {oid}")

    s, b = fc("create-payment-intent", tok_a, {"order_id": oid})
    if not (s == 200 and b.get("amount_cents") == 348):
        step("create-payment-intent (348c)", False, f"HTTP {s} {ha.err_text(b)}")
        return 1
    step("create-payment-intent (348c)", True, f"PI {b['payment_intent_id']}")
    s, pi = pf.stripe_confirm_pi(pubkey, b["payment_intent_id"], b.get("client_secret", ""))
    step("test-card payment succeeds", pi.get("status") == "succeeded",
         f"PI status={pi.get('status')} http={s} err={pi.get('error', {}).get('message', '')[:200]}"
         f" raw={json.dumps(pi)[:300]}")
    if pi.get("status") != "succeeded":
        return 1

    promoted = False
    for _ in range(10):
        time.sleep(2)
        s, b = rc("GET", f"/orders?id=eq.{oid}&select=status,payment_status", tok_a)
        if isinstance(b, list) and b and b[0].get("payment_status") == "paid":
            promoted = True
            break
    if promoted:
        step("webhook marks order paid + pending_match", True,
             f"status={b[0]['status']} payment_status=paid")
    else:
        s, b = fc("confirm-order-payment", tok_a, {"order_id": oid})
        ok = s == 200 and b.get("status") == "pending_match"
        step("confirm-order-payment promotes to pending_match (webhook did not land)",
             ok, f"HTTP {s} {ha.err_text(b)}")
        promoted = ok
    if not promoted:
        return 1

    # -- match -> deliver
    s, b = rc("POST", "/rpc/accept_order", tok_b, {"p_order_id": oid})
    ok = (s == 200 and isinstance(b, dict) and b.get("status") == "matched"
          and b.get("walker_id") == user_b["id"])
    step("walker accepts via accept_order RPC", ok, f"HTTP {s} {ha.err_text(b)}")
    if not ok:
        return 1
    for nxt in ("picked_up", "arrived"):
        s, b = rc("PATCH", f"/orders?id=eq.{oid}", tok_b, {"status": nxt},
                  {"Prefer": "return=representation"})
        ok = s == 200 and isinstance(b, list) and b and b[0].get("status") == nxt
        step(f"walker advances -> {nxt}", ok, f"HTTP {s} {ha.err_text(b)}")
        if not ok:
            return 1
    s, b = fc("complete-delivery", tok_b, {"order_id": oid, "pickup_code": pin})
    ok = s == 200 and b.get("status") == "delivered"
    step("deliver with correct PIN", ok, f"HTTP {s} {ha.err_text(b)}")
    if not ok:
        return 1

    # -- rate: the app's exact call -- direct insert into walker_ratings.
    s, b = rc("POST", "/walker_ratings", tok_a,
              {"order_id": oid, "requester_id": user_a["id"], "walker_id": user_b["id"],
               "stars": 5, "comment": "Fast, friendly drop."},
              {"Prefer": "return=representation"})
    ok = s == 201 and isinstance(b, list) and b and b[0].get("stars") == 5
    step("requester rates the walker (5 stars + comment)", ok,
         f"HTTP {s} {ha.err_text(b)}")
    if not ok:
        return 1

    # -- aggregates: the trigger updates the walker's profile row.
    s, b = rc("GET", f"/profiles?id=eq.{user_b['id']}&select=rating_avg,rating_count", tok_b)
    row = b[0] if isinstance(b, list) and b else {}
    avg, cnt = row.get("rating_avg"), row.get("rating_count")
    ok = s == 200 and cnt == 1 and avg is not None and abs(float(avg) - 5.0) < 0.01
    step("walker profile aggregates update (avg 5.0, count 1)", ok,
         f"rating_avg={avg} rating_count={cnt}")
    s, b = rc("GET", f"/walker_ratings?order_id=eq.{oid}&select=id,stars,comment", tok_a)
    ok = (s == 200 and isinstance(b, list) and len(b) == 1
          and b[0].get("comment") == "Fast, friendly drop.")
    step("requester reads the rating back", ok, f"HTTP {s} {ha.err_text(b)}")

    fails = [r for r in results if not r[1]]
    print(f"\n==== RATINGS FLOW: {len(results) - len(fails)}/{len(results)} steps OK ====")
    for name, ok, detail in fails:
        print(f"  FAILED: {name}: {detail}")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
