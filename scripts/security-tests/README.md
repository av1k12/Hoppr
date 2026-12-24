# Hoppr hostile-client security tests

Repeatable black-box tests that attack the **live** Supabase project the way
a malicious client would: the public REST API and Edge Function endpoints,
with the anon key and with real signed-in test-user JWTs. They prove the
server-side hardening (migration `20261223160000_hardening_server_enforcement.sql`
+ `complete-delivery` / `send-push` / `release-order` / `confirm-order-payment` /
`create-payment-intent` Edge Functions) actually holds.

## What it tests

`hoppr_attack.py` runs ~30 checks, each printing `PASS` (attack blocked),
`FAIL` (attack allowed — a finding), `CONTROL` (a positive control behaved
as expected, proving the test could have seen a success), or `SKIP`
(unverifiable live, e.g. while a server secret is unset):

1. **Reads** — anon + signed-in stranger reading another user's order,
   order messages, and profile rows (incl. `push_token`); the old
   `pending_match` visibility hole; list-all leakage; `get_profile_names`
   returning only `id` + `full_name`.
2. **Hostile inserts** — zero fees, another user's `requester_id`, status
   already `matched`, pre-marked `payment_status='paid'`.
3. **Direct status jumps** — `pending_match -> delivered`,
   `awaiting_payment -> matched`, unpaid `awaiting_payment -> pending_match`,
   accepting an order as someone else, `arrived -> delivered` by direct
   UPDATE, and editing a fee column.
4. **Profile tampering** — flipping `is_verified` / `stripe_account_id` on
   your own row (allowed-field update as control).
5. **Handoff PIN** — wrong PIN and no PIN via `complete-delivery` (as
   requester and as walker), direct UPDATE to `delivered`, the unattended
   door-drop path with an arbitrary photo URL, 6 wrong guesses for the
   5-per-10-min lockout (expects `403 x5` then `429`), correct PIN as
   control.
6. **release-order / confirm-order-payment** — as non-walker / non-requester,
   unpaid promotion, plus the matched-walker release as control.
7. **create-payment-intent** — fee-mismatch rejection (needs the Stripe
   secret; `SKIP` while it is unset).
8. **send-push** — for an order you are not a party to (expects `403`);
   as a party with no token as control (`sent: false`).
9. **Storage** — upload to `dropoff-photos` for an order you are not a
   party to, anon upload, own-path and party-path uploads as controls.
10. **Email-code rate limits** — 6 `send-campus-code` calls (expects `200 x5`
    then `429`) and 6 bad `verify-campus-code` guesses (expects `400 x4`
    then `429 x2`). The send test is `SKIP` while `RESEND_API_KEY` is unset.
11. **accept_order RPC** — the walker claiming a pending order through the
    `accept_order` RPC (control), the requester trying to claim their own
    order, a second claim on an already-matched order, and an anon call
    (all expect errors). See "Accept goes through an RPC" below.

## Credentials needed

- **Anon key + project URL**: read from the repo-root `.env`
  (`EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`). The anon
  key is a public client key; using it against the owner's own project is
  the test.
- **Test-user passwords**: supplied via environment variables, **never
  hardcoded and never written to disk**:
  `HOPPR_TEST_PASSWORD_A` (requester/victim owner),
  `HOPPR_TEST_PASSWORD_B` (stranger/walker).
- **Setup/teardown only** need the Supabase Management API surrogate
  helper at `/opt/muse/skills/custom-connector-setup/bin/dynamic_credentials.py`.
  The attack script itself never touches the privileged endpoint or any
  service-role key — that would bypass RLS and prove nothing.

## Run

```bash
cd scripts/security-tests

# 1. Create the fixture (2 test users + 7 seed orders + 1 message).
#    Passwords are generated and printed once if not supplied via env.
python3 setup_test_data.py
export HOPPR_TEST_PASSWORD_A='...' HOPPR_TEST_PASSWORD_B='...'

# 2. Run the attacks (exit 0 = every attack blocked, controls healthy).
python3 hoppr_attack.py

# 2b. Run the delivery edge-case verification (refund stages, sweeper,
#     restaurant-problem refund — all TEST mode, see edge_case_verify.py).
python3 edge_case_verify.py

# 3. Run the end-to-end payment flow in TEST mode (see below).
python3 payment_flow.py

# 4. Delete everything the tests created; verify the 0-counts.
python3 teardown_test_data.py
```

Section 13 of `hoppr_attack.py` is the regression suite for the
December 23 probe fixes (migration `20261223220000_delivery_edge_cases.sql`
+ `fail-delivery` / `reset-pickup-code` / `pin-lockout-status` /
`sweep-stale-orders`): tip/rating/review guards (negative tip, tip on
cancelled/picked_up, $50 tip accepted, payout not 422'd after a valid
tip), the idempotency-key duplicate (second identical insert → 409),
reports flagging the order (`has_open_report` / `report_count`, still no
authenticated SELECT), dropoff edits (pending_match yes, picked_up no),
fail-delivery (restaurant problem cancels, cant_complete releases from
matched and flags for support from picked_up, no auto-refund
post-pickup), PIN lockout visibility + requester reset (locked → reset
→ new code delivers), and cancel clearing walker_id. The fixture now
seeds 12 orders (the original 7 plus delivered / cancelled / picked_up
/ matched / arrived for section 13).

## Accept goes through an RPC (`accept_order`, migration `20261223200000`)

