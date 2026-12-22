# Tomato Live: order dispatch and live tracking backend

Node 22 + Express, SQLite (built-in `node:sqlite`), SSE for live tracking. One deployable, clear modules.
Interactive API docs: **`/docs`** (OpenAPI at `/openapi.json`).

```bash
npm install
npm start                      # http://localhost:3000/docs
npm test                       # 14 integration tests incl. dispatch races
ENABLE_EVAL=true npm start &   # then:
npm run simulate -- --riders 100 --orders 300 --duration 60 --speedup 40   # G2 simulator
```

## Deploy
`render.yaml` (Render blueprint). Required env on the live deployment:

| Env | Value |
|---|---|
| `WEBHOOK_SECRET` | `whsec_aiopen_r2_test` |
| `ENABLE_EVAL` | `true` (enables `POST /api/eval/actors`) |
| `SEED_DEMO` | `true` creates the demo accounts below on startup |
| `JWT_SECRET` | any long random string (`render.yaml` generates one automatically) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | optional, seeds an admin (ops endpoints) |
| `ANTHROPIC_API_KEY` | optional, add it by hand in the dashboard for LLM tool-calling in `/api/support/ask` (without it, rule-based tools answer from the same live data) |

## Demo accounts
With `SEED_DEMO=true` (set in `render.yaml`) the server creates these accounts on startup if they do not exist. Every password is **`tomato-demo-123`**, and every email ends in `@demo.tomato.live`.

| Role | Email |
|---|---|
| Customer | `customer@demo.tomato.live` |
| Rider | `rider@demo.tomato.live`, `rider2@demo.tomato.live` |
| Restaurant | `nawabi@` (Nawabi Biryani House), `udupi@` (Udupi Tiffin Room), `tandoor@` (Tandoor & Co.), `wok@` (Wok Station), `napoli@` (Slice of Napoli), `greenbowl@` (Green Bowl Kitchen), each at `demo.tomato.live` |
| Admin | whatever you set in `ADMIN_EMAIL` / `ADMIN_PASSWORD` (none by default) |

The sign-in page also has one-click buttons for these accounts. Redeploying on a free host resets the database, and the seed recreates them.

**Try the full flow** (three browser tabs): customer places an order and pays with the mock payment, restaurant accepts and marks it READY, rider accepts the offer within 30 s, customer watches the live map and ETA.

## Architecture
```
HTTP (Express) ──► Order API ──► SQLite (orders, offers, jobs, events)
                       │  READY                    ▲
                       ▼                           │
                  jobs table (durable queue) ──► worker loop ──► Dispatcher
Rider pings ──► LocationService (grid index in memory, batched write-behind) ──► Tracking ──► SSE
Payment webhook ──► signature check ──► idempotent apply ──► auto ACCEPT
```
Modules in `src/`: `orders` (state machine, idempotency), `queue` (durable jobs), `dispatch` (offers/accept/expire),
`locations` (geo index + presence), `tracking` (ETA + SSE), `payments`, `support` (AI + delay classifier), `auth`, `ratelimit`.

## Contract
| Endpoint | Notes |
|---|---|
| `POST /api/orders` | customer; `Idempotency-Key` header; body `{restaurant_id, items:[{name,quantity,price}], delivery:{lat,lng}}`; `total` is computed server side |
| `POST /api/orders/:id/status` | `{status}`; restaurant: ACCEPTED/READY/CANCELLED, rider: PICKED_UP/DELIVERED, customer: CANCELLED before READY |
| `GET /api/orders/:id` | includes `status`, `total`, `eta`, `rider` |
| `GET /api/orders/:id/track` | **SSE**. Events: `snapshot`, `status`, `payment`, `dispatch`, `assigned`, `location` (with `eta`), `eta`. Auth: Bearer header or `?access_token=` (EventSource cannot set headers) |
| `POST /api/riders/:id/location` | `{lat,lng,speed_kmh?}` → 202 |
| `GET /api/riders/:id/offers` | `{offers:[{offer_id, order_id, ...}]}` |
| `POST /api/riders/:id/offers/:offerId/accept` | 200 / 410 `OFFER_EXPIRED` / 409 |
| `POST /api/payments/webhook` | `X-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>` |
| `POST /api/support/ask` | `{question, order_id?}` |
| `POST /api/eval/actors` | test hook, needs `ENABLE_EVAL=true` |

Errors are always `{"error":{"code","message","details?","request_id"}}`.
Roles: customer, restaurant, rider, admin (JWT HS256). Register at `/api/auth/register`, login at `/api/auth/login`; admin is seeded from env.

## Design answers (walkthrough)

**How double assignment is prevented** (defence in depth, `src/dispatch.js`):
1. Dispatch only runs in the queue worker; jobs are unique per `(type, order)` so one order is never dispatched concurrently.
2. Every read-check-write runs in `BEGIN IMMEDIATE` (single writer lock).
3. Assignment is compare-and-set: `UPDATE orders SET rider_id=? WHERE id=? AND rider_id IS NULL AND status='READY'`; capacity is
   `UPDATE users SET load=load+1 WHERE id=? AND load<capacity`. Both must affect exactly 1 row or the transaction rolls back.
