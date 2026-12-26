# Tomato Live

A small food delivery backend: customers place orders, restaurants prepare them, riders get offers, and the customer follows the order live on a map.

Built with Node 22, Express and SQLite. Live tracking uses Server-Sent Events. There is also a simple web client for all four roles (customer, restaurant, rider, admin).

## Run it

```bash
npm install
npm start        # http://localhost:3000
npm test         # integration tests
```

API docs are served at `/docs` (OpenAPI JSON at `/openapi.json`).

To try the whole flow, copy `.env.example` to `.env`, set `SEED_DEMO=true`, and open three browser tabs. Sign in as the demo customer, restaurant and rider (the sign-in page has buttons for them). The customer places an order and pays with the mock payment, the restaurant accepts it and marks it ready, the rider accepts the offer within 30 seconds, and the customer sees the rider move on the map.

Demo accounts all use the password `tomato-demo-123` and emails like `customer@demo.tomato.live`, `rider@demo.tomato.live`, `nawabi@demo.tomato.live`.

To load-test it, start the server with `ENABLE_EVAL=true` and run:

```bash
npm run simulate -- --riders 100 --orders 300 --duration 60 --speedup 40
```

## Main endpoints

| Endpoint | What it does |
|---|---|
| `POST /api/auth/register`, `POST /api/auth/login` | Sign up and log in (JWT) |
| `POST /api/orders` | Place an order. Send an `Idempotency-Key` header. The total is calculated on the server |
| `POST /api/orders/:id/status` | Move an order to its next status (rules depend on the role) |
| `GET /api/orders/:id/track` | Live updates over SSE: status, payment, rider location, ETA |
| `POST /api/riders/:id/location` | Rider location ping |
| `POST /api/riders/:id/offers/:offerId/accept` | Rider accepts an offer |
| `POST /api/payments/webhook` | Payment provider callback, checked with an HMAC signature |
| `POST /api/support/ask` | Ask a question about an order |

Errors always look like `{"error": {"code", "message", "request_id"}}`.

## Configuration

Set these in `.env` (see `.env.example`). The ones you need to change for a real deploy are `JWT_SECRET` and `WEBHOOK_SECRET`.

| Variable | Purpose |
|---|---|
| `PORT`, `DB_PATH` | Port and SQLite file location |
| `JWT_SECRET` | Signs login tokens |
| `WEBHOOK_SECRET` | Verifies payment webhooks |
| `SEED_DEMO` | Creates the demo accounts on startup |
| `ENABLE_EVAL` | Turns on a test hook used by the simulator |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Optional admin account |
| `ANTHROPIC_API_KEY` | Optional. Lets the support endpoint use an LLM; without it a rule-based version answers from the same data |

A `render.yaml` is included for deploying on Render. On the free plan the database resets on every deploy, and the seed recreates the demo accounts.

## How it works

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design: order states, the job queue, how double assignment is prevented, location handling, payments, ETA and the support endpoint.

## Tests

`npm test` covers login and errors, duplicate order requests, the order state machine, bad or replayed webhooks, nearest-rider choice, offer timeouts and late accepts, rider capacity, a race test with 40 riders and 120 orders, offline riders, order batching, SSE tracking, support answers and rate limiting.

My simulator run (100 riders, 300 orders over 60 seconds, with 8% of offers ignored on purpose): all 300 orders were delivered, with no double assignments and no riders over capacity.

## Limits

- SQLite allows one writer, so this runs as a single instance. The SQL is plain enough to move to Postgres later.
- If an order is paid after it was cancelled it goes to `REFUND_PENDING`, but no real refund is made.
- The LLM path of the support endpoint has not been tested against the live API. The rule-based path is covered by tests.
- The web client loads React and Leaflet from a CDN, so it needs internet access.
