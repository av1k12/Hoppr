#!/usr/bin/env python3
"""Hoppr end-to-end payment flow test (TEST mode only, live project).

Drives pay -> match -> deliver -> payout -> refund against the LIVE
Supabase project with the two test users from the security-test fixture.
Everything is API-driven (Auth / REST / Edge Functions / Stripe API with
the PUBLISHABLE test key); no mobile device or PaymentSheet is involved --
see README.md for exactly which steps that covers and which it does not.

Flow:
  PAY1: create order -> create-payment-intent (348c) -> confirm the
    PaymentIntent with Stripe test card 4242 4242 4242 4242 (publishable
    key only) -> webhook or confirm-order-payment promotes it to
    pending_match -> walker accepts -> picked_up -> arrived -> deliver
    with the correct PIN -> payout-walker (expects 409: walker has no
    Connect account yet) -> create-connect-account (creates a test-mode
    Express account; onboarding itself needs a browser and is NOT done here)
  PAY2: same payment path, then refund-order as a stranger (403) and as
    the requester (200, order cancelled + refunded); refund on the
    delivered PAY1 must fail with 409 (delivered is not refundable).

Usage:
  HOPPR_TEST_PASSWORD_A='...' HOPPR_TEST_PASSWORD_B='...' \
    python3 payment_flow.py [--fixture PATH] [--env PATH]

Exit 0 only if pay, match, deliver and refund all succeed end to end.
A real payout transfer is NOT verified by this script: it needs the
walker to finish Stripe Express onboarding in a browser first.
No real money moves anywhere: test card, test-mode keys, test accounts.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hoppr_attack as ha  # noqa: E402  (transport + sign-in helpers; main() not run on import)

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DEFAULT_ENV = os.path.join(REPO_ROOT, ".env")
DEFAULT_FIXTURE = "/tmp/hoppr-sectest-fixture.json"

TEST_CARD = {"number": "4242424242424242", "exp_month": "12", "exp_year": "2028", "cvc": "123"}


def stripe_confirm_pi(pubkey: str, pi_id: str, client_secret: str) -> tuple[int, dict]:
    """Confirm a PaymentIntent with Stripe's pre-tokenized test card.

    Uses payment_method=pm_card_visa (Stripe's test payment method token),
    NOT raw card numbers: Stripe rejects raw card data sent with a
    publishable key outside its client SDKs ("integration surface is
    unsupported for publishable key tokenization"). pm_card_visa is the
    same 4242 test card, already tokenized, and is confirmable with the
    publishable key + client_secret.
    """
    import subprocess
    import urllib.parse
    form = {
        "client_secret": client_secret,
        "payment_method": "pm_card_visa",
    }
    data = urllib.parse.urlencode(form).encode()
    cmd = ["curl", "-s", "-S", "--max-time", "40", "-X", "POST",
           f"https://api.stripe.com/v1/payment_intents/{pi_id}/confirm",
           "-u", f"{pubkey}:", "--data-binary", "@-", "-w", "\n%{http_code}"]
    p = subprocess.run(cmd, input=data, capture_output=True, timeout=60)
    out = p.stdout
    raw, _, code = out.rpartition(b"\n")
    try:
        return int(code.decode()), json.loads(raw or b"{}")
    except ValueError:
        return 0, {"curl_error": p.stderr.decode(errors="replace")[:300], "raw": out[:300].decode(errors="replace")}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fixture", default=DEFAULT_FIXTURE)
    ap.add_argument("--env", default=DEFAULT_ENV)
    args = ap.parse_args()

    env = ha.load_dotenv(args.env)
    base = env["EXPO_PUBLIC_SUPABASE_URL"].rstrip("/")
    anon = env["EXPO_PUBLIC_SUPABASE_ANON_KEY"]
    pubkey = env.get("EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY") or ""
    # The repo .env may still hold the placeholder pk_test_your_test_key_here.
    # The app itself refuses that key (isStripeConfigured() / SafeStripeProvider),
    # so no payment can be taken until the real pk_test_ is put in .env.
    # With a placeholder we run the DEGRADED path: verify everything that does
    # not need a client-side card confirmation, and mark the rest BLOCKED.
    degraded = not (pubkey.startswith("pk_test_") and "your_test_key" not in pubkey
                    and "placeholder" not in pubkey and len(pubkey) > 24)
    if degraded:
        print("BLOCKED: EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY in .env is a placeholder "
              f"({pubkey[:24]}...). Running DEGRADED verification only -- no card "
              "confirmation, refund, or payout transfer is possible until the real "
              "pk_test_ is set. The app itself also disables payments with this key.",
              flush=True)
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
        print(f"  {tag}: order {oid} created (awaiting_payment)", flush=True)

        s, b = fc("create-payment-intent", tok_a, {"order_id": oid})
        assert s == 200 and b.get("amount_cents") == 348, f"create-payment-intent failed: HTTP {s} {ha.err_text(b)}"
        pi_id = b["payment_intent_id"]
        client_secret = b.get("client_secret", "")
        assert client_secret, "create-payment-intent did not return a client_secret"
        print(f"  {tag}: PaymentIntent {pi_id} amount_cents=348", flush=True)

        s, pi = stripe_confirm_pi(pubkey, pi_id, client_secret)
        pistatus = pi.get("status")
        print(f"  {tag}: Stripe confirm -> HTTP {s} status={pistatus} "
              f"charge={pi.get('latest_charge')}", flush=True)
        step(f"{tag}: test-card payment succeeds", pistatus == "succeeded",
             f"PI {pi_id} status={pistatus} err={pi.get('error', {}).get('message', '')[:120]}")
        if pistatus != "succeeded":
            return oid, False

        # Webhook path first: poll for the webhook to mark it paid.
        promoted_by = None
        for _ in range(10):
            time.sleep(2)
            s, b = rc("GET", f"/orders?id=eq.{oid}&select=status,payment_status", tok_a)
            if isinstance(b, list) and b and b[0].get("payment_status") == "paid":
                promoted_by = "stripe-webhook"
                break
        if promoted_by:
            step(f"{tag}: webhook marks order paid + pending_match", True,
                 f"status={b[0]['status']} payment_status=paid (observed within ~20s)")
        else:
            s, b = fc("confirm-order-payment", tok_a, {"order_id": oid})
            ok = s == 200 and b.get("status") == "pending_match"
            step(f"{tag}: confirm-order-payment promotes unpaid->pending_match (webhook did not land)",
                 ok, f"HTTP {s} {ha.err_text(b)}")
            promoted_by = "confirm-order-payment" if ok else None
        return oid, bool(promoted_by)

    # ---- DEGRADED path (placeholder publishable key): guards only ----
    if degraded:
        s, b = rc("POST", "/orders", tok_a,
                  {"requester_id": user_a["id"], "status": "awaiting_payment",
                   "pickup_code": "7777", "restaurant_name": "SecTest Diner",
                   "dropoff_name": "SecTest Dorm",
                   "base_delivery_fee": 249, "detour_fee": 0, "platform_fee": 99},
                  {"Prefer": "return=representation"})
        oid1 = b[0]["id"] if isinstance(b, list) and b else None
        step("DEGRADED: create awaiting_payment order", s == 201, f"HTTP {s} order={oid1}")
        s, b = fc("create-payment-intent", tok_a, {"order_id": oid1})
        pi1 = b.get("payment_intent_id") if isinstance(b, dict) else None
        step("DEGRADED: create-payment-intent issues a real test-mode PI for 348c",
             s == 200 and b.get("amount_cents") == 348,
             f"HTTP {s} pi={pi1} amount_cents={b.get('amount_cents') if isinstance(b, dict) else '?'}")
        s, b = fc("confirm-order-payment", tok_a, {"order_id": oid1})
        step("DEGRADED: confirm-order-payment refuses an unconfirmed PI (409, requires_payment_method)",
             s == 409 and "requires_payment_method" in str(b),
             f"HTTP {s} {ha.err_text(b)}")
        s, b = fc("refund-order", tok_a, {"order_id": oid1})
        step("DEGRADED: refund-order on an unpaid order is refused (409)",
             s == 409, f"HTTP {s} {ha.err_text(b)}")
        # payout guard on the fixture's delivered (seeded paid) order, walker B, no Connect account.
        arrived_id = fx["orders"]["arrived"]["id"]
        s, b = fc("payout-walker", tok_b, {"order_id": arrived_id})
        step("DEGRADED: payout-walker on a delivered order without a Connect account is refused (409)",
             s == 409, f"HTTP {s} {ha.err_text(b)}")
        s, b = fc("create-connect-account", tok_b, {})
        # The app calls this with body {} (app/profile.tsx), so the function uses its
        # campusdelivery:// default return/refresh URLs -- which Stripe's account_links
        # API rejects, hence the 502 below. The Express account IS created first.
        step("DEGRADED: create-connect-account with the app's call (body {}, deep-link defaults)",
             s == 200 and bool(b.get("account_id")), f"HTTP {s} {ha.err_text(b)} "
             "(502 here = walkers cannot open payout setup from the app)")
        s, b = fc("create-connect-account", tok_b,
                  {"return_url": "https://example.com/connect/return",
                   "refresh_url": "https://example.com/connect/refresh"})
        ok = s == 200 and bool(b.get("account_id")) and bool(b.get("onboarding_url"))
        step("DEGRADED-PROBE: same call with https return/refresh URLs succeeds",
             ok, f"HTTP {s} account_id={b.get('account_id')} "
                 f"onboarding_url={'present' if b.get('onboarding_url') else 'absent'} "
                 "-- isolates the 502 to the campusdelivery:// default URLs")
        if ok:
            print("  [info] Connect account created, but payouts stay disabled until the walker completes "
                  "Stripe's hosted onboarding in a browser -- the transfer itself is unverified.", flush=True)
        print("\nBLOCKED (needs the real pk_test_ in .env): card confirmation, webhook paid-marking, "
              "match->deliver of a paid order, refund of a paid order, payout transfer.", flush=True)
        fails = [r for r in results if not r[1]]
        print(f"\n==== PAYMENT FLOW (DEGRADED): {len(results) - len(fails)}/{len(results)} steps OK ====")
        for name, ok, detail in fails:
            print(f"  FAILED: {name}: {detail}")
        return 1 if fails else 0

    # ---- PAY1: full happy path ----
    oid1, ok1 = pay_for_order("PAY1", "7777")
    if ok1:
        # Accept goes through the SECURITY DEFINER accept_order RPC -- the
        # same path the app uses (lib/matching.ts acceptPendingOrder). A
        # direct REST update cannot claim a pending order: RLS requires the
        # caller to already be a party, so the PATCH returns 200 with 0 rows.
        s, b = rc("POST", "/rpc/accept_order", tok_b, {"p_order_id": oid1})
        ok = (s == 200 and isinstance(b, dict) and b.get("status") == "matched"
              and b.get("walker_id") == user_b["id"])
        step("PAY1: walker accepts via accept_order RPC (pending_match -> matched)", ok,
             f"HTTP {s} {ha.err_text(b)}")
        for nxt in ("picked_up", "arrived"):
            s, b = rc("PATCH", f"/orders?id=eq.{oid1}", tok_b, {"status": nxt},
                      {"Prefer": "return=representation"})
            ok = s == 200 and isinstance(b, list) and b and b[0].get("status") == nxt
            step(f"PAY1: walker advances -> {nxt}", ok, f"HTTP {s} {ha.err_text(b)}")
            if not ok:
                break
        s, b = fc("complete-delivery", tok_b, {"order_id": oid1, "pickup_code": "7777"})
        ok = s == 200 and b.get("status") == "delivered"
        step("PAY1: deliver with correct PIN", ok, f"HTTP {s} {ha.err_text(b)}")

        s, b = fc("payout-walker", tok_b, {"order_id": oid1})
        step("PAY1: payout-walker without a Connect account is refused cleanly (409)",
             s == 409, f"HTTP {s} {ha.err_text(b)}")
        s, b = fc("create-connect-account", tok_b, {})
        ok = s == 200 and bool(b.get("account_id"))
        step("PAY1: create-connect-account creates a test-mode Express account",
             ok, f"HTTP {s} account_id={b.get('account_id')} onboarding_complete={b.get('onboarding_complete')} "
                 f"onboarding_url={'present' if b.get('onboarding_url') else 'absent'}")
        if ok:
            print("  [info] walker Connect account exists but payouts are NOT enabled until the walker "
                  "completes Stripe's hosted onboarding in a browser -- the actual transfer is unverified.",
                  flush=True)

    # ---- PAY2: refund path ----
    oid2, ok2 = pay_for_order("PAY2", "8888")
    if ok2:
        s, b = fc("refund-order", tok_b, {"order_id": oid2})
        step("PAY2: refund-order as stranger is refused (403)", s == 403, f"HTTP {s} {ha.err_text(b)}")
        s, b = fc("refund-order", tok_a, {"order_id": oid2})
        ok = s == 200 and bool(b.get("refund_id")) and b.get("amount_cents") == 348
        step("PAY2: refund-order as requester refunds in full", ok,
             f"HTTP {s} refund_id={b.get('refund_id')} amount_cents={b.get('amount_cents')}")
        s, b = rc("GET", f"/orders?id=eq.{oid2}&select=status,payment_status,stripe_refund_id", tok_a)
        if isinstance(b, list) and b:
            step("PAY2: order is cancelled + payment_status=refunded after refund",
                 b[0].get("status") == "cancelled" and b[0].get("payment_status") == "refunded",
                 f"status={b[0].get('status')} payment_status={b[0].get('payment_status')}")
        s, b = fc("refund-order", tok_a, {"order_id": oid2})
        step("PAY2: second refund is idempotent (already_refunded)",
             s == 200 and b.get("already_refunded") is True, f"HTTP {s} {ha.err_text(b)}")
    if ok1:
        s, b = fc("refund-order", tok_a, {"order_id": oid1})
        step("PAY1: refund-order on a DELIVERED order is refused (409)",
             s == 409, f"HTTP {s} {ha.err_text(b)}")

    fails = [r for r in results if not r[1]]
    print(f"\n==== PAYMENT FLOW: {len(results) - len(fails)}/{len(results)} steps OK ====")
    for name, ok, detail in fails:
        print(f"  FAILED: {name}: {detail}")
    print("NOTE: all steps above were API-driven (REST/Edge/Stripe API with the test publishable key),")
    print("not the mobile app / PaymentSheet. The walker payout TRANSFER itself is unverified:")
    print("it needs Stripe Express onboarding completed in a browser first.")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
