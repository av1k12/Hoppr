#!/usr/bin/env python3
"""Set up the Hoppr hostile-client test fixture on the LIVE project.

Creates exactly two test users via the normal Auth API signup path
(passwords from env vars, or generated + printed -- never written to disk),
then seeds victim orders + one order message via the privileged Management
API database endpoint (setup only -- the attack script itself never uses
this path). Writes a fixture JSON (user ids + order ids, NO passwords).

Usage:
  HOPPR_TEST_PASSWORD_A='...' HOPPR_TEST_PASSWORD_B='...' \
    python3 setup_test_data.py [--fixture PATH] [--env PATH]
  # without env passwords, two random ones are generated and PRINTED once;
  # export them before running hoppr_attack.py.

Prereq: /opt/muse/skills/custom-connector-setup/bin/dynamic_credentials.py
(the Supabase Management API surrogate helper) must be importable.
"""
from __future__ import annotations

import argparse
import json
import os
import secrets
import sys
import urllib.error
import urllib.request

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DEFAULT_ENV = os.path.join(REPO_ROOT, ".env")
DEFAULT_FIXTURE = "/tmp/hoppr-sectest-fixture.json"
PROJECT_REF = "vtemiouwlmgrmnbbgmcf"

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response  # noqa: E402


def load_dotenv(path: str) -> dict:
    env = {}
    with open(path) as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    return env


def rest(method, url, apikey, token, body=None):
    # curl, not urllib: urllib hits persistent RemoteDisconnected resets
    # against this Supabase host in this environment.
    import subprocess
    cmd = ["curl", "-s", "-S", "--max-time", "40", "-X", method, url,
           "-H", f"apikey: {apikey}", "-H", f"Authorization: Bearer {token}",
           "-H", "Content-Type: application/json", "-w", "\n%{http_code}"]
    data = json.dumps(body).encode() if body is not None else None
    if data is not None:
        cmd += ["--data-binary", "@-"]
    for _ in range(3):
        p = subprocess.run(cmd, input=data, capture_output=True, timeout=60)
        if p.returncode == 0 and p.stdout:
            out = p.stdout
            raw, _, code = out.rpartition(b"\n")
            return int(code.decode()), json.loads(raw or b"{}")
    raise RuntimeError(f"signup request failed: curl rc={p.returncode} {p.stderr.decode(errors='replace')[:200]}")


def priv_sql(query: str):
    """One privileged statement via the Management API (setup only)."""
    body = json.dumps({"query": query}).encode()
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{PROJECT_REF}/database/query",
        data=body, headers={"Content-Type": "application/json"}, method="POST")
    add_surrogate_to_request(req, "custom.supabase", allowed_hosts=["api.supabase.com"])
    try:
        return read_json_response(urllib.request.urlopen(req, timeout=60))
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"privileged SQL failed: HTTP {e.code} {e.read().decode()[:500]}")


