# Architecture

Tomato Live is one Node process. It serves the HTTP API, runs a background worker, keeps live rider locations in memory, and stores everything else in SQLite.

```
Client ──► Express API ──► SQLite (users, orders, offers, jobs, events)
                │                         ▲
                │ order becomes READY     │
                ▼                         │
           jobs table ──► worker ──► dispatcher
Rider pings ──► location service (in memory, saved in batches)
                │
                └──► tracking ──► SSE stream to the customer
Payment webhook ──► signature check ──► mark order paid
```

## Code layout

| File | Job |
|---|---|
| `app.js` | Express routes and middleware |
| `auth.js` | Registration, login, JWT, role checks |
| `orders.js` | Creating orders and the status rules |
| `queue.js` | Job queue stored in the database, and the worker loop |
| `dispatch.js` | Making, accepting and expiring offers |
| `locations.js`, `geo.js` | Rider locations, nearest-rider search |
| `tracking.js`, `bus.js` | ETA calculation and SSE updates |
| `payments.js` | Webhook handling |
| `support.js` | Support answers and the delay classifier |
| `ratelimit.js` | Request limits |
| `db.js` | Schema and the transaction helper |

## Order lifecycle

An order moves through `PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`. It can be `CANCELLED` from any state before delivery. The allowed moves are listed in one place (`TRANSITIONS` in `orders.js`), and anything else returns `409 INVALID_TRANSITION`. Each move is also limited by role: only the restaurant that owns the order can accept it or mark it ready, only the assigned rider can pick it up or deliver it, and a customer can cancel until it is ready. A restaurant cannot accept an order that is not paid yet (`402`).

Creating an order is idempotent. The client sends an `Idempotency-Key`, and the pair (user, key) is stored. The same key with the same body returns the original order, and the same key with a different body is rejected. The insert happens inside a transaction, so twenty parallel requests still make only one order.

## Dispatch

Dispatching never runs inside an HTTP request. When an order becomes `READY`, a job is added to the `jobs` table. A worker polls the table, claims due jobs, and retries failed ones with backoff. Jobs are unique per type and order, so an order cannot be dispatched twice at the same time. Because the queue lives in the database, queued jobs survive a restart.

The dispatcher picks the nearest online rider who has free capacity and creates an offer. The offer lasts 30 seconds. A second job runs when it expires, marks it `EXPIRED` and offers the order to the next rider. The accept endpoint also checks the deadline itself, so a late accept gets `410 OFFER_EXPIRED` even if the expiry job has not run yet.

Two extras are in place: a rider already collecting from the same restaurant gets a distance discount for a second order, and the search radius grows when there are more ready orders than online riders.

### Avoiding double assignment

An order must never go to two riders. There are four layers, so a bug in one does not break the rule.

1. Only the worker dispatches, and jobs are unique per order.
2. Each check-and-write runs inside `BEGIN IMMEDIATE`, which takes the single write lock.
3. Assignment is a compare-and-set update: `UPDATE orders SET rider_id = ? WHERE id = ? AND rider_id IS NULL AND status = 'READY'`. Rider capacity uses `UPDATE users SET load = load + 1 WHERE id = ? AND load < capacity`. If either changes zero rows, the transaction rolls back.
4. The schema enforces it as well: partial unique indexes allow only one pending and one accepted offer per order, and `CHECK (load <= capacity)` rejects an over-full rider.

`GET /api/admin/invariants` re-checks these rules from the stored data, and the race test sends duplicate and competing accepts at the same time.

## Rider locations

A location ping updates a `Map` and a grid index in memory and returns `202` straight away, with no database call. Riders that changed are written to SQLite once a second in one transaction, so many pings turn into a few writes. A nearest-rider search only looks at the grid cells that overlap the search radius. A rider silent for more than 60 seconds is marked offline, removed from the index, and their open offers move on to someone else.

The location code sits behind a small interface in `locations.js`. To run several servers, the in-memory index could be replaced by Redis geo commands.

## Live tracking

The customer opens `GET /api/orders/:id/track`, which is an SSE stream. It first sends a `snapshot`, then events for `status`, `payment`, `dispatch`, `assigned`, `location` and `eta`. Events travel through a small in-process pub/sub (`bus.js`) keyed by order id. Browsers cannot set headers on `EventSource`, so the endpoint also accepts the token as `?access_token=`.

ETA is the distance rider → restaurant → customer (haversine distance times 1.3 for detours) at an average speed, plus a pickup buffer. After pickup it is only rider → customer. Before a rider is assigned, the ETA is marked as an estimate.

## Payments

The webhook checks an HMAC-SHA256 signature over the raw request body using a constant-time comparison. A bad signature gets `401`, a timestamp older than five minutes gets `400` (replay protection), and an amount that does not match the order total gets `422`. Event ids are stored, so a repeated event returns `200` with `duplicate: true` and changes nothing. The order is only accepted after `payment.succeeded`. The mock payment endpoint sends a signed event to this same webhook.

## Support endpoint

`POST /api/support/ask` answers questions about an order using four read-only tools: order status, live tracking, order timeline, and delay analysis. Each tool checks that the caller owns the order. With `ANTHROPIC_API_KEY` set, an LLM is asked to answer using only the tool results. Without it, a rule-based planner calls the same tools and fills in text templates. Every answer includes `grounded_on`, which lists the tool calls it used. A separate classifier labels delays (payment, restaurant prep, no rider available, rider not responding, and so on) for the admin view.

## Data

Tables: `users`, `orders`, `idempotency`, `offers`, `jobs`, `payment_events`, `order_events`. Orders are indexed by status, customer and rider. The `offers` and `jobs` tables use partial unique indexes for the rules above.

## Scaling

Today this is a single instance, because SQLite has one writer. To scale out, I would move to Postgres (job claiming with `FOR UPDATE SKIP LOCKED`), put the location index in Redis, and replace the in-process event bus with Redis pub/sub so that SSE works across servers.
