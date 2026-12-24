#!/usr/bin/env python3
"""Hoppr scale / load validation against the LIVE project (TEST MODE ONLY).

Drives the app's real paths (PostgREST + Edge Functions + Stripe test
mode) with modest concurrency (8 workers) over a few hundred orders:

  Phase 0  Stripe subset:  create-payment-intent -> confirm with the
           test card (pm_card_visa) -> webhook promotes to pending_match.
           Real test-mode PaymentIntents only; no real charges.
  Phase 1  Order creation: POST /orders as awaiting_payment (the app path).
  Phase 2  Matching RPC:   find_orders_within_detour from a Purdue
           destination, 500 m detour, as every walker.
  Phase 3  Accept race:    two walkers race accept_order on the same
           order at the same instant; exactly one must win, every time.
  Phase 4  Accept load:    walkers claim distinct pending_match orders.
  Phase 5  Status advance: matched -> picked_up -> arrived (REST PATCH)
           -> delivered via complete-delivery with the correct PIN.
  Phase 6  Read load:      walkers list their matched orders.

Reports per operation: attempts, success rate, p50/p95 latency, error
counts + messages, deadlock/failed-transaction counts, and the accept
race outcome per order. Writes a JSON results file next to this script.

Setup / teardown (separate, privileged only for fixture management):
  python3 setup_test_data.py --load [--orders N --requesters N --walkers M]
  export HOPPR_LOADTEST_PASSWORD='...'   # printed once by setup
  python3 load_test.py [--fixture PATH] [--env PATH]
  python3 teardown_test_data.py --fixture /tmp/hoppr-loadtest-fixture.json

No app code is touched and nothing is committed. Test users/orders are
torn down afterwards; test-mode Stripe artifacts are left alone.

NOT tested here (stated plainly): realtime fan-out at scale (no
thousands of simultaneous realtime connections), Stripe webhook
throughput under a burst (Phase 0 pays sequentially-ish, 15 orders),
and the payout transfer (needs a walker to finish Express onboarding
in a browser).
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import statistics
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hoppr_attack as ha  # noqa: E402  (curl transport + sign-in helpers)
from payment_flow import stripe_confirm_pi  # noqa: E402

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DEFAULT_ENV = os.path.join(REPO_ROOT, ".env")
DEFAULT_FIXTURE = "/tmp/hoppr-loadtest-fixture.json"
RESULTS_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                            "load-test-results-20261223.json")

WORKERS = 8
# Purdue campus center; every seeded dropoff is within ~450 m of it.
DEST_LAT, DEST_LNG = 40.4237, -86.9212
DETOUR_M = 500
RACE_ORDERS = 40
ACCEPT_ORDERS = 100
EXTRA_CREATE = 50
MATCH_CALLS_PER_WALKER = 10
READ_CALLS_PER_WALKER = 5


class Stats:
    def __init__(self, name: str):
        self.name = name
        self.lat: list[float] = []
        self.ok = 0
        self.fail = 0
        self.errors: dict[str, int] = {}
        self.deadlocks = 0

    def record(self, seconds: float, ok: bool, err: str = ""):
        self.lat.append(seconds)
        if ok:
            self.ok += 1
        else:
            self.fail += 1
            key = (err or "unknown")[:160]
            self.errors[key] = self.errors.get(key, 0) + 1
            if "deadlock" in key.lower() or "40p01" in key.lower():
                self.deadlocks += 1

    def summary(self) -> dict:
        n = len(self.lat)
        s = sorted(self.lat)
        def pct(p):
            if not n:
                return None
            return round(s[min(n - 1, int(p * n))], 3)
        return {"op": self.name, "attempts": n, "ok": self.ok, "fail": self.fail,
                "success_rate": round(self.ok / n, 4) if n else None,
                "p50_s": pct(0.50), "p95_s": pct(0.95), "max_s": round(s[-1], 3) if n else None,
                "deadlocks": self.deadlocks, "errors": self.errors}


def timed(fn):
    t0 = time.perf_counter()
    try:
        ok, err = fn()
    except Exception as e:  # transport failure etc.
        ok, err = False, f"exception: {type(e).__name__}: {str(e)[:160]}"
    return time.perf_counter() - t0, ok, err


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fixture", default=DEFAULT_FIXTURE)
    ap.add_argument("--env", default=DEFAULT_ENV)
    ap.add_argument("--results", default=RESULTS_PATH)
    args = ap.parse_args()

    env = ha.load_dotenv(args.env)
    base = env["EXPO_PUBLIC_SUPABASE_URL"].rstrip("/")
    anon = env["EXPO_PUBLIC_SUPABASE_ANON_KEY"]
    pubkey = env.get("EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY") or ""
    ha.ANON_KEY = anon
    pw = os.environ.get("HOPPR_LOADTEST_PASSWORD")
    assert pw, "HOPPR_LOADTEST_PASSWORD not set (printed once by setup_test_data.py --load)"
    assert pubkey.startswith("pk_test_") and "your_test_key" not in pubkey, \
        "real pk_test_ publishable key required for the Stripe subset"

    with open(args.fixture) as f:
        fx = json.load(f)
    users = fx["users"]
    orders = fx["orders"]
    requesters = [u for u in users if u["role"] == "requester"]
    walkers = [u for u in users if u["role"] == "walker"]
    by_id = {o["id"]: o for o in orders}
    stripe_ids = set(fx.get("stripe_subset", []))
    pending = [o for o in orders if o["status"] == "pending_match"]
    print(f"fixture: {len(requesters)} requesters, {len(walkers)} walkers, "
          f"{len(orders)} orders ({len(pending)} pending_match, "
          f"{len(stripe_ids)} awaiting_payment for Stripe)", flush=True)

    def sign_in(email):
        s, b = ha.http("POST", f"{base}/auth/v1/token?grant_type=password",
                       anon, anon, {"email": email, "password": pw})
        assert s == 200 and b.get("access_token"), f"sign-in failed for {email}: HTTP {s}"
        return b["access_token"]

    tokens = {u["id"]: sign_in(u["email"]) for u in users}
    rest = f"{base}/rest/v1"
    fn = f"{base}/functions/v1"

    def rc(method, path, token, body=None, extra=None):
        return ha.http(method, f"{rest}{path}", token, anon, body, extra)

    def fc(slug, token, body):
        return ha.http("POST", f"{fn}/{slug}", token, anon, body)

    stats: dict[str, Stats] = {}
    def S(name):
        return stats.setdefault(name, Stats(name))

    t_start = time.perf_counter()
    race_results = []

    # ---- Phase 0: real Stripe payment flow on the subset (3 workers) ----
    st = S("stripe.create_payment_intent")
    st2 = S("stripe.confirm_card")
    st3 = S("stripe.webhook_promote_or_confirm")
    stripe_paid = []

    def pay_one(o):
        req_tok = tokens[o["requester_id"]]
        dt, ok, err = timed(lambda: _pay_intent(o, req_tok))
        st.record(dt, ok, err)
        if not ok:
            return o, False
        dt, ok, err = timed(lambda: _confirm_card(o))
        st2.record(dt, ok, err)
        if not ok:
            return o, False
        dt, ok, err = timed(lambda: _wait_promoted(o, req_tok))
        st3.record(dt, ok, err)
        return o, ok

    def _pay_intent(o, req_tok):
        s, b = fc("create-payment-intent", req_tok, {"order_id": o["id"]})
        if s == 200 and b.get("amount_cents") == 348:
            o["_pi"] = b["payment_intent_id"]
            o["_cs"] = b.get("client_secret", "")
            return True, ""
        return False, f"HTTP {s} {ha.err_text(b)}"

    def _confirm_card(o):
        s, pi = stripe_confirm_pi(pubkey, o["_pi"], o["_cs"])
        if pi.get("status") == "succeeded":
            return True, ""
        return False, f"HTTP {s} status={pi.get('status')} {pi.get('error', {}).get('message', '')[:120]}"

    def _wait_promoted(o, req_tok):
        for _ in range(10):
            time.sleep(2)
            s, b = rc("GET", f"/orders?id=eq.{o['id']}&select=status,payment_status", req_tok)
            if isinstance(b, list) and b and b[0].get("payment_status") == "paid":
                return True, ""
        s, b = fc("confirm-order-payment", req_tok, {"order_id": o["id"]})
        if s == 200 and b.get("status") == "pending_match":
            return True, "via confirm-order-payment (webhook did not land in 20s)"
        return False, f"HTTP {s} {ha.err_text(b)}"

    stripe_orders = [by_id[i] for i in stripe_ids]
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as ex:
        for o, ok in ex.map(pay_one, stripe_orders):
            if ok:
                stripe_paid.append(o)
    print(f"Phase 0 Stripe: {len(stripe_paid)}/{len(stripe_orders)} paid + pending_match", flush=True)

    # ---- Phase 1: order creation load ----
    st = S("order.create_rest")

    def create_one(i):
        req = requesters[i % len(requesters)]
        body = {"requester_id": req["id"], "status": "awaiting_payment",
                "pickup_code": f"{2000 + i}", "restaurant_name": "LoadTest Diner",
                "dropoff_name": "LoadTest Dorm",
                "base_delivery_fee": 249, "detour_fee": 0, "platform_fee": 99,
                "restaurant_lat": DEST_LAT, "restaurant_lng": DEST_LNG,
                "dropoff_lat": DEST_LAT, "dropoff_lng": DEST_LNG}
        def call():
            s, b = rc("POST", "/orders", tokens[req["id"]], body,
                      {"Prefer": "return=representation"})
            if s == 201 and isinstance(b, list) and b:
                return True, ""
            return False, f"HTTP {s} {ha.err_text(b)}"
        dt, ok, err = timed(call)
        st.record(dt, ok, err)
        return ok

    with concurrent.futures.ThreadPoolExecutor(max_workers=WORKERS) as ex:
        list(ex.map(create_one, range(EXTRA_CREATE)))
    print(f"Phase 1 create: {st.ok}/{st.ok + st.fail} ok", flush=True)

    # ---- Phase 2: matching RPC load ----
    st = S("rpc.find_orders_within_detour")

    def match_call(w):
        def call():
            s, b = rc("POST", "/rpc/find_orders_within_detour", tokens[w["id"]],
                      {"p_destination_id": None, "p_detour_meters": DETOUR_M,
                       "p_destination_lat": DEST_LAT, "p_destination_lng": DEST_LNG})
            if s == 200 and isinstance(b, list) and len(b) > 0:
                return True, ""
            if s == 200:
                return False, "empty result (expected orders within detour)"
            return False, f"HTTP {s} {ha.err_text(b)}"
        dt, ok, err = timed(call)
        st.record(dt, ok, err)

    with concurrent.futures.ThreadPoolExecutor(max_workers=WORKERS) as ex:
        futs = [ex.submit(match_call, w)
                for w in walkers for _ in range(MATCH_CALLS_PER_WALKER)]
        for f in concurrent.futures.as_completed(futs):
            f.result()
    print(f"Phase 2 matching RPC: {st.ok}/{st.ok + st.fail} ok", flush=True)

    # ---- Phase 3: accept race (two walkers, same order, same instant) ----
    st = S("rpc.accept_order.race")  # losers are EXPECTED: exactly one
    # winner per race; the loser gets a clean 400. See exit-code note at
    # the end of main(): race "failures" do not fail the run.
    race_pool = pending[:RACE_ORDERS]

    def race_one(o):
        w1, w2 = walkers[0], walkers[1]
        results = {}

        def attempt(w):
            def call():
                s, b = rc("POST", "/rpc/accept_order", tokens[w["id"]], {"p_order_id": o["id"]})
                if s == 200 and isinstance(b, dict) and b.get("status") == "matched":
                    return True, b.get("walker_id", "")
                return False, f"HTTP {s} {ha.err_text(b)}"
            dt, ok, err = timed(call)
            results[w["id"]] = (dt, ok, err)
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
            list(ex.map(attempt, (w1, w2)))
        wins = [wid for wid, (_, ok, _) in results.items() if ok]
        for wid, (dt, ok, err) in results.items():
            st.record(dt, ok, err)
        # Exactly one winner, and the winner must be one of the two racers.
        good = len(wins) == 1 and wins[0] in (w1["id"], w2["id"])
        race_results.append({"order_id": o["id"], "winners": wins, "exactly_one": good})
        return good

    with concurrent.futures.ThreadPoolExecutor(max_workers=WORKERS) as ex:
        list(ex.map(race_one, race_pool))
    bad_races = [r for r in race_results if not r["exactly_one"]]
    print(f"Phase 3 accept race: {len(race_results) - len(bad_races)}/{len(race_results)} "
          f"orders with exactly one winner", flush=True)

    # ---- Phase 4: accept load on distinct orders ----
    st = S("rpc.accept_order")
    accept_pool = pending[RACE_ORDERS:RACE_ORDERS + ACCEPT_ORDERS]
    accepted = []

    def accept_one(idx_o):
        idx, o = idx_o
        w = walkers[idx % len(walkers)]
        def call():
            s, b = rc("POST", "/rpc/accept_order", tokens[w["id"]], {"p_order_id": o["id"]})
            if s == 200 and isinstance(b, dict) and b.get("status") == "matched" \
                    and b.get("walker_id") == w["id"]:
                return True, ""
            return False, f"HTTP {s} {ha.err_text(b)}"
        dt, ok, err = timed(call)
        st.record(dt, ok, err)
        return (o, w, ok)

    with concurrent.futures.ThreadPoolExecutor(max_workers=WORKERS) as ex:
        for o, w, ok in ex.map(accept_one, list(enumerate(accept_pool))):
            if ok:
                accepted.append((o, w))
    print(f"Phase 4 accept: {len(accepted)}/{len(accept_pool)} ok", flush=True)

    # Race winners also need walking to delivery: add them to the pipeline.
    for r in race_results:
        if r["exactly_one"]:
            wid = r["winners"][0]
            w = next(x for x in walkers if x["id"] == wid)
            accepted.append((by_id[r["order_id"]], w))

    # ---- Phase 5: status advances -> deliver ----
    st_pick = S("order.patch.picked_up")
    st_arr = S("order.patch.arrived")
    st_del = S("fn.complete_delivery")

    def advance_one(o_w):
        o, w = o_w
        tok = tokens[w["id"]]
        for nxt, stt in (("picked_up", st_pick), ("arrived", st_arr)):
            def call(nxt=nxt):
                s, b = rc("PATCH", f"/orders?id=eq.{o['id']}", tok, {"status": nxt},
                          {"Prefer": "return=representation"})
                if s == 200 and isinstance(b, list) and b and b[0].get("status") == nxt:
                    return True, ""
                return False, f"HTTP {s} {ha.err_text(b)}"
            dt, ok, err = timed(call)
            stt.record(dt, ok, err)
            if not ok:
                return False
        def deliver():
            s, b = fc("complete-delivery", tok,
                      {"order_id": o["id"], "pickup_code": o["pickup_code"]})
            if s == 200 and b.get("status") == "delivered":
                return True, ""
            return False, f"HTTP {s} {ha.err_text(b)}"
        dt, ok, err = timed(deliver)
        st_del.record(dt, ok, err)
        return ok

    delivered = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=WORKERS) as ex:
        for ok in ex.map(advance_one, accepted):
            delivered += 1 if ok else 0
    print(f"Phase 5 deliver: {delivered}/{len(accepted)} delivered", flush=True)

    # ---- Phase 6: read load ----
    st = S("order.list_matched")

    def read_call(w):
        def call():
            s, b = rc("GET", f"/orders?walker_id=eq.{w['id']}&select=id,status&limit=50",
                      tokens[w["id"]])
            if s == 200 and isinstance(b, list):
                return True, ""
            return False, f"HTTP {s} {ha.err_text(b)}"
        dt, ok, err = timed(call)
        st.record(dt, ok, err)

    with concurrent.futures.ThreadPoolExecutor(max_workers=WORKERS) as ex:
        futs = [ex.submit(read_call, w)
                for w in walkers for _ in range(READ_CALLS_PER_WALKER)]
        for f in concurrent.futures.as_completed(futs):
            f.result()
    print(f"Phase 6 reads: {st.ok}/{st.ok + st.fail} ok", flush=True)

    duration = round(time.perf_counter() - t_start, 1)
    summaries = [s.summary() for s in stats.values()]
    total_attempts = sum(x["attempts"] for x in summaries)
    total_ok = sum(x["ok"] for x in summaries)
    total_deadlocks = sum(x["deadlocks"] for x in summaries)
    report = {
        "volume": {"seeded_orders": len(orders), "extra_created": EXTRA_CREATE,
                   "workers": WORKERS, "duration_s": duration,
                   "stripe_subset": len(stripe_orders), "stripe_paid": len(stripe_paid),
                   "race_orders": len(race_results),
                   "race_exactly_one": len(race_results) - len(bad_races),
                   "accepted": len(accepted), "delivered": delivered},
        "totals": {"attempts": total_attempts, "ok": total_ok,
                   "success_rate": round(total_ok / total_attempts, 4) if total_attempts else None,
                   "deadlocks": total_deadlocks},
        "per_operation": summaries,
        "race_detail": race_results,
        "not_tested": ["realtime fan-out at scale (no thousands of simultaneous "
                       "realtime connections)",
                       "Stripe webhook throughput under a burst (Phase 0 pays "
                       "15 orders at 3-way concurrency)",
                       "walker payout transfer (needs Express onboarding in a browser)"],
    }
    with open(args.results, "w") as f:
        json.dump(report, f, indent=2)

    print(f"\n==== LOAD TEST ({duration}s, {WORKERS} workers) ====")
    for x in summaries:
        print(f"  {x['op']}: {x['ok']}/{x['attempts']} ok "
              f"({x['success_rate'] * 100:.1f}%) p50={x['p50_s']}s p95={x['p95_s']}s "
              f"max={x['max_s']}s deadlocks={x['deadlocks']}")
        for err, n in x["errors"].items():
            print(f"      error x{n}: {err}")
    print(f"  TOTAL: {total_ok}/{total_attempts} ok, deadlocks={total_deadlocks}")
    print(f"  RACE: {len(race_results) - len(bad_races)}/{len(race_results)} orders, exactly one winner")
    print(f"  DELIVERED: {delivered}/{len(accepted)}")
    print(f"  results JSON: {args.results}")
    # The race phase's 40 "failures" are the EXPECTED losers: exactly one
    # walker wins each race, the other gets a clean 400 ("order is not
    # pending_match (current: matched)"). They are not errors, so they
    # must not fail the run; the race verdict is bad_races above.
    bad = [x for x in summaries if x["fail"] and x["op"] != "rpc.accept_order.race"]
    return 1 if (bad or bad_races or delivered != len(accepted)) else 0


if __name__ == "__main__":
    sys.exit(main())