Walkers claim a pending order via `POST /rest/v1/rpc/accept_order`
(`{p_order_id}`) — the same path the app uses
(`lib/matching.ts acceptPendingOrder`) and the payment flow uses for its
match step. A **direct REST update cannot claim a pending order**: the
orders UPDATE policy requires the caller to already be a party, so a
non-party walker's PATCH returns 200 with 0 rows (verified live Dec 23,
2026, before and after the merged single UPDATE policy of migration
`20261223190000`; party updates such as a requester cancel or a walker
rating still work). The RPC is `SECURITY DEFINER`: it locks the order row
(`SELECT ... FOR UPDATE`, so concurrent accepts resolve to exactly one
winner), requires the order to be `pending_match`, refuses the requester
claiming their own order, and always assigns `walker_id = auth.uid()` —
there is no walker parameter, so an accept can never assign the order to
a different user. The status-transition trigger still fires on the
internal UPDATE. Section 11 of `hoppr_attack.py` covers the RPC; the
direct-update accept-as-someone-else check in section 3 still expects the
PATCH to be blocked.

## Load test (`load_test.py`)

Scale / load validation on the live project (test mode only), run Dec 23,
2026: 300 seeded orders (285 promoted to `pending_match` with the
webhook's exact UPDATE, 15 paid through the real test-card flow) + 50
more created under load, 3 requesters + 8 walkers, 8 concurrent workers.
Phases: Stripe payment subset, order creation, matching RPC
(`find_orders_within_detour`), a deliberate two-walker accept race on
40 orders (exactly one winner each), accept load, status advances
through `complete-delivery` with the PIN, and read load. Reports
per-operation success rate and p50/p95 latency plus deadlocks and race
outcomes; results in `load-test-results-20261223.json`.

```bash
python3 setup_test_data.py --load [--orders 300 --requesters 3 --walkers 8]
export HOPPR_LOADTEST_PASSWORD='...'   # printed once by setup
python3 load_test.py
python3 teardown_test_data.py --fixture /tmp/hoppr-loadtest-fixture.json
```

NOT tested: realtime fan-out at scale, Stripe webhook throughput under
a burst, and the payout transfer (needs Express onboarding in a browser).

## Payment flow (`payment_flow.py`)

Drives pay -> match -> deliver -> payout -> refund on the live project,
all API-driven (REST / Edge Functions / Stripe API with the publishable
test key), no mobile device or PaymentSheet. Exit 0 only if pay, match,
deliver and refund all succeed end to end.

If `EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY` in `.env` is still the placeholder
(`pk_test_your_test_key_here`), the script runs a **degraded** path: it
verifies order creation, `create-payment-intent` (real test-mode PI, 348c),
and the guards (`confirm-order-payment` 409 on an unconfirmed PI,
`refund-order` 409 unpaid, `payout-walker` 409 no Connect account), and
marks card confirmation, webhook paid-marking, refund of a paid order and
the payout transfer BLOCKED. That placeholder is itself a launch blocker:
the app's own `isStripeConfigured()` / `SafeStripeProvider` refuse it, so
no payment can be taken in the app until the real `pk_test_` is in `.env`
(and in the EAS build secrets).

Known payment findings (Dec 23, 2026, live):
- The real `pk_test_` publishable key is in `.env` (set Dec 23, 2026),
  so the full payment flow runs end to end (card confirmation via the
  Stripe API with `pm_card_visa`, webhook paid-marking, match, deliver,
  refund). The degraded path only applies if the key is ever a placeholder
  again.
- `create-connect-account` called the way the app calls it (`body: {}`)
  now returns **200 with a real onboarding URL**: the
  `STRIPE_CONNECT_RETURN_URL` / `STRIPE_CONNECT_REFRESH_URL` secrets were
  set to `https://vtemiouwlmgrmnbbgmcf.supabase.co/` (Dec 23, 2026) and
  the app opens the link in an in-app browser sheet. The earlier 502 was
  the function's `campusdelivery://` default URLs being rejected by
  Stripe's account-links API.
- A real payout **transfer** is unverified by this script: it needs the
  walker to finish Stripe Express onboarding in a browser first.

The fixture lives at `/tmp/hoppr-sectest-fixture.json` by default (user ids
+ order ids only, no passwords); pass `--fixture PATH` to move it.
`--env PATH` overrides the `.env` location. If a hostile insert succeeds
during a run, its id is written to
`/tmp/hoppr-sectest-leftover-orders.json` so teardown removes it too.

## Known caveats (not test bugs)

- **Stripe secrets are set** (`STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET`,
  both confirmed live Dec 23, 2026 ~1:58pm EST), so the `create-payment-intent`
  fee-mismatch rejection and the webhook paid-marking are verifiable. The
  webhook answers `400 "Invalid Stripe signature"` on an unsigned ping, which
  proves signature verification runs.
- **Unattended door drop is a no-PIN path, but the photo is now verified**:
  since the Dec 23 fix round, `complete-delivery` only completes an
  unattended drop from status `arrived`, and only when the `dropoff_photo_url`
  is a real object in the `dropoff-photos` bucket under
  `<order_id>/dropoff_*.jpg` (checked server-side via the Storage API). A
  fake or foreign photo URL is rejected with a clean 400, and a drop from
  `matched`/`picked_up` returns a clean 409. Residual risk: the check proves
  a photo was uploaded for this order, not what it shows — a walker can
  photograph anything, and the requester disputes through a report.
- **The `dropoff-photos` bucket is public by design**: any photo URL is
  fetchable by anyone who obtains it. The policies only gate upload /
  list-through-the-API, not URL fetches. The test verifies the public fetch
  on its own control object.
- **Email sending**: the send-limit test targets a fake `.edu` address; if
  Resend is configured it will attempt delivery (and bounce). The verify
  limit test needs no real code.
- Test users are `hoppr-sectest-requester@example.com` and
  `hoppr-sectest-stranger@example.com`; seed data is prefixed `SecTest`.
  Nothing in this suite reads or mutates real users' rows.
