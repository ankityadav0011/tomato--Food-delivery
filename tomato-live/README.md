# Tomato Live

Order dispatch and live tracking backend. Node.js, Express, MongoDB, Redis, BullMQ, SSE.

- **Live Backend API:** https://tomato-food-delivery-4vfu.onrender.com
- **API docs:** https://tomato-food-delivery-4vfu.onrender.com/docs
- **Live Frontend URL:** https://tomato-food-delivery-1-7xt2.onrender.com/
- **Demo frontend:** in [`frontend/`](frontend/)

## Architecture

```
clients ──HTTP──► Express API ──► MongoDB   (users, orders, offers: source of truth)
                     │     └────► Redis     (rider GEO index, queue, pub/sub, rate limits)
                     │                │
                     │          BullMQ worker (offers, 30s timeouts, sweeper)
                     ▼                │
                 SSE stream ◄── Redis pub/sub
```

```
src/
  server.js  app.js  config/  db/  models/  middleware/  utils/  docs/
  modules/
    auth/ eval/ orders/ riders/ dispatch/ tracking/ payments/ support/ admin/
scripts/simulator.js
tests/
```

## Run

With Docker: `docker compose up --build`

Without Docker (needs Redis, and MongoDB running as a replica set):

```bash
mongod --replSet rs0 --dbpath ./data      # once: mongosh --eval "rs.initiate()"
cp .env.example .env
npm install
npm start
npm test                                   # uses database tomato_test and Redis db 1
ORDERS=300 RIDERS=100 npm run simulate     # against BASE_URL, default localhost:3000
```

## Check the deployed API

`check.js` tests the requirements against a running server and prints PASS or FAIL. It takes about 3 minutes and needs Node 22 and `ENABLE_EVAL_HOOKS=true` on the server.

```bash
# macOS / Linux
BASE_URL=https://tomato-food-delivery-4vfu.onrender.com node check.js
```

```powershell
# Windows PowerShell
$env:BASE_URL="https://tomato-food-delivery-4vfu.onrender.com"; node check.js
```

Admin checks are skipped without the admin login.

## Demo frontend

A separate page with customer, restaurant and rider panels and live tracking. In `frontend/`, run `npm start` and open http://localhost:5173. Set `BACKEND_URL` to use a deployed backend. Its Pay button simulates the payment provider by sending a signed webhook from the frontend server.

## API

| Method and path | Who |
|---|---|
| `POST /api/auth/register`, `/login` | anyone |
| `POST /api/orders` (header `Idempotency-Key`) | customer |
| `GET /api/orders`, `GET /api/orders/:id` | people on the order, admin |
| `POST /api/orders/:id/status` `{ "status": "READY" }` | see state machine |
| `GET /api/orders/:id/track` (SSE) | people on the order, admin |
| `POST /api/riders/:id/location` `{ "lat", "lng" }` | rider |
| `GET /api/riders/:id/offers`, `/orders` | rider, admin |
| `POST /api/riders/:id/offers/:offerId/accept` | rider |
| `POST /api/payments/webhook` | signed |
| `POST /api/support/ask` `{ "question", "order_id"? }` | customer |
| `GET /api/admin/delays`, `/surge` | admin |
| `POST /api/eval/actors` | only if `ENABLE_EVAL_HOOKS=true` |

Create order body:

```json
{ "restaurant_id": "…", "items": [{ "name": "Biryani", "qty": 2 }], "drop": { "lat": 28.61, "lng": 77.21 } }
```

`drop` defaults to the customer's saved location. Menu prices override client prices. An item that is not on the menu uses the given `price`, or 100.

Errors always look like `{ "error": { "code", "message", "details" } }`.

### Tracking events

Authenticate with `Authorization: Bearer <token>` or `?token=` (browser `EventSource`).
Events: `snapshot`, `status`, `location`, `eta`. The stream closes after `DELIVERED` or `CANCELLED`.

## State machine

| From | To | Who |
|---|---|---|
| PLACED | ACCEPTED (needs payment) | restaurant, admin |
| ACCEPTED | READY | restaurant, admin |
| READY | PICKED_UP (needs rider) | assigned rider, admin |
| PICKED_UP | DELIVERED | assigned rider, admin |
| PLACED | CANCELLED | customer, restaurant, admin |
| ACCEPTED | CANCELLED | restaurant, admin |
| READY | CANCELLED | admin |

Cancelling a paid order marks it `REFUND_DUE`.

## Design decisions

**No double assignment.** Each rider has a `load` counter (pending offers plus carried orders) that only increases through `load < capacity`. An order gets a rider only while `riderId` is null. Offer, order and rider change in one transaction. Partial unique indexes allow one pending and one accepted offer per order.

**Late accept.** Accept requires `status = PENDING` and `expiresAt > now`, so it returns `409 OFFER_EXPIRED` even if the timeout job is delayed.

**Lost jobs.** A sweeper expires overdue offers and re-queues waiting orders every 3 seconds. Orders waiting more than 20 minutes stop being dispatched and show up in `/api/admin/delays`.

**Location writes.** A ping touches only Redis (one pipeline, no database query). Silent riders are pruned after 60 seconds. To scale further, shard the GEO keys by city or zone.

**Payments.** HMAC over the raw body, constant-time comparison, 5 minute tolerance, unique event id. A repeated event returns `200 {"duplicate": true}` and changes nothing.

**AI support.** The model reads data only through tools scoped to the logged-in customer. Status and delay reason in the response come from the database. Model text that claims a state the order has not reached is replaced by a template. If one Gemini model is busy, another is tried; if all fail, a template answers from the same data. Delay reasons are rule-based.

**Bonus.** Batching (same restaurant, nearby drops, small extra distance), surge-aware assignment (wider radius and longer batching detour when waiting orders exceed free slots), Redis rate limiting (try `POST /api/support/ask` more than 20 times a minute to see `429`).

## Deploy (Render + MongoDB Atlas)

1. Create a free MongoDB Atlas cluster, add a database user, allow network access, copy the connection string.
2. Create a Redis instance with eviction policy `noeviction`.
3. Create a Render web service from this repo (runtime Docker).
4. Set `MONGO_URL`, `REDIS_URL`, `JWT_SECRET`, `WEBHOOK_SECRET=whsec_aiopen_r2_test`, `ENABLE_EVAL_HOOKS=true`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `GEMINI_API_KEY`.
5. Free web services sleep when idle: point an uptime monitor at `/health` every 10 minutes.
