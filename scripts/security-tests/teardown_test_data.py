#!/usr/bin/env python3
"""Tear down the Hoppr hostile-client test fixture on the LIVE project.

Deletes, via the privileged Management API database endpoint (teardown
only): all orders/messages/pin-attempts/rate-limit rows belonging to the
two test users, any storage objects under dropoff-photos they created, the
test profiles, and the two auth.users rows. Prints final counts -- all
must be 0. Also removes any orders a hostile insert created during a run
(see /tmp/hoppr-sectest-leftover-orders.json, written by hoppr_attack.py).

Usage: python3 teardown_test_data.py [--fixture PATH]
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response  # noqa: E402

PROJECT_REF = "vtemiouwlmgrmnbbgmcf"

import subprocess

def _curl_json(method, url, token, apikey, body=None):
    cmd = ["curl", "-s", "-S", "--max-time", "30", "-X", method, url,
           "-H", f"apikey: {apikey}", "-H", f"Authorization: Bearer {token}"]
    data = None
    if body is not None:
        cmd += ["-H", "Content-Type: application/json", "--data-binary", "@-"]
        data = json.dumps(body).encode()
    p = subprocess.run(cmd, input=data, capture_output=True, timeout=60)
    try:
        return json.loads(p.stdout or b"{}")
    except ValueError:
        return {}


def delete_storage_objects(fx, order_ids, load_password=None):
    """List + delete test objects in dropoff-photos via the Storage API."""
    env = {}
    for line in open(os.path.join(os.path.dirname(__file__), "..", "..", ".env")):
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip()
    base = env["EXPO_PUBLIC_SUPABASE_URL"].rstrip("/")
    anon = env["EXPO_PUBLIC_SUPABASE_ANON_KEY"]
    if "users" in fx:  # load fixture: one shared password, all users
        accounts = [(u["email"], load_password) for u in fx["users"]]
        prefixes = [u["id"] for u in fx["users"]] + order_ids
    else:
        accounts = [(fx["user_a"]["email"], os.environ.get("HOPPR_TEST_PASSWORD_A")),
                    (fx["user_b"]["email"], os.environ.get("HOPPR_TEST_PASSWORD_B"))]
        prefixes = [fx["user_a"]["id"], fx["user_b"]["id"]] + order_ids
    for email, pw in accounts:
        if not pw:
            print(f"  [teardown] no password for {email} -- skipping Storage API cleanup as that user")
            continue
        r = _curl_json("POST", f"{base}/auth/v1/token?grant_type=password", anon, anon,
                       {"email": email, "password": pw})
        tok = r.get("access_token")
        if not tok:
            print(f"  [teardown] sign-in as {email} failed, storage cleanup skipped: {str(r)[:150]}")
            continue
        for prefix in prefixes:
            listed = _curl_json("POST", f"{base}/storage/v1/object/list/dropoff-photos",
                                tok, anon, {"prefix": prefix, "limit": 100})
            if not isinstance(listed, list):
                continue
            for obj in listed:
                name = obj.get("name")
                if not name:
                    continue
                _curl_json("DELETE", f"{base}/storage/v1/object/dropoff-photos/{prefix}/{name}",
                           tok, anon)
                print(f"  [teardown] deleted storage object dropoff-photos/{prefix}/{name}")

DEFAULT_FIXTURE = "/tmp/hoppr-sectest-fixture.json"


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
    args = ap.parse_args()

    with open(args.fixture) as f:
        fx = json.load(f)
    if "users" in fx:  # load fixture: {"users": [{id, email, role}], "orders": [{id, ...}]}
        user_ids = [u["id"] for u in fx["users"]]
        order_ids = [o["id"] for o in fx["orders"]]
        load_password = os.environ.get("HOPPR_LOADTEST_PASSWORD")
    else:  # 2-user attack fixture
        user_ids = [fx["user_a"]["id"], fx["user_b"]["id"]]
        order_ids = [o["id"] for o in fx["orders"].values()]
        load_password = None
    ids_sql = ",".join(f"'{i}'" for i in order_ids)
    users_sql = ",".join(f"'{i}'" for i in user_ids)
    leftover = []
    if os.path.exists("/tmp/hoppr-sectest-leftover-orders.json"):
        leftover = json.load(open("/tmp/hoppr-sectest-leftover-orders.json")).get("order_ids", [])
    all_orders = list(dict.fromkeys(order_ids + leftover))
    ids_sql = ",".join(f"'{i}'" for i in all_orders)

    # Storage objects first: direct SQL deletion from storage.objects is
    # blocked by storage.protect_delete(), so delete through the Storage API
    # as the test users (they own / are party to the objects).
    delete_storage_objects(fx, all_orders, load_password)
    priv_sql(f"delete from public.walker_ratings where requester_id in ({users_sql}) "
             f"or walker_id in ({users_sql})")
    priv_sql(f"delete from public.delivery_pin_attempts where order_id in ({ids_sql})")
    priv_sql(f"delete from public.order_messages where order_id in ({ids_sql})")
    priv_sql(f"delete from public.orders where id in ({ids_sql})")
    # Anything else the test users created (e.g. a hostile insert that succeeded).
    priv_sql(f"delete from public.orders where requester_id in ({users_sql}) "
             f"or walker_id in ({users_sql})")
    priv_sql(f"delete from public.order_messages where sender_id in ({users_sql})")
    priv_sql("delete from public.email_code_rate_limits where email like 'hoppr-sectest-%' "
             "or email like 'hoppr-loadtest-%'")
    priv_sql("delete from public.campus_verifications where email like 'hoppr-sectest-%' "
             "or email like 'hoppr-loadtest-%'")
    priv_sql(f"delete from public.profiles where id in ({users_sql})")
    priv_sql(f"delete from auth.users where id in ({users_sql})")

    counts = priv_sql(
        "select (select count(*) from public.orders where requester_id in "
        f"({users_sql}) or walker_id in ({users_sql})) as test_orders,"
        f" (select count(*) from auth.users where id in ({users_sql})) as test_users,"
        f" (select count(*) from public.profiles where id in ({users_sql})) as test_profiles,"
        f" (select count(*) from public.walker_ratings where requester_id in ({users_sql}) "
        f"or walker_id in ({users_sql})) as test_ratings,"
        f" (select count(*) from storage.objects where bucket_id='dropoff-photos' and "
        f"(storage.foldername(name))[1] in ({users_sql})) as test_objects,"
        " (select count(*) from public.email_code_rate_limits where email like 'hoppr-sectest-%' "
        "or email like 'hoppr-loadtest-%') as test_rate_rows"
    )[0]
    print("final counts (all must be 0):", json.dumps(counts))
    ok = all(v == 0 for v in counts.values())
    print("CLEANUP OK" if ok else "CLEANUP INCOMPLETE -- investigate before finishing")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