def load_mode(args) -> int:
    """Create a LOAD fixture: N requesters + M walkers + K orders.

    Users sign up through the normal Auth API with ONE shared generated
    password (printed once; export as HOPPR_LOADTEST_PASSWORD before
    running load_test.py). Orders are created through the app's own REST
    path as awaiting_payment, then all but --stripe-subset are promoted
    to pending_match with the exact UPDATE the Stripe webhook performs
    (payment_status='paid', status='pending_match') -- the same
    promotion the app's paid orders get, never a direct insert past the
    guard trigger. The --stripe-subset orders stay awaiting_payment so
    load_test.py can pay them through the real test-card flow.
    Coordinates jitter around Purdue's campus center so the matching
    RPC returns them within a 500 m detour.
    """
    import concurrent.futures
    import random

    env = load_dotenv(args.env)
    base = (env.get("EXPO_PUBLIC_SUPABASE_URL") or "").rstrip("/")
    anon = env.get("EXPO_PUBLIC_SUPABASE_ANON_KEY") or ""
    assert base and anon, "need SUPABASE_URL + anon key from .env"

    pw = os.environ.get("HOPPR_LOADTEST_PASSWORD") or ("LoadTest-" + secrets.token_hex(8))
    generated = "HOPPR_LOADTEST_PASSWORD" not in os.environ

    users = []
    tokens = {}
    for role, n in (("requester", args.requesters), ("walker", args.walkers)):
        for i in range(n):
            email = f"hoppr-loadtest-{role}-{i}@example.com"
            s, b = rest("POST", f"{base}/auth/v1/signup", anon, anon,
                        {"email": email, "password": pw})
            if s == 422 and b.get("error_code") == "user_already_exists":
                print(f"user {email} already exists -- tear down the old load fixture first")
                return 1
            assert s == 200 and b.get("user", {}).get("id"), f"signup {email} failed: HTTP {s} {b}"
            assert b.get("access_token"), f"signup {email} issued no session"
            users.append({"id": b["user"]["id"], "email": email, "role": role})
            tokens[b["user"]["id"]] = b["access_token"]
            print(f"user {role}-{i}: {b['user']['id']}", flush=True)

    rows = priv_sql(
        "select count(*) as n from public.profiles where id in ("
        + ",".join(f"'{u['id']}'" for u in users) + ")")
    assert rows[0]["n"] == len(users), f"expected {len(users)} auto-created profiles, got {rows}"

    requesters = [u for u in users if u["role"] == "requester"]
    rng = random.Random(20261223)
    # Purdue campus center; jitter keeps every dropoff within ~450 m.
    lat0, lng0 = 40.4237, -86.9212

    # Create orders through the app's own REST path, with
    # Prefer: return=representation, via the same curl transport.
    import subprocess

    def create_order_rep(i: int):
        req = requesters[i % len(requesters)]
        dlat = rng.uniform(-0.0035, 0.0035)
        dlng = rng.uniform(-0.0040, 0.0040)
        rlat = rng.uniform(-0.0035, 0.0035)
        rlng = rng.uniform(-0.0040, 0.0040)
        body = {"requester_id": req["id"], "status": "awaiting_payment",
                "pickup_code": f"{1000 + i}", "restaurant_name": "LoadTest Diner",
                "dropoff_name": "LoadTest Dorm",
                "base_delivery_fee": 249, "detour_fee": 0, "platform_fee": 99,
                "restaurant_lat": lat0 + rlat, "restaurant_lng": lng0 + rlng,
                "dropoff_lat": lat0 + dlat, "dropoff_lng": lng0 + dlng}
        data = json.dumps(body).encode()
        cmd = ["curl", "-s", "-S", "--max-time", "40", "-X", "POST",
               f"{base}/rest/v1/orders",
               "-H", f"apikey: {anon}", "-H", f"Authorization: Bearer {tokens[req['id']]}",
               "-H", "Content-Type: application/json",
               "-H", "Prefer: return=representation",
               "--data-binary", "@-", "-w", "\n%{http_code}"]
        for _ in range(3):
            p = subprocess.run(cmd, input=data, capture_output=True, timeout=60)
            if p.returncode == 0 and p.stdout:
                raw, _, code = p.stdout.rpartition(b"\n")
                try:
                    return i, int(code.decode()), json.loads(raw or b"{}")
                except ValueError:
                    continue
        raise RuntimeError(f"order create {i} failed: curl rc={p.returncode}")

    orders = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        futs = [ex.submit(create_order_rep, i) for i in range(args.orders)]
        for f in concurrent.futures.as_completed(futs):
            i, s, b = f.result()
            assert s == 201 and isinstance(b, list) and b, f"order create {i} failed: HTTP {s} {b}"
            orders.append({"id": b[0]["id"], "requester_id": b[0]["requester_id"],
                           "pickup_code": b[0]["pickup_code"], "status": "awaiting_payment"})
    orders.sort(key=lambda o: o["pickup_code"])
    print(f"created {len(orders)} awaiting_payment orders via REST", flush=True)

    stripe_subset = orders[-args.stripe_subset:] if args.stripe_subset else []
    promotable = orders[:-args.stripe_subset] if args.stripe_subset else orders
    if promotable:
        ids_sql = ",".join(f"'{o['id']}'" for o in promotable)
        # Exactly the webhook's promotion (stripe-webhook/index.ts):
        # payment_status='paid' + awaiting_payment -> pending_match.
        rows = priv_sql(
            "update public.orders set payment_status='paid', status='pending_match' "
            f"where id in ({ids_sql}) and status='awaiting_payment' returning id")
        assert len(rows) == len(promotable), f"promoted {len(rows)}/{len(promotable)}"
        for o in promotable:
            o["status"] = "pending_match"
    print(f"promoted {len(promotable)} orders to pending_match (webhook-equivalent UPDATE); "
          f"{len(stripe_subset)} left awaiting_payment for the real Stripe flow", flush=True)

    fixture = {"users": users, "orders": orders,
               "stripe_subset": [o["id"] for o in stripe_subset]}
    with open(args.load_fixture, "w") as f:
        json.dump(fixture, f, indent=2)
    print(f"load fixture written to {args.load_fixture}")
    if generated:
        print("GENERATED LOAD PASSWORD (export before running load_test.py):")
        print(f"  HOPPR_LOADTEST_PASSWORD='{pw}'")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fixture", default=DEFAULT_FIXTURE)
    ap.add_argument("--env", default=DEFAULT_ENV)
    ap.add_argument("--load", action="store_true",
                    help="create a load-test fixture instead of the 2-user attack fixture")
    ap.add_argument("--requesters", type=int, default=3)
    ap.add_argument("--walkers", type=int, default=8)
    ap.add_argument("--orders", type=int, default=300)
    ap.add_argument("--stripe-subset", type=int, default=15,
                    help="orders left awaiting_payment for the real Stripe flow")
    ap.add_argument("--load-fixture", default="/tmp/hoppr-loadtest-fixture.json")
    args = ap.parse_args()

    if args.load:
        return load_mode(args)

    env = load_dotenv(args.env)
    base = (env.get("EXPO_PUBLIC_SUPABASE_URL") or "").rstrip("/")
    anon = env.get("EXPO_PUBLIC_SUPABASE_ANON_KEY") or ""
    assert base and anon, "need SUPABASE_URL + anon key from .env"

    pw_a = os.environ.get("HOPPR_TEST_PASSWORD_A") or ("SecTest-" + secrets.token_hex(8))
    pw_b = os.environ.get("HOPPR_TEST_PASSWORD_B") or ("SecTest-" + secrets.token_hex(8))
    generated = "HOPPR_TEST_PASSWORD_A" not in os.environ or "HOPPR_TEST_PASSWORD_B" not in os.environ

    users = {}
    for label, email, pw in [
        ("A", "hoppr-sectest-requester@example.com", pw_a),
        ("B", "hoppr-sectest-stranger@example.com", pw_b),
    ]:
        s, b = rest("POST", f"{base}/auth/v1/signup", anon, anon, {"email": email, "password": pw})
        if s == 422 and b.get("error_code") == "user_already_exists":
            print(f"user {label} {email} already exists -- delete it first (teardown) or reuse its password")
            return 1
        assert s == 200 and b.get("user", {}).get("id"), f"signup {label} failed: HTTP {s} {b}"
        users[label] = {"id": b["user"]["id"], "email": email}
        print(f"user {label}: {users[label]['id']} (session issued: {bool(b.get('access_token'))})")

    a, b_id = users["A"]["id"], users["B"]["id"]
    # Profiles are auto-created on signup; make sure they exist.
    rows = priv_sql(
        "select id from public.profiles where id in "
        f"('{a}', '{b_id}')"
    )
    assert len(rows) == 2, f"expected 2 auto-created profiles, got {rows}"

    seed = (
        "insert into public.orders (requester_id, walker_id, pickup_code, status,"
        " base_delivery_fee, detour_fee, platform_fee, restaurant_name, dropoff_name, payment_status) values "
        f"('{a}', null, '1111', 'pending_match', 249, 0, 99, 'SecTest Diner', 'SecTest Dorm', 'unpaid'),"
        f"('{a}', '{b_id}', '2222', 'matched', 249, 0, 99, 'SecTest Diner', 'SecTest Dorm', 'paid'),"
        f"('{a}', '{b_id}', '2223', 'matched', 249, 0, 99, 'SecTest Diner', 'SecTest Dorm', 'paid'),"
        f"('{a}', '{b_id}', '3333', 'arrived', 249, 0, 99, 'SecTest Diner', 'SecTest Dorm', 'paid'),"
        f"('{a}', '{b_id}', '4444', 'arrived', 249, 0, 99, 'SecTest Diner', 'SecTest Dorm', 'paid'),"
        f"('{a}', null, '5555', 'awaiting_payment', 249, 0, 99, 'SecTest Diner', 'SecTest Dorm', 'unpaid'),"
        f"('{a}', null, '6666', 'pending_match', 249, 0, 99, 'SecTest Diner', 'SecTest Dorm', 'unpaid'),"
        # Edge-case regression seeds (section 13 of hoppr_attack.py):
        # delivered (tip guards + payout-after-tip), cancelled (tip/rating
        # guards), picked_up (tip/rating/dropoff guards + cant_complete),
        # matched (restaurant_problem), arrived (PIN lockout + reset).
        f"('{a}', '{b_id}', '7777', 'delivered', 249, 0, 99, 'SecTest Diner', 'SecTest Dorm', 'paid'),"
        f"('{a}', null, '7778', 'cancelled', 249, 0, 99, 'SecTest Diner', 'SecTest Dorm', 'refunded'),"
        f"('{a}', '{b_id}', '7779', 'picked_up', 249, 0, 99, 'SecTest Diner', 'SecTest Dorm', 'paid'),"
        f"('{a}', '{b_id}', '7780', 'matched', 249, 0, 99, 'SecTest Diner', 'SecTest Dorm', 'paid'),"
        f"('{a}', '{b_id}', '7781', 'arrived', 249, 0, 99, 'SecTest Diner', 'SecTest Dorm', 'paid')"
        " returning id, status, pickup_code"
    )
    rows = priv_sql(seed)
    assert len(rows) == 12, f"expected 12 seed orders, got {rows}"
    by_code = {r["pickup_code"]: r["id"] for r in rows}
    orders = {
        "pending": {"id": by_code["1111"], "status": "pending_match", "pickup_code": "1111"},
        "matched": {"id": by_code["2222"], "status": "matched", "pickup_code": "2222"},
        "matched2": {"id": by_code["2223"], "status": "matched", "pickup_code": "2223"},
        "arrived": {"id": by_code["3333"], "status": "arrived", "pickup_code": "3333"},
        "lock": {"id": by_code["4444"], "status": "arrived", "pickup_code": "4444"},
        "awaiting": {"id": by_code["5555"], "status": "awaiting_payment", "pickup_code": "5555"},
        "pending2": {"id": by_code["6666"], "status": "pending_match", "pickup_code": "6666"},
        "delivered": {"id": by_code["7777"], "status": "delivered", "pickup_code": "7777"},
        "cancelled": {"id": by_code["7778"], "status": "cancelled", "pickup_code": "7778"},
        "pickedup": {"id": by_code["7779"], "status": "picked_up", "pickup_code": "7779"},
        "matched3": {"id": by_code["7780"], "status": "matched", "pickup_code": "7780"},
        "arrived2": {"id": by_code["7781"], "status": "arrived", "pickup_code": "7781"},
    }
    priv_sql(
        "insert into public.order_messages (order_id, sender_id, content) values "
        f"('{orders['pending']['id']}', '{a}', 'SecTest message from requester')"
    )
    fixture = {"user_a": users["A"], "user_b": users["B"], "orders": orders}
    with open(args.fixture, "w") as f:
        json.dump(fixture, f, indent=2)
    print(f"fixture written to {args.fixture}")
    if generated:
        print("GENERATED PASSWORDS (export before running hoppr_attack.py):")
        print(f"  HOPPR_TEST_PASSWORD_A='{pw_a}'")
        print(f"  HOPPR_TEST_PASSWORD_B='{pw_b}'")
    return 0


if __name__ == "__main__":
    sys.exit(main())
