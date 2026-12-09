# Hoppr

**Real-time campus delivery, built for Purdue — request a pickup, watch your walker live on the map.**

Hoppr is a full-stack mobile delivery app for a college campus: students order food from campus restaurants, and student couriers ("walkers") pick it up and deliver it on foot. Orders move through a transactional state machine, matching is spatial (PostGIS, not a radius scan in app code), and both sides watch the order live over Supabase Realtime — location, chat, and arrival alerts.

> Status: working app, actively developed. No public deployment — this repo is the product: Expo client + Supabase backend (Postgres, Auth, Realtime, Edge Functions).

## TL;DR

- **Order flow:** `pending_match → matched → picked_up → arrived → delivered` (or `cancelled`), with per-walker declines tracked so a walker never gets re-offered an order they passed on.
- **Matching:** a PostGIS function (`find_orders_within_detour`) finds pending orders whose dropoff is within a walker's detour radius of their destination — the database does the geography, the client just asks.
- **Live tracking:** the requester watches the walker's position on the map in real time; both sides get chat and arrival alerts over Supabase Realtime channels.
- **Campus-gated:** sign-up requires a verified campus email (code-based verification via Edge Functions).

## Features

- **Two roles, one app.** Requesters place orders from seeded Purdue restaurants (Chipotle Chauncey, Chick-fil-A, Raising Cane's, Starbucks, Mad Mushroom, QDOBA, Panera, Jersey Mike's); walkers accept deliveries heading roughly their way.
- **Live courier tracking.** Walkers broadcast their location; requesters see it on the map with a route sheet, and get an arrival alert when the walker is close.
- **In-app order chat.** Requester and walker message each other inside the order, over a Realtime channel.
- **Dispatch state machine.** Order status transitions are explicit and guarded; declined orders are recorded per walker.
- **Campus verification.** Email-code verification restricts accounts to campus emails.
- **Payments.** Stripe React Native SDK is integrated at the app root.
- **Delivery details that matter on a campus.** Receipt photos, dropoff instructions, unattended dropoff, ratings, order history, push notifications, and offline/reconnect handling.

## Tech stack

| Layer | Choice |
| --- | --- |
| App | Expo SDK 58, React Native 0.88, React 19, TypeScript (strict), Expo Router |
| UI | NativeWind (Tailwind), react-native-maps, bottom sheets, Reanimated |
| State | Zustand stores, Supabase Realtime subscriptions |
| Backend | Supabase: Postgres + PostGIS, Auth, Realtime, Edge Functions |
| Matching | PostGIS `ST_Distance` on `geography` in a PL/pgSQL function |
| Payments | Stripe React Native SDK |
| Auth | Supabase Auth with campus-email code verification |
| Location | expo-location, live walker position streamed to Postgres |

## Architecture

```
Expo app (TypeScript)
  ├─ app/(tabs)        Requester + walker screens, live tracking map
  ├─ components/       Order cards, tracking sheet/map, chat, route sheet
  ├─ lib/              Supabase client, matching, order placement, realtime, geo
  ├─ hooks/            Live walker location, realtime reconnect
  └─ stores/           Zustand app + network state
Supabase
  ├─ Postgres + PostGIS   orders, restaurants, campus_nodes, profiles
  ├─ migrations/          versioned SQL, incl. spatial matching function
  ├─ Edge Functions/      campus code send/verify, password reset codes
  └─ Realtime             order updates, walker location, chat, arrival alerts
```

- **Spatial matching lives in the database.** `find_orders_within_detour` joins pending orders to campus nodes and filters by `ST_Distance` in meters — no client-side distance loop, no extra reads.
- **Realtime, not polling.** Order status, walker location, chat, and arrival alerts are Supabase Realtime channels, with a reconnect hook that resubscribes on network recovery.
- **Campus data is seeded, not hardcoded.** Restaurants and campus nodes are seeded by migration with real Purdue coordinates, so matching works against real geography.

## Running locally

Requires Node 20+ and a Supabase project (local or hosted).

```bash
git clone https://github.com/av1k12/Hoppr.git
cd Hoppr
npm install
cp .env.example .env   # fill in Supabase URL + anon key, Stripe key, Google Maps key
npx expo start         # scan the QR code with Expo Go, or press a / i for emulator
```

Apply the migrations in `supabase/migrations/` to your Supabase project (they create the tables, the spatial matching function, and seed the Purdue restaurants and campus nodes), and deploy the Edge Functions in `supabase/functions/` for campus verification and password resets.

## What I learned

- Modelling a delivery as an explicit state machine instead of a loose status string — every transition is a deliberate, reviewable step.
- Pushing geography into the database with PostGIS rather than filtering in the client, so matching stays a single query.
- Building realtime UX on subscriptions with reconnect handling, instead of polling on an interval.
- Shipping a two-sided marketplace in one codebase: the same order looks completely different to a requester and a walker, and the UI has to serve both.

## Current limitations

- Matching is PostGIS-based; there is no Redis caching layer in this repo.
- Row-Level Security is enabled on the campus-verification table; broader per-row policies are not yet defined in the migrations.
- No automated test suite in the repo yet.
- iOS/Android store release is not set up; the app runs via Expo Go / dev builds.
