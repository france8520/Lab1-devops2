# Docker Compose test results

Run on 2026-12-14 · Docker Engine 29.9.3 (Linux VM), Docker Compose v5.7.0 · images: `mysql:8.4` (8.4.13),
`node:20-alpine` (Node v20.20.2) · test runner on the host: Node v26.

## Checkpoint 5 · `docker compose up -d --build`

```bash
cp .env.example .env
docker compose up -d --build
docker compose ps
```

All 5 containers reach `healthy`; only the gateway (8080) and MySQL (3307, for Workbench/DBeaver) are published:

```
SERVICE           IMAGE                               STATUS                    PORTS
cart-service      microservices-lab-cart-service      Up 8 minutes (healthy)    3002/tcp
gateway           microservices-lab-gateway           Up 8 seconds (healthy)    0.0.0.0:8080->8080/tcp, [::]:8080->8080/tcp
mysql             mysql:8.4                           Up 29 seconds (healthy)   0.0.0.0:3307->3306/tcp, [::]:3307->3306/tcp
order-service     microservices-lab-order-service     Up 8 minutes (healthy)    3003/tcp
product-service   microservices-lab-product-service   Up 2 minutes (healthy)    3001/tcp
```

## Checkpoint 5 · `node tests/e2e.mjs` against the Compose stack

**26 passed, 0 failed** — on the fresh stack, and again at the end after MySQL and Product Service had been
stopped and restarted by the experiments below.

```
E2E against http://localhost:8080

Level 3 · Gateway routing
  PASS  GET /health -> 200, all services UP
  PASS  GET /api/products (public) -> 200
  PASS  response has X-Request-Id
  PASS  unknown route -> 404
  PASS  /internal is not reachable through the gateway

Level 4 · Auth & access control
  PASS  GET /api/cart without token -> 401
  PASS  wrong login -> 401
  PASS  alice logs in and gets a token
  PASS  user creates product -> 403
  PASS  admin creates product -> 201
  PASS  validation: negative price -> 400
  PASS  X-User-Id cannot be forged (gateway uses the JWT)

Level 2 · Cart
  PASS  add item to cart -> 201
  PASS  add more than stock -> 409
  PASS  non-existent product -> 404
  PASS  cart has name/price from Product Service, total = 200

Level 5 · Saga & idempotency
  PASS  payment fails -> 402, order FAILED
  PASS  compensation restores stock (stock = 3)
  PASS  order succeeds -> 201 CONFIRMED
  PASS  stock drops to 1
  PASS  cart is cleared after ordering
  PASS  repeated Idempotency-Key -> same order (200)
  PASS  bob cannot see the order of alice -> 404
  PASS  stock runs out meanwhile -> 409 INSUFFICIENT_STOCK
  PASS  cancel order -> CANCELLED
  PASS  cancel releases stock (1 + 2 = 3)

Result: 26 passed, 0 failed
```

Note: the login rate limit (10/min per IP) is kept in the gateway's memory. Running e2e within a minute of
the 11-wrong-logins check below makes every login 429; wait a minute or `docker compose restart gateway`.

## Step 5.6 · Break it on purpose (Docker)

`node tests/step-5.6-experiments.mjs --docker` → [step-5.6-results-docker.md](step-5.6-results-docker.md)
(uses `docker compose stop|start product-service` and `docker compose exec cart-service wget -qO- localhost:3002/health`
as in the lab sheet). The local-process run is in [step-5.6-results.md](step-5.6-results.md).

| # | Experiment | Docker result |
|---|---|---|
| 1 | stop Product Service → `/health`, `/api/cart`, `/api/orders` | `/health` 503 `DEGRADED` (product `DOWN`) · `/api/cart` and `/api/orders` **504 `GATEWAY_TIMEOUT`** on the first calls (see below) |
| 2 | 3 more `GET /api/cart` → circuit | circuit **`OPEN`**; the next call answers `200 degraded:true` in **6 ms** ✔ |
| 3 | start Product Service, wait 10 s, call again | `200` with prices again, circuit **`CLOSED`** ✔ |
| 4 | order with `X-Simulate-Payment: fail` | `402`, order `FAILED`/`PAYMENT_DECLINED`, stock 20 → 20 (restored) ✔ |
| 5 | same `Idempotency-Key` twice | `201` then `200` + `Idempotent-Replayed: true`, same order id, stock deducted once ✔ |

