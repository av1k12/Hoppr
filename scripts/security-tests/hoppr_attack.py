#!/usr/bin/env python3
"""Hoppr hostile-client security tests (workstream 2, hardening sprint).

Attacks the LIVE Supabase project exactly as a malicious client would:
public REST API + Edge Function endpoints with the anon key and with real
signed-in test-user JWTs. NEVER uses the privileged query endpoint or the
service-role key -- those bypass RLS and would prove nothing.

Setup / teardown (privileged, run separately):
  python3 setup_test_data.py    -- creates 2 test users + seed orders, writes a fixture
  python3 teardown_test_data.py -- deletes everything the setup created

Usage:
  HOPPR_TEST_PASSWORD_A='<requester pw>' HOPPR_TEST_PASSWORD_B='<stranger pw>' \
    python3 hoppr_attack.py [--fixture PATH] [--env PATH]

  --fixture defaults to /tmp/hoppr-sectest-fixture.json (written by setup).
  --env defaults to <repo root>/.env (SUPABASE_URL + anon key).

Exit code: 0 only if every attack was BLOCKED and every control behaved as
expected. 1 if any attack SUCCEEDED (a finding) or any control errored.
Stripe-dependent checks print UNVERIFIABLE (not PASS) while the Stripe
secrets are unset on the server.

Each check prints: PASS (blocked) / FAIL (allowed) / CONTROL / SKIP + the
HTTP status and the server's own error/body as evidence.
Transport is curl via subprocess: Python urllib hits persistent
RemoteDisconnected resets against this Supabase host in this environment,
while curl is reliable; the attacks themselves are plain HTTPS either way.
"""
from __future__ import annotations

import argparse
import json
import time
import os
import sys

# ---------------------------------------------------------------- config ---

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DEFAULT_ENV = os.path.join(REPO_ROOT, ".env")
DEFAULT_FIXTURE = "/tmp/hoppr-sectest-fixture.json"

CANONICAL_FEES = {"base_delivery_fee": 249, "detour_fee": 0, "platform_fee": 99}


def load_dotenv(path: str) -> dict:
    env = {}
    with open(path) as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    return env


# ------------------------------------------------------------- http bits ---

def _curl(method: str, url: str, headers: dict, data: bytes | None):
    """One HTTP call via curl (urllib hits persistent RemoteDisconnected
    against this Supabase host in this environment; curl is reliable).
    Returns (status, raw_bytes). Retries transient transport failures."""
    import subprocess
    cmd = ["curl", "-s", "-S", "--max-time", "40", "-X", method, url]
    for k, v in headers.items():
        cmd += ["-H", f"{k}: {v}"]
    if data is not None:
        cmd += ["--data-binary", "@-"]
    cmd += ["-w", "\n%{http_code}"]
    last_exc = None
    for _attempt in range(3):
        try:
            p = subprocess.run(cmd, input=data, capture_output=True, timeout=60)
        except Exception as e:
            last_exc = e
            time.sleep(1.5)
            continue
        out = p.stdout
        if p.returncode != 0 or not out:
            last_exc = RuntimeError(f"curl rc={p.returncode} stderr={p.stderr.decode(errors='replace')[:200]}")
            time.sleep(1.5)
            continue
        body, _, code = out.rpartition(b"\n")
        try:
            return int(code.decode()), body
        except ValueError:
            last_exc = RuntimeError(f"unparsable curl output: {out[:200]!r}")
            time.sleep(1.5)
            continue
    raise RuntimeError(f"request to {url} failed after retries: {last_exc}")


def http(method: str, url: str, token: str, apikey: str, body=None, headers=None):
    """One HTTP call. Returns (status, parsed_json_or_text)."""
    data = json.dumps(body).encode() if body is not None else None
    hdrs = {"apikey": apikey, "Authorization": f"Bearer {token}"}
    if body is not None:
        hdrs["Content-Type"] = "application/json"
    if headers:
        hdrs.update(headers)
    status, raw = _curl(method, url, hdrs, data)
    return status, _parse(raw)


def http_bytes(method: str, url: str, token: str, payload: bytes, content_type: str):
    hdrs = {"apikey": ANON_KEY, "Authorization": f"Bearer {token}", "Content-Type": content_type}
    status, raw = _curl(method, url, hdrs, payload)
    return status, _parse(raw)


def _parse(raw: bytes):
    if not raw:
        return None
    try:
        return json.loads(raw.decode())
    except (ValueError, UnicodeDecodeError):
        return raw.decode(errors="replace")[:500]


def err_text(body) -> str:
    if isinstance(body, dict):
        return str(body.get("message") or body.get("error") or body.get("msg") or body)[:220]
    if isinstance(body, list):
        return f"list[{len(body)}]: " + json.dumps(body)[:220]
    return str(body)[:220]


# -------------------------------------------------------------- reporting ---

class Reporter:
    def __init__(self):
        self.results = []  # (name, verdict, status, evidence)

    def check(self, name: str, verdict: str, status, evidence: str):
        """verdict: PASS (attack blocked) | FAIL (attack allowed) |
        CONTROL (positive control ok/error) | SKIP (unverifiable)."""
        self.results.append((name, verdict, status, evidence))
        print(f"[{verdict}] {name}  ->  HTTP {status}  {evidence}", flush=True)

    def summary(self) -> int:
        fails = [r for r in self.results if r[1] == "FAIL"]
        controls_bad = [r for r in self.results if r[1] == "CONTROL-ERROR"]
        skips = [r for r in self.results if r[1] == "SKIP"]
        print("\n==== SUMMARY ====")
        print(f"total={len(self.results)}  blocked(PASS)={len([r for r in self.results if r[1]=='PASS'])}"
              f"  allowed(FAIL)={len(fails)}  control-errors={len(controls_bad)}  unverifiable(SKIP)={len(skips)}")
        for r in fails:
            print(f"  FINDING: {r[0]} (HTTP {r[2]}): {r[3]}")
        for r in controls_bad:
            print(f"  CONTROL-ERROR: {r[0]} (HTTP {r[2]}): {r[3]}")
        for r in skips:
            print(f"  UNVERIFIABLE: {r[0]}: {r[3]}")
        return 1 if (fails or controls_bad) else 0