4. The schema enforces it independently: partial unique indexes allow one `PENDING` and one `ACCEPTED` offer per order, and `CHECK(load <= capacity)` rejects over-capacity riders.
`GET /api/admin/invariants` re-verifies all of this from the data. The race test fires duplicate and "stolen" accepts in parallel.
On Postgres the same statements work unchanged (`SELECT ... FOR UPDATE SKIP LOCKED` for job claiming).

**Rider accepts after the timeout:** the offer lasts 30 s (`OFFER_TTL_MS`). A job at `expires_at` marks it `EXPIRED` and re-dispatches to the next rider.
`accept` additionally checks the deadline itself, so even if the expiry job has not run yet the late accept gets `410 OFFER_EXPIRED`, is recorded, and never assigns the order.
Re-accepting an already accepted offer is idempotent (200). A rider also gets no offer beyond their free capacity (`load + open offers < capacity`).

**How location writes scale:** a ping is O(1) in memory (Map + uniform grid index, same idea as Redis GEO/geohash buckets) and returns 202 with no DB round trip.
Dirty riders are flushed to SQLite in one transaction per second (write-behind), so 100k pings/min become ~60 batched writes/min.
Nearest-rider queries only scan grid cells overlapping the radius. Riders silent > 60 s are marked offline, removed from the index and their open offers move on.
To scale out: replace `GeoIndex` with Redis `GEOADD/GEOSEARCH` (per-city shard) and run workers on Postgres; the interfaces are isolated in `locations.js`.

**Payments:** signature is verified in constant time over the raw body; bad signature → 401, timestamp older than 5 min → 400 (replay window),
amount ≠ order total → 422. Event ids are stored: a replayed event returns 200 `duplicate:true` with no side effects. Only after `payment.succeeded` is the order `ACCEPTED`
(restaurant accept before payment → 402). `POST /api/payments/mock/pay` plays the mock provider and delivers a signed event to the webhook.

**ETA:** live = rider→restaurant→customer distance (haversine × 1.3 detour) at a blended speed (config + reported `speed_kmh`) plus pickup buffer; after pickup, rider→customer only. Before assignment it is an estimate (`basis: "estimated"`).

**AI support:** `POST /api/support/ask` exposes tools `get_order_status`, `get_live_tracking`, `get_order_timeline`, `analyze_delay` that read live DB state and enforce ownership.
With `ANTHROPIC_API_KEY` the model must answer from tool results (system prompt forbids guessing); without it a rule-based planner calls the same tools and fills templates from their output.
Responses include `grounded_on` (every tool call + output). Unknown or foreign orders answer "couldn't find". The LLM path follows the Messages API tool-use loop but was not exercised against the live API in my tests; the rule path is covered by tests.
Delay reasons for ops (`GET /api/ops/delays`, admin) come from a deterministic classifier (`PAYMENT_DELAY`, `RESTAURANT_PREP_DELAY`, `NO_RIDER_AVAILABLE`, `RIDER_NOT_RESPONDING`, `DISPATCH_DELAY`, `RIDER_PICKUP_DELAY`, `TRANSIT_DELAY`, `RIDER_OFFLINE`).

See also: [docs/LEARNING.md](docs/LEARNING.md) (learning guide).

## Bonus features (working)
* **Batching:** a rider already collecting from the same restaurant gets a 0.5× distance score for a second order (`offer.batched: true`), capacity permitting.
* **Surge-aware assignment:** search radius grows (up to 2×) when READY orders outnumber online riders; `GET /api/admin/stats` shows `surge_factor`.
* **Rate limiting:** per-user/IP token bucket (429 + `Retry-After`), separate stricter bucket for location pings.

## Tests and simulator
`npm test`: auth/errors, idempotency (20 parallel duplicates → 1 order), state machine, forged/stale/replayed webhooks, nearest-rider + timeout + late accept,
capacity, **race test (40 riders, 120 orders, duplicate and stolen accepts)**, offline detection, batching, SSE tracking with shrinking ETA, support, delay classifier, rate limit.
Simulator run on this code (100 riders, 300 orders over 60 s, 8% of offers ignored to force timeouts): 300/300 delivered, 0 double assignments, 0 over-capacity, dispatch p50 ≈ 0.3 s, server invariants OK.

## Known limits
SQLite means a single instance (single writer); fine for the 50k orders/day target on one node, and the SQL is portable to Postgres for scaling out. Orders paid after cancellation go to `REFUND_PENDING` (no real refund call).

## Web client
React app in `client/`, **no build step**. The Express server serves `client/index.html` and converts `.jsx` files to JS on request (`src/webclient.js`, using `sucrase`); React and Leaflet load from a CDN through the import map in `client/index.html` (internet needed).
Roles: customer (menu, checkout, mock payment, live map + ETA, support chat), restaurant (order board), rider (offers with 30s countdown, simulated or GPS location), admin (ops, delay reasons, dispatch invariants).
```bash
npm start      # http://localhost:3000  (use `npm run dev` to auto-restart on backend changes; refresh the browser for client changes)
```
Added for the client: `GET /api/orders` (role-scoped list, `?status=A,B&limit=n`). The sign-in page has one-click demo accounts; open customer, restaurant and rider in separate tabs.