### Why experiment 1 gives 504 in Docker but 200 `degraded` locally

Locally, a stopped service means `ECONNREFUSED`, which fails in ~1 ms. In this Docker setup a **stopped
container's name no longer resolves, and the lookup hangs for 5 s before failing with `EAI_AGAIN`**
(measured inside `cart-service`: `dns.lookup('product-service')` → `EAI_AGAIN` after 5008 ms;
`fetch(..., { signal: AbortSignal.timeout(2000) })` → `TimeoutError` after 2003 ms).

So every call from Cart to Product Service uses its full 2 s timeout. Cart's client retries a GET 3 times:
2 s + 0.1 s + 2 s + 0.2 s + 2 s ≈ **6.3 s, which is longer than the gateway's 5 s `UPSTREAM_TIMEOUT_MS`**, so the
gateway answers `504 GATEWAY_TIMEOUT` before Cart can return its degraded cart. Once the circuit has counted
3 failures and opens, Cart fails instantly and `GET /api/cart` is back to `200 degraded:true` in a few ms,
which is exactly what the circuit breaker is for. For the same reason the gateway's `/health` shows
`latencyMs: 1500` for product: its 1.5 s health-check timeout runs out while DNS is still waiting.

Lesson for the report: a caller's total retry budget (attempts × timeout + backoff) must be smaller than
the timeout of whoever calls it; here 6.3 s > 5 s only shows when failures are slow.

### Circuit breaker trace (only sequential `GET /api/cart`, nothing else in flight)

In the full experiment run the circuit already read `CLOSED` right after Product Service came back, before
the 10 s were over. A clean trace with nothing but sequential cart calls behaves exactly as specified, which
points to requests still in flight from experiment 1 (Order Service retrying `GET /cart`) completing once
Product Service was back:

```
  3.5s product stopped
  8.6s GET /api/cart #1 504 5009ms      circuit CLOSED
 13.9s GET /api/cart #2 504 5005ms      circuit CLOSED
 19.3s GET /api/cart #3 504 5006ms      circuit CLOSED
 24.7s GET /api/cart #4 504 5006ms      circuit OPEN    <- 3 failures counted
 25.1s .. 34.4s  no requests            circuit OPEN
 36.8s product started
 36.8s .. 49.9s  no requests            circuit OPEN    <- stays OPEN until a request arrives
 51.8s GET /api/cart after wait 200 16ms circuit CLOSED  <- half-open trial succeeded
```

## Checkpoints not covered by e2e

### A. Only the gateway is reachable from the host

| Request from the host | Result |
|---|---|
| GET localhost:3001/health | `ECONNREFUSED` |
| GET localhost:3002/health | `ECONNREFUSED` |
| GET localhost:3003/health | `ECONNREFUSED` |
| GET localhost:8080/healthz | 200 `{"status":"UP"}` |

### B. 11 wrong logins within 1 minute (Step 4.4)

Status codes: `401 401 401 401 401 401 401 401 401 401 429` ✔

### C. Expired token (Step 4.4)

A one-off gateway with `JWT_EXPIRES_IN=10s` on port 8081:

```bash
docker compose run -d --rm --no-deps --name gateway-jwt10s -e JWT_EXPIRES_IN=10s -p 8081:8080 gateway
```

Login on :8081 → `expiresIn: "10s"`; `GET /api/cart` right away → 200; after 11 s →
**401** `{"error":"UNAUTHORIZED","message":"Token expired"}` ✔

### D. Stop MySQL → Product Service `/health` 503 (Checkpoint 1)

- `docker compose stop mysql` → product-service `GET /health` (from inside its container) →
  **503** `{"service":"product-service","status":"DOWN","db":"DOWN"}` ✔
- Gateway `GET /health` → 503 `DEGRADED`, all three services `DOWN`
- `docker compose start mysql` → gateway `GET /health` → 200, all `UP` (the pools reconnect by themselves)