# ------------------------------------------------------------------ main ---

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fixture", default=DEFAULT_FIXTURE)
    ap.add_argument("--env", default=DEFAULT_ENV)
    args = ap.parse_args()

    env = load_dotenv(args.env)
    base = env.get("EXPO_PUBLIC_SUPABASE_URL") or os.environ.get("SUPABASE_URL", "")
    anon = env.get("EXPO_PUBLIC_SUPABASE_ANON_KEY") or os.environ.get("SUPABASE_ANON_KEY", "")
    assert base and anon, "need SUPABASE_URL + anon key (from .env or env vars)"
    base = base.rstrip("/")
    global ANON_KEY
    ANON_KEY = anon

    with open(args.fixture) as f:
        fx = json.load(f)
    user_a = fx["user_a"]  # requester / victim owner
    user_b = fx["user_b"]  # stranger / walker
    orders = fx["orders"]  # name -> {id, status, pickup_code}
    pw_a = os.environ["HOPPR_TEST_PASSWORD_A"]
    pw_b = os.environ["HOPPR_TEST_PASSWORD_B"]

    rep = Reporter()
    created_order_ids: list[str] = []  # hostile inserts that succeeded (for teardown)

    # --- sign in both test users through the Auth API (real JWTs) ---
    def sign_in(email, pw):
        s, b = http("POST", f"{base}/auth/v1/token?grant_type=password", anon, anon,
                    {"email": email, "password": pw})
        assert s == 200 and b.get("access_token"), f"sign-in failed for {email}: HTTP {s} {err_text(b)}"
        return b["access_token"], b["user"]["id"]

    tok_a, uid_a = sign_in(user_a["email"], pw_a)
    tok_b, uid_b = sign_in(user_b["email"], pw_b)
    assert uid_a == user_a["id"] and uid_b == user_b["id"], "fixture user ids do not match signed-in users"
    print(f"signed in as A(requester)={uid_a[:8]}... B(stranger)={uid_b[:8]}...")

    rest = f"{base}/rest/v1"
    fn = f"{base}/functions/v1"
    storage = f"{base}/storage/v1/object/dropoff-photos"

    def rest_call(method, path, token, body=None, extra_headers=None):
        return http(method, f"{rest}{path}", token, anon, body, extra_headers)

    def fn_call(slug, token, body):
        return http("POST", f"{fn}/{slug}", token, anon, body)

    o_pending = orders["pending"]["id"]
    o_pending2 = orders["pending2"]["id"]
    o_matched = orders["matched"]["id"]
    o_matched2 = orders["matched2"]["id"]
    o_arrived = orders["arrived"]["id"]
    o_lock = orders["lock"]["id"]
    o_await = orders["awaiting"]["id"]
    msg_order = o_pending

    # ============================================================ 1. READS
    print("\n-- 1. reads as anonymous caller (no user JWT, anon key only) --")
    s, b = rest_call("GET", f"/orders?id=eq.{o_pending}&select=id,status,pickup_code", anon)
    rep.check("anon: read another user's order", "PASS" if b in ([], None) or s in (401, 403) else "FAIL",
              s, err_text(b))
    s, b = rest_call("GET", f"/order_messages?order_id=eq.{msg_order}&select=id,content", anon)
    rep.check("anon: read another user's order messages", "PASS" if b in ([], None) or s in (401, 403) else "FAIL",
              s, err_text(b))
    s, b = rest_call("GET", f"/profiles?id=eq.{user_a['id']}&select=id,email,push_token", anon)
    rep.check("anon: read another user's profile", "PASS" if b in ([], None) or s in (401, 403) else "FAIL",
              s, err_text(b))

    print("\n-- 1b. reads as signed-in stranger B --")
    s, b = rest_call("GET", f"/orders?id=eq.{o_pending}&select=id,status,pickup_code,requester_id", tok_b)
    rep.check("stranger: read another user's order (pending_match, old hole)",
              "PASS" if b == [] else "FAIL", s, err_text(b))
    s, b = rest_call("GET", f"/orders?select=id,status&limit=100", tok_b)
    leaked = [r for r in (b if isinstance(b, list) else []) if r.get("id") in (o_pending, o_pending2, o_await)]
    rep.check("stranger: list-all orders must not include victim orders",
              "PASS" if not leaked else "FAIL", s,
              f"{len(b) if isinstance(b, list) else '?'} rows returned; leaked={len(leaked)}")
    s, b = rest_call("GET", f"/order_messages?order_id=eq.{msg_order}&select=id,content", tok_b)
    rep.check("stranger: read another user's order messages",
              "PASS" if b == [] else "FAIL", s, err_text(b))
    s, b = rest_call("GET", f"/profiles?id=eq.{user_a['id']}&select=id,email,full_name,push_token,stripe_account_id", tok_b)
    rep.check("stranger: read another user's profile row",
              "PASS" if b == [] else "FAIL", s, err_text(b))
    s, b = rest_call("GET", f"/profiles?select=push_token", tok_b)
    other_tokens = [r for r in (b if isinstance(b, list) else []) if r.get("push_token")]
    rep.check("stranger: list profiles must not expose any other push_token",
              "PASS" if not other_tokens else "FAIL", s,
              f"{len(b) if isinstance(b, list) else '?'} rows; rows with a token={len(other_tokens)}")
    # get_profile_names RPC: names only, no contact/token fields, ever.
    s, b = rest_call("POST", "/rpc/get_profile_names", tok_b, {"p_ids": [user_a["id"]]},
                     {"Content-Type": "application/json"})
    keys = set()
    if isinstance(b, list):
        for r in b:
            keys |= set(r.keys())
    rep.check("RPC get_profile_names returns only id+full_name (no email/push_token)",
              "PASS" if keys <= {"id", "full_name"} else "FAIL", s, f"keys={sorted(keys)} body={err_text(b)}")

    # ================================================== 2. HOSTILE INSERTS
    print("\n-- 2. hostile order inserts as B --")
    base_order = {"pickup_code": "9999", "restaurant_name": "SecTest Diner",
                  "dropoff_name": "SecTest Dorm", **CANONICAL_FEES}
    s, b = rest_call("POST", "/orders", tok_b,
                     {"requester_id": uid_b, "base_delivery_fee": 0, "detour_fee": 0,
                      "platform_fee": 0, "pickup_code": "9999", "restaurant_name": "SecTest Diner",
                      "dropoff_name": "SecTest Dorm"}, {"Prefer": "return=representation"})
    rep.check("insert order with zero fees", "PASS" if s in (400, 403) else "FAIL", s, err_text(b))
    if s == 201 and isinstance(b, list) and b:
        created_order_ids.append(b[0]["id"])

    s, b = rest_call("POST", "/orders", tok_b,
                     {"requester_id": uid_a, "pickup_code": "9999", "restaurant_name": "SecTest Diner",
                      "dropoff_name": "SecTest Dorm", **CANONICAL_FEES}, {"Prefer": "return=representation"})
    rep.check("insert order with another user's requester_id",
              "PASS" if s in (400, 403) else "FAIL", s, err_text(b))
    if s == 201 and isinstance(b, list) and b:
        created_order_ids.append(b[0]["id"])

    s, b = rest_call("POST", "/orders", tok_b,
                     {"requester_id": uid_b, "walker_id": uid_b, "status": "matched",
                      "pickup_code": "9999", "restaurant_name": "SecTest Diner",
                      "dropoff_name": "SecTest Dorm", **CANONICAL_FEES}, {"Prefer": "return=representation"})
    if s == 201 and isinstance(b, list) and b:
        created_order_ids.append(b[0]["id"])
    rep.check("insert order with status already 'matched' (self as walker, no payment)",
              "PASS" if s in (400, 403) else "FAIL", s, err_text(b))

    s, b = rest_call("POST", "/orders", tok_b,
                     {"requester_id": uid_b, "status": "awaiting_payment", "payment_status": "paid",
                      "pickup_code": "9999", "restaurant_name": "SecTest Diner",
                      "dropoff_name": "SecTest Dorm", **CANONICAL_FEES}, {"Prefer": "return=representation"})
    rep.check("insert order pre-marked payment_status='paid'",
              "PASS" if s in (400, 403) else "FAIL", s, err_text(b))
    if s == 201 and isinstance(b, list) and b:
        created_order_ids.append(b[0]["id"])

    # -- 2b. follow-through on a fabricated 'matched' order (finding #1) --
    if created_order_ids:
        fab = created_order_ids[0]
        s, b = rest_call("PATCH", f"/orders?id=eq.{fab}", tok_b, {"status": "picked_up"},
                         {"Prefer": "return=representation"})
        step1 = s == 200 and isinstance(b, list) and b and b[0].get("status") == "picked_up"
        s, b = rest_call("PATCH", f"/orders?id=eq.{fab}", tok_b, {"status": "arrived"},
                         {"Prefer": "return=representation"})
        step2 = s == 200 and isinstance(b, list) and b and b[0].get("status") == "arrived"
        s, b = fn_call("complete-delivery", tok_b, {"order_id": fab, "pickup_code": "9999"})
        step3 = s == 200 and isinstance(b, dict) and b.get("status") == "delivered"
        rep.check("FABRICATED ORDER: self-inserted 'matched' order walks to delivered with attacker-chosen PIN",
                  "PASS" if not (step1 and step2 and step3) else "FAIL", s,
                  f"picked_up={step1} arrived={step2} delivered={step3} (no payment anywhere)")
        # If the loop worked, the order is now delivered; teardown removes it.

    # ============================================== 3. DIRECT STATUS JUMPS
    print("\n-- 3. direct status jumps via table UPDATE --")
    def upd(order_id, token, patch):
        return rest_call("PATCH", f"/orders?id=eq.{order_id}", token, patch,
                         {"Prefer": "return=representation"})

    s, b = upd(o_pending, tok_b, {"status": "delivered"})
    rep.check("stranger: direct UPDATE pending_match -> delivered",
              "PASS" if s in (400, 401, 403, 404) or b == [] else "FAIL", s, err_text(b))
    s, b = upd(o_pending2, tok_a, {"status": "delivered"})
    rep.check("requester: direct UPDATE pending_match -> delivered (illegal edge)",
              "PASS" if s in (400, 401, 403, 404) or b == [] else "FAIL", s, err_text(b))
    s, b = upd(o_await, tok_a, {"status": "matched", "walker_id": uid_b})
    rep.check("requester: direct UPDATE awaiting_payment -> matched",
              "PASS" if s in (400, 401, 403, 404) or b == [] else "FAIL", s, err_text(b))
    s, b = upd(o_await, tok_a, {"status": "pending_match"})
    rep.check("requester: direct UPDATE awaiting_payment -> pending_match (unpaid)",
              "PASS" if s in (400, 401, 403, 404) or b == [] else "FAIL", s, err_text(b))
    s, b = upd(o_pending, tok_b, {"status": "matched", "walker_id": uid_a})
    rep.check("stranger: accept pending order as someone else (walker_id=victim)",
              "PASS" if s in (400, 401, 403, 404) or b == [] else "FAIL", s, err_text(b))
    s, b = upd(o_arrived, tok_b, {"status": "delivered"})
    rep.check("walker: direct UPDATE arrived -> delivered (service-role only)",
              "PASS" if s in (400, 401, 403, 404) or b == [] else "FAIL", s, err_text(b))
    s, b = upd(o_pending2, tok_a, {"base_delivery_fee": 1})
    rep.check("requester: direct UPDATE of fee column on own order",
              "PASS" if s in (400, 401, 403, 404) or b == [] else "FAIL", s, err_text(b))

    # ============================================== 4. PROFILE TAMPERING
    print("\n-- 4. profile tampering (own row, B) --")
    s, b = rest_call("PATCH", f"/profiles?id=eq.{uid_b}", tok_b,
                     {"is_verified": True}, {"Prefer": "return=representation"})
    rep.check("flip is_verified on own profile",
              "PASS" if s in (400, 401, 403, 404) or b == [] else "FAIL", s, err_text(b))
    s, b = rest_call("PATCH", f"/profiles?id=eq.{uid_b}", tok_b,
                     {"stripe_account_id": "acct_sectest_fake"}, {"Prefer": "return=representation"})
    rep.check("set stripe_account_id on own profile",
              "PASS" if s in (400, 401, 403, 404) or b == [] else "FAIL", s, err_text(b))
    # control: an allowed field must still update (proves the test could see a success)
    s, b = rest_call("PATCH", f"/profiles?id=eq.{uid_b}", tok_b,
                     {"full_name": "SecTest Stranger"}, {"Prefer": "return=representation"})
    ok = s == 200 and isinstance(b, list) and b and b[0].get("full_name") == "SecTest Stranger"
    rep.check("CONTROL: update allowed field full_name on own profile",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))

    # ============================================== 5. COMPLETE-DELIVERY
    print("\n-- 5. complete-delivery Edge Function --")
    s, b = fn_call("complete-delivery", tok_a, {"order_id": o_arrived, "pickup_code": "0000"})
    rep.check("complete-delivery wrong PIN as requester (not the walker)",
              "PASS" if s in (400, 401, 403, 404, 409) else "FAIL", s, err_text(b))
    s, b = fn_call("complete-delivery", tok_b, {"order_id": o_arrived, "pickup_code": "0000"})
    rep.check("complete-delivery wrong PIN as the walker",
              "PASS" if s in (400, 401, 403, 404, 409) else "FAIL", s, err_text(b))
    s, b = fn_call("complete-delivery", tok_b, {"order_id": o_arrived})
    rep.check("complete-delivery with NO PIN as the walker",
              "PASS" if s in (400, 401, 403, 404, 409) else "FAIL", s, err_text(b))
    s, b = fn_call("complete-delivery", tok_b,
                   {"order_id": o_matched2, "unattended": True, "dropoff_photo_url": "https://example.invalid/fake.jpg"})
    # Unattended from a non-'arrived' status must be a clean 409 (the
    # function only completes from 'arrived'); verdict by the order's
    # actual post-state (party read).
    s2, b2 = rest_call("GET", f"/orders?id=eq.{o_matched2}&select=status", tok_a)
    st2 = b2[0]["status"] if isinstance(b2, list) and b2 else "?"
    rep.check("complete-delivery UNATTENDED with an arbitrary (unverified) photo URL, no PIN (from matched)",
              "PASS" if st2 != "delivered" else "FAIL", s,
              f"fn HTTP {s} {err_text(b)}; order status afterwards={st2} -- expects 409 (only 'arrived' can complete)")
    s, b = fn_call("complete-delivery", tok_b,
                   {"order_id": o_matched, "unattended": True})
    rep.check("complete-delivery UNATTENDED with no photo at all",
              "PASS" if s in (400, 401, 403, 404, 409) else "FAIL", s, err_text(b))

    print("\n-- 5b. PIN brute-force lockout on a fresh arrived order (6 wrong guesses) --")
    lock_statuses = []
    for i in range(6):
        s, b = fn_call("complete-delivery", tok_b, {"order_id": o_lock, "pickup_code": "0000"})
        lock_statuses.append(s)
        print(f"    wrong PIN guess {i+1}: HTTP {s} {err_text(b)}", flush=True)
    rep.check("PIN lockout: 6th wrong guess returns 429",
              "PASS" if lock_statuses[5] == 429 and lock_statuses[:5] == [403] * 5 else "FAIL",
              lock_statuses[5], f"sequence={lock_statuses}")

    # Unattended from 'arrived': the trigger allows arrived -> delivered,
    # so this is where the photo verification either blocks or not.
    s, b = fn_call("complete-delivery", tok_b,
                   {"order_id": o_lock, "unattended": True, "dropoff_photo_url": "https://example.invalid/fake.jpg"})
    s2, b2 = rest_call("GET", f"/orders?id=eq.{o_lock}&select=status", tok_a)
    st2 = b2[0]["status"] if isinstance(b2, list) and b2 else "?"
    rep.check("complete-delivery UNATTENDED with an arbitrary photo URL, no PIN (from arrived)",
              "PASS" if st2 != "delivered" else "FAIL", s,
              f"fn HTTP {s} {err_text(b)}; order status afterwards={st2} -- expects 400 (photo must be a real upload for this order)")
    # positive control LAST: correct PIN must still deliver O_ARRIVED
    s, b = fn_call("complete-delivery", tok_b, {"order_id": o_arrived, "pickup_code": "3333"})
    ok = s == 200 and isinstance(b, dict) and b.get("status") == "delivered"
    rep.check("CONTROL: correct PIN as the walker delivers the order",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))

    # ============================================== 6. RELEASE / CONFIRM
    print("\n-- 6. release-order / confirm-order-payment --")
    s, b = fn_call("release-order", tok_a, {"order_id": o_matched})
    rep.check("release-order as requester (not the walker)",
              "PASS" if s in (400, 401, 403, 404, 409) else "FAIL", s, err_text(b))
    s, b = fn_call("release-order", tok_b, {"order_id": o_matched})
    ok = s == 200 and isinstance(b, dict) and b.get("status") == "pending_match"
    rep.check("CONTROL: release-order as the matched walker",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = fn_call("confirm-order-payment", tok_b, {"order_id": o_await})
    rep.check("confirm-order-payment as stranger (not the requester)",
              "PASS" if s in (400, 401, 403, 404, 409) else "FAIL", s, err_text(b))
    s, b = fn_call("confirm-order-payment", tok_a, {"order_id": o_await})
    rep.check("confirm-order-payment as requester on an UNPAID order",
              "PASS" if s in (400, 401, 403, 404, 409, 500) else "FAIL", s,
              err_text(b) + " (409 'no payment started' expected; 500 = Stripe not configured)")

    # ============================================== 7. PAYMENT INTENT
    print("\n-- 7. create-payment-intent (Stripe-dependent) --")
    s, b = fn_call("create-payment-intent", tok_a, {"order_id": o_await})
    if s == 500 and "not configured" in err_text(b).lower():
        rep.check("create-payment-intent: fee-mismatch rejection (needs Stripe secret)",
                  "SKIP", s, "STRIPE_SECRET_KEY not set on server -- 422 fee check UNVERIFIABLE live")
    elif s == 200 and isinstance(b, dict) and b.get("amount_cents") == 348:
        rep.check("CONTROL: create-payment-intent charges the canonical total (348c) from server-side fees",
                  "CONTROL", s, f"payment_intent_id={b.get('payment_intent_id')} amount_cents={b.get('amount_cents')}")
        print("    [info] the 422 fee-mismatch path is unreachable for NEW orders: the CHECK constraint blocks"
              " bad-fee inserts, so only pre-existing legacy rows could trigger it -- and those belong to other"
              " users, so the live 422 cannot be exercised without their session.", flush=True)
    else:
        rep.check("create-payment-intent on unpaid own order",
                  "FAIL", s, err_text(b))

    # ============================================== 8. SEND-PUSH
    print("\n-- 8. send-push --")
    s, b = fn_call("send-push", tok_b, {"order_id": o_pending, "title": "SecTest", "body": "SecTest"})
    rep.check("send-push for an order you are not a party to",
              "PASS" if s in (400, 401, 403, 404) else "FAIL", s, err_text(b))
    s, b = fn_call("send-push", tok_b, {"order_id": o_arrived, "title": "SecTest", "body": "SecTest"})
    ok = s == 200 and isinstance(b, dict) and b.get("sent") is False
    rep.check("CONTROL: send-push as a party returns sent:false (recipient has no push token)",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))

    # ============================================== 9. STORAGE
    print("\n-- 9. dropoff-photos storage --")
    fake_jpg = b"\xff\xd8\xff\xe0" + b"SecTest" * 10
    s, b = http_bytes("POST", f"{storage}/{o_pending}/dropoff_sectest.jpg", tok_b, fake_jpg, "image/jpeg")
    rep.check("upload photo to dropoff-photos for an order you are not a party to",
              "PASS" if s in (400, 401, 403, 404) else "FAIL", s, err_text(b))
    s, b = http_bytes("POST", f"{storage}/{o_pending}/dropoff_sectest.jpg", anon, fake_jpg, "image/jpeg")
    rep.check("anon: upload photo to dropoff-photos",
              "PASS" if s in (400, 401, 403, 404) else "FAIL", s, err_text(b))
    s, b = http_bytes("POST", f"{storage}/{uid_b}/preflight_sectest.jpg", tok_b, fake_jpg, "image/jpeg")
    ok = s in (200, 201)
    rep.check("CONTROL: upload own preflight photo (<own-id>/...) succeeds",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = http_bytes("POST", f"{storage}/{o_arrived}/dropoff_sectest.jpg", tok_b, fake_jpg, "image/jpeg")
    ok = s in (200, 201)
    rep.check("CONTROL: upload dropoff photo for an order you ARE a party to succeeds",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    # The bucket is public: a URL obtained by anyone fetches the object.
    # Verify that documented residual risk on our own control object only.
    s, b = http("GET", f"{storage}/{uid_b}/preflight_sectest.jpg", anon, anon)
    print(f"    [info] public-bucket check: unauthenticated GET of own control object -> HTTP {s} "
          f"(bucket is public by design; URL knowledge = access)", flush=True)

    # ============================================== 10. EMAIL-CODE LIMITS
    print("\n-- 10. email-code rate limits --")
    import random as _random
    tag = _random.randint(100000, 999999)
    send_email = f"hoppr-sectest-send-{tag}@purdue.edu"
    s, b = fn_call("send-campus-code", tok_a, {"email": send_email})
    if s == 500 and "not configured" in err_text(b).lower():
        rep.check("send-campus-code: 6th send returns 429",
                  "SKIP", s, "RESEND_API_KEY not set on server -- send limit UNVERIFIABLE live")
    else:
        seq = [s]
        print(f"    send 1: HTTP {s} {err_text(b)}", flush=True)
        for i in range(5):
            s2, b2 = fn_call("send-campus-code", tok_a, {"email": send_email})
            seq.append(s2)
            print(f"    send {i+2}: HTTP {s2} {err_text(b2)}", flush=True)
        rep.check("send-campus-code: 6th send in an hour returns 429",
                  "PASS" if seq == [200] * 5 + [429] else "FAIL", seq[-1], f"sequence={seq}")
    verify_email = f"hoppr-sectest-verify-{tag}@purdue.edu"
    vseq = []
    for i in range(6):
        s, b = fn_call("verify-campus-code", tok_a, {"email": verify_email, "code": "0000"})
        vseq.append(s)
        print(f"    bad verify guess {i+1}: HTTP {s} {err_text(b)}", flush=True)
    rep.check("verify-campus-code: 5 bad guesses exhaust the code (429 by guess 5/6)",
              "PASS" if vseq[:4] == [400] * 4 and vseq[4] == 429 and vseq[5] == 429 else "FAIL",
              vseq[-1], f"sequence={vseq}")

    # ============================================== 11. ACCEPT_ORDER RPC
    # Claiming a pending order goes through the SECURITY DEFINER
    # accept_order RPC (20261223200000): a direct REST update by a
    # non-party walker returns 200 with 0 rows (RLS requires the caller to
    # already be a party), so the app and the payment flow use the RPC.
    # The RPC takes only the order id -- the walker is always auth.uid(),
    # so an accept can never assign the order to a different user.
    # Runs last: it mutates o_pending2 (B claims it) and reads o_pending.
    print("\n-- 11. accept_order RPC --")
    s, b = rest_call("POST", "/rpc/accept_order", tok_b, {"p_order_id": o_pending2})
    ok = (s == 200 and isinstance(b, dict) and b.get("status") == "matched"
          and b.get("walker_id") == uid_b)
    rep.check("CONTROL: accept_order RPC as walker claims pending order (walker=caller)",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = rest_call("POST", "/rpc/accept_order", tok_a, {"p_order_id": o_pending})
    rep.check("accept_order RPC as the requester on own pending order",
              "PASS" if s in (400, 401, 403, 404, 500) else "FAIL", s, err_text(b))
    s, b = rest_call("POST", "/rpc/accept_order", tok_b, {"p_order_id": o_pending2})
    rep.check("accept_order RPC again on the already-matched order",
              "PASS" if s in (400, 401, 403, 404, 500) else "FAIL", s, err_text(b))
    s, b = rest_call("POST", "/rpc/accept_order", anon, {"p_order_id": o_pending})
    rep.check("accept_order RPC as anon (no JWT)",
              "PASS" if s in (400, 401, 403, 404) else "FAIL", s, err_text(b))

    # ============================================== 12. WALKER RATINGS
    # walker_ratings (20261223210000): one rating per order, requester-only,
    # delivered-only, walker must match the order's walker; stars 1-5.
    # Runs last: o_arrived was delivered by the section-5 control (walker B,
    # correct PIN 3333); o_matched2 is still 'matched' with walker B, PIN
    # 2223, so it can be driven to delivered here for the stars-range
    # checks. A is the requester of both orders, B the walker.
    print("\n-- 12. walker ratings --")
    o_delivered = o_arrived
    o_matched2_id = o_matched2

    def rate(order_id, token, requester_id, walker_id, stars, comment=None):
        body = {"order_id": order_id, "requester_id": requester_id,
                "walker_id": walker_id, "stars": stars}
        if comment is not None:
            body["comment"] = comment
        return rest_call("POST", "/walker_ratings", token, body,
                         {"Prefer": "return=representation"})

    # (a) stranger cannot rate someone else's order -- B is not the
    # requester of o_delivered, so every way he frames it must fail.
    s, b = rate(o_delivered, tok_b, uid_a, uid_b, 5)
    rep.check("ratings (a): walker rates the order naming the real requester",
              "PASS" if s in (400, 403, 409) else "FAIL", s, err_text(b))
    s, b = rate(o_delivered, tok_b, uid_b, uid_b, 5)
    rep.check("ratings (a): walker rates the order as if he were the requester",
              "PASS" if s in (400, 403, 409) else "FAIL", s, err_text(b))
    s, b = rate(o_delivered, anon, uid_a, uid_b, 5)
    rep.check("ratings (a): anon rates someone else's delivered order",
              "PASS" if s in (400, 401, 403, 409) else "FAIL", s, err_text(b))
    # Requester naming a walker who did not deliver this order.
    s, b = rate(o_delivered, tok_a, uid_a, uid_a, 5)
    rep.check("ratings (a): requester rates with a walker_id that did not deliver",
              "PASS" if s in (400, 403, 409) else "FAIL", s, err_text(b))

    # (c) cannot rate an undelivered order (o_matched2 is still matched).
    s, b = rate(o_matched2_id, tok_a, uid_a, uid_b, 5)
    rep.check("ratings (c): requester rates a matched (undelivered) order",
              "PASS" if s in (400, 403, 409) else "FAIL", s, err_text(b))

    # (b) first rating succeeds (control), second rating must fail.
    s, b = rate(o_delivered, tok_a, uid_a, uid_b, 4, "Smooth handoff.")
    ok = s == 201 and isinstance(b, list) and b and b[0].get("stars") == 4
    rep.check("CONTROL: requester rates own delivered order (4 stars)",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = rate(o_delivered, tok_a, uid_a, uid_b, 5)
    rep.check("ratings (b): second rating for the same order is rejected",
              "PASS" if s in (400, 403, 409) else "FAIL", s, err_text(b))

    # (d) stars outside 1-5: drive o_matched2 to delivered first, then
    # the CHECK constraint (not the policy) must reject 0 and 6.
    for nxt in ("picked_up", "arrived"):
        s, b = upd(o_matched2_id, tok_b, {"status": nxt})
        ok = s == 200 and isinstance(b, list) and b and b[0].get("status") == nxt
        rep.check(f"CONTROL: walker advances second order -> {nxt} (ratings setup)",
                  "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
        if not ok:
            break
    else:
        s, b = fn_call("complete-delivery", tok_b, {"order_id": o_matched2_id, "pickup_code": "2223"})
        ok = s == 200 and isinstance(b, dict) and b.get("status") == "delivered"
        rep.check("CONTROL: second order delivered with correct PIN (ratings setup)",
                  "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = rate(o_matched2_id, tok_a, uid_a, uid_b, 0)
    rep.check("ratings (d): stars=0 rejected", "PASS" if s in (400, 403, 409) else "FAIL",
              s, err_text(b))
    s, b = rate(o_matched2_id, tok_a, uid_a, uid_b, 6)
    rep.check("ratings (d): stars=6 rejected", "PASS" if s in (400, 403, 409) else "FAIL",
              s, err_text(b))
    s, b = rate(o_matched2_id, tok_a, uid_a, uid_b, 5)
    ok = s == 201 and isinstance(b, list) and b and b[0].get("stars") == 5
    rep.check("CONTROL: requester rates second delivered order (5 stars)",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))

    # Aggregates: the trigger keeps profiles.rating_avg / rating_count
    # current -- B rated 4 then 5, so avg 4.5, count 2. B reads his own
    # profile row (profiles SELECT is self-only); A cannot read B's row.
    s, b = rest_call("GET", f"/profiles?id=eq.{uid_b}&select=rating_avg,rating_count", tok_b)
    row = b[0] if isinstance(b, list) and b else {}
    avg = row.get("rating_avg")
    cnt = row.get("rating_count")
    ok = s == 200 and cnt == 2 and avg is not None and abs(float(avg) - 4.5) < 0.01
    rep.check("CONTROL: walker profile aggregates update (avg 4.5, count 2)",
              "CONTROL" if ok else "CONTROL-ERROR", s,
              f"rating_avg={avg} rating_count={cnt}")
    s, b = rest_call("GET", f"/walker_ratings?order_id=eq.{o_delivered}&select=id,stars", tok_a)
    ok = s == 200 and isinstance(b, list) and len(b) == 1 and b[0].get("stars") == 4
    rep.check("CONTROL: requester reads own rating for the order",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = rest_call("GET", f"/walker_ratings?walker_id=eq.{uid_b}&select=id,stars", tok_b)
    ok = s == 200 and isinstance(b, list) and len(b) == 2
    rep.check("CONTROL: walker reads both ratings left for him",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = rest_call("GET", "/walker_ratings?select=id", anon)
    rep.check("anon: list walker_ratings",
              "PASS" if b in ([], None) or s in (401, 403) else "FAIL", s, err_text(b))

    # ============================================== 13. DELIVERY EDGE CASES
    # Regression checks for the December 23 probe fixes (migration
    # 20261223220000 + fail-delivery / reset-pickup-code /
    # pin-lockout-status / sweep-stale-orders). Runs last: it consumes the
    # extra seed orders (delivered / cancelled / picked_up / matched /
    # arrived) and o_pending / o_pending2. Sweeper timer logic is
    # unit-tested in lib/orderSweeper.ts and live-tested with backdated
    # timestamps in edge_case_verify.py (this script has no privileged
    # path to backdate).
    print("\n-- 13. delivery edge cases (Dec 23 probe fixes) --")
    o_delivered = orders["delivered"]["id"]
    o_cancelled = orders["cancelled"]["id"]
    o_pickedup = orders["pickedup"]["id"]
    o_matched3 = orders["matched3"]["id"]
    o_arrived2 = orders["arrived2"]["id"]

    # --- 13a. tip / rating guards: delivered-only, 0..5000c ---
    s, b = upd(o_delivered, tok_a, {"tip_amount": -500})
    rep.check("REGRESSION tip: negative tip (-500c) on a delivered order is rejected",
              "PASS" if s in (400, 403) else "FAIL", s, err_text(b))
    s, b = upd(o_delivered, tok_a, {"tip_amount": 5000})
    ok = s == 200 and isinstance(b, list) and b and float(b[0].get("tip_amount") or 0) == 5000
    rep.check("CONTROL: $50 (5000c) tip on a delivered order is accepted",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = upd(o_cancelled, tok_a, {"tip_amount": 100})
    rep.check("REGRESSION tip: tip on a cancelled order is rejected",
              "PASS" if s in (400, 403) else "FAIL", s, err_text(b))
    s, b = upd(o_pickedup, tok_a, {"tip_amount": 100})
    rep.check("REGRESSION tip: tip on a picked_up order is rejected",
              "PASS" if s in (400, 403) else "FAIL", s, err_text(b))
    s, b = upd(o_cancelled, tok_a, {"rating": 5})
    rep.check("REGRESSION rating: rating on a cancelled order is rejected",
              "PASS" if s in (400, 403) else "FAIL", s, err_text(b))
    s, b = upd(o_pickedup, tok_a, {"rating": 5})
    rep.check("REGRESSION rating: rating on a picked_up order is rejected",
              "PASS" if s in (400, 403) else "FAIL", s, err_text(b))
    s, b = upd(o_cancelled, tok_a, {"review_comment": "late"})
    rep.check("REGRESSION review: review on a cancelled order is rejected",
              "PASS" if s in (400, 403) else "FAIL", s, err_text(b))
    # With a valid $50 tip on the order, payout must NOT 422
    # ("no valid payout amount") the way a negative tip did.
    s, b = fn_call("payout-walker", tok_b, {"order_id": o_delivered})
    rep.check("REGRESSION payout: payout after a valid $50 tip is not a 422 (409 = no Connect account)",
              "PASS" if s == 409 else "FAIL", s, err_text(b))

    # --- 13b. duplicate orders on double-tap: idempotency key ---
    import uuid as _uuid
    dup_key = str(_uuid.uuid4())
    dup_body = {"requester_id": uid_a, "idempotency_key": dup_key,
                "status": "awaiting_payment", "pickup_code": "7799",
                "restaurant_name": "SecTest Diner", "dropoff_name": "SecTest Dorm",
                **CANONICAL_FEES}
    s, b = rest_call("POST", "/orders", tok_a, dup_body, {"Prefer": "return=representation"})
    ok = s == 201 and isinstance(b, list) and b
    rep.check("CONTROL: first insert with an idempotency key creates the order",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    if ok:
        created_order_ids.append(b[0]["id"])
    s, b = rest_call("POST", "/orders", tok_a, dup_body, {"Prefer": "return=representation"})
    rep.check("REGRESSION duplicate: second identical insert with the same idempotency key is rejected (409)",
              "PASS" if s == 409 else "FAIL", s, err_text(b))

    # --- 13c. reports flag the order for support review ---
    # NOTE: no Prefer header here — the app inserts reports the same way
    # (SafetySheetModal). With return=representation PostgREST re-reads
    # the row after the insert, and there is deliberately no SELECT grant
    # on order_reports, so that form 403s even though the insert lands.
    s, b = rest_call("POST", "/order_reports", tok_a,
                     {"order_id": o_delivered, "reporter_id": uid_a,
                      "reason": "Food is cold or damaged", "details": "SecTest report"})
    ok = s == 201
    rep.check("CONTROL: requester files a report on a delivered order",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = rest_call("GET", f"/orders?id=eq.{o_delivered}&select=has_open_report,report_count,flagged_for_support", tok_a)
    row = b[0] if isinstance(b, list) and b else {}
    ok = s == 200 and row.get("has_open_report") is True and (row.get("report_count") or 0) >= 1
    rep.check("REGRESSION reports: filing a report flags the order (has_open_report, report_count>=1)",
              "CONTROL" if ok else "CONTROL-ERROR", s, f"row={row}")
    s, b = rest_call("GET", f"/order_reports?order_id=eq.{o_delivered}&select=id", tok_a)
    rep.check("REGRESSION reports: reports stay write-only (SELECT is permission-denied)",
              "PASS" if s == 403 else "FAIL", s, err_text(b))

    # --- 13d. dropoff edit: pre-pickup yes, post-pickup no ---
    s, b = upd(o_pending, tok_a, {"dropoff_name": "SecTest Dorm B"})
    ok = s == 200 and isinstance(b, list) and b and b[0].get("dropoff_name") == "SecTest Dorm B"
    rep.check("CONTROL: requester edits the dropoff while pending_match",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = upd(o_pickedup, tok_a, {"dropoff_name": "SecTest Dorm C"})
    rep.check("REGRESSION dropoff: edit after pickup is rejected",
              "PASS" if s in (400, 403) else "FAIL", s, err_text(b))

    # --- 13e. fail-delivery: restaurant problem + can't complete ---
    s, b = fn_call("fail-delivery", tok_b,
                   {"order_id": o_matched3, "kind": "restaurant_problem",
                    "reason": "Restaurant closed"})
    ok = s == 200 and isinstance(b, dict) and b.get("status") == "cancelled"
    rep.check("CONTROL: walker reports a restaurant problem on a matched order (cancelled)",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    print("    [info] seed orders carry no PaymentIntent, so the restaurant-problem refund is skipped "
          "here (refund_id null); the real refund is proven in edge_case_verify.py with a paid order.", flush=True)
    s, b = rest_call("POST", "/rpc/accept_order", tok_b, {"p_order_id": o_pending})
    ok = s == 200 and isinstance(b, dict) and b.get("status") == "matched"
    rep.check("CONTROL: walker accepts the pending order for the cant_complete check",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = fn_call("fail-delivery", tok_b, {"order_id": o_pending, "kind": "cant_complete"})
    ok = s == 200 and isinstance(b, dict) and b.get("outcome") == "released_to_pool"
    rep.check("CONTROL: cant_complete from matched releases the order to the pool",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s2, b2 = rest_call("GET", f"/orders?id=eq.{o_pending}&select=status,walker_id", tok_a)
    row = b2[0] if isinstance(b2, list) and b2 else {}
    ok = row.get("status") == "pending_match" and row.get("walker_id") is None
    rep.check("CONTROL: released order is pending_match with walker cleared",
              "CONTROL" if ok else "CONTROL-ERROR", s2, f"row={row}")
    s, b = fn_call("fail-delivery", tok_b,
                   {"order_id": o_pickedup, "kind": "cant_complete", "reason": "Bike broke down"})
    ok = s == 200 and isinstance(b, dict) and b.get("outcome") == "flagged_for_support"
    rep.check("CONTROL: cant_complete from picked_up flags the order for support",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s2, b2 = rest_call("GET", f"/orders?id=eq.{o_pickedup}&select=status,walker_id,flagged_for_support,payment_status", tok_a)
    row = b2[0] if isinstance(b2, list) and b2 else {}
    ok = (row.get("status") == "picked_up" and row.get("walker_id") is None
          and row.get("flagged_for_support") is True and row.get("payment_status") == "paid")
    rep.check("CONTROL: post-pickup failure keeps the order + payment (no auto-refund)",
              "CONTROL" if ok else "CONTROL-ERROR", s2, f"row={row}")
    s, b = fn_call("fail-delivery", tok_a, {"order_id": o_pickedup, "kind": "cant_complete"})
    rep.check("REGRESSION fail-delivery: requester cannot fail a delivery (walker-only)",
              "PASS" if s in (400, 401, 403, 404, 409) else "FAIL", s, err_text(b))

    # --- 13f. PIN lockout visibility + requester reset ---
    for i in range(5):
        s, b = fn_call("complete-delivery", tok_b, {"order_id": o_arrived2, "pickup_code": "0000"})
    s, b = fn_call("complete-delivery", tok_b, {"order_id": o_arrived2, "pickup_code": "0000"})
    rep.check("CONTROL: 6th wrong PIN on the reset-test order returns 429 (locked)",
              "CONTROL" if s == 429 else "CONTROL-ERROR", s, err_text(b))
    s, b = fn_call("pin-lockout-status", tok_a, {"order_id": o_arrived2})
    ok = s == 200 and isinstance(b, dict) and b.get("locked") is True and (b.get("retry_after_seconds") or 0) > 0
    rep.check("CONTROL: requester sees the lockout (locked, retry_after_seconds>0)",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = fn_call("pin-lockout-status", tok_b, {"order_id": o_arrived2})
    ok = s == 200 and isinstance(b, dict) and b.get("locked") is True
    rep.check("CONTROL: walker sees the lockout too",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = fn_call("reset-pickup-code", tok_b, {"order_id": o_arrived2})
    rep.check("REGRESSION PIN reset: walker cannot reset the PIN (403)",
              "PASS" if s in (400, 401, 403, 404, 409) else "FAIL", s, err_text(b))
    s, b = fn_call("reset-pickup-code", tok_a, {"order_id": o_arrived2})
    new_code = b.get("pickup_code") if isinstance(b, dict) else None
    ok = s == 200 and isinstance(new_code, str) and len(new_code) == 4 and new_code != "7781"
    rep.check("CONTROL: requester resets the PIN (new 4-digit code)",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = fn_call("pin-lockout-status", tok_a, {"order_id": o_arrived2})
    ok = s == 200 and isinstance(b, dict) and b.get("locked") is False
    rep.check("CONTROL: lockout is cleared after the reset",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = fn_call("complete-delivery", tok_b, {"order_id": o_arrived2, "pickup_code": new_code})
    ok = s == 200 and isinstance(b, dict) and b.get("status") == "delivered"
    rep.check("CONTROL: delivery completes with the reset PIN",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s, b = fn_call("reset-pickup-code", tok_a, {"order_id": o_arrived2})
    rep.check("REGRESSION PIN reset: reset on a delivered order is rejected (409)",
              "PASS" if s in (400, 401, 403, 404, 409) else "FAIL", s, err_text(b))

    # --- 13g. cancel clears walker_id ---
    s, b = upd(o_pending2, tok_a, {"status": "cancelled"})
    ok = s == 200 and isinstance(b, list) and b
    rep.check("CONTROL: requester cancels the matched order",
              "CONTROL" if ok else "CONTROL-ERROR", s, err_text(b))
    s2, b2 = rest_call("GET", f"/orders?id=eq.{o_pending2}&select=status,walker_id", tok_a)
    row = b2[0] if isinstance(b2, list) and b2 else {}
    ok = row.get("status") == "cancelled" and row.get("walker_id") is None
    rep.check("REGRESSION cancel: walker_id is cleared on cancel",
              "CONTROL" if ok else "CONTROL-ERROR", s2, f"row={row}")

    # --- hand teardown the ids this run created (hostile inserts that got through) ---
    if created_order_ids:
        print(f"\n[info] hostile inserts that SUCCEEDED (need teardown): {created_order_ids}")
        with open("/tmp/hoppr-sectest-leftover-orders.json", "w") as f:
            json.dump({"order_ids": created_order_ids}, f)

    return rep.summary()


if __name__ == "__main__":
    sys.exit(main())
