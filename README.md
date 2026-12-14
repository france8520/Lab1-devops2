# Microservices Lab — Node.js + MySQL

A small online shop built as microservices (DevOps 2026 · Module 3–4 lab).
The **API Gateway** is the only public entry point. Behind it, three services talk to each
other over HTTP, and each one owns its own database (**Database-per-Service**).

```mermaid
flowchart TB
  client[Client: Postman / Web] --> gw["API Gateway :8080<br/>routing · JWT · rate limit · X-Request-Id · health"]
  gw -->|/api/products| product[Product Service :3001]
  gw -->|/api/cart| cart[Cart Service :3002]
  gw -->|/api/orders| order[Order Service :3003]
  cart -->|price / stock| product
  order -->|read cart| cart
  order -->|"reserve / release stock (/internal)"| product
  product --- pdb[(product_db)]
  cart --- cdb[(cart_db)]
  order --- odb[(order_db)]
```

| Service | Port | Database | Tables |
|---|---|---|---|
| API Gateway | 8080 | — | — (route table, demo users, JWT secret) |
| Product Service | 3001 | `product_db` | `products`, `stock_reservations` |
| Cart Service | 3002 | `cart_db` | `cart_items` |
| Order Service | 3003 | `order_db` | `orders`, `order_items` |

Stack: Node.js 20+, Express 4, `mysql2/promise`, MySQL 8, JWT, Docker Compose.

## Test status

| Check | Result |
|---|---|
| `docker compose up -d --build` | all 5 containers `healthy` — see [docs/docker-test-results.md](docs/docker-test-results.md) |
| `node tests/e2e.mjs` against Docker Compose (MySQL 8.4) | **26 passed, 0 failed** |
| `node tests/e2e.mjs` with the services run locally (MySQL 8.0) | **26 passed, 0 failed** |
| Step 5.6 experiments, Docker (`docker compose stop/start product-service`) | 2–5 as expected; 1 gives `504` at first because DNS for a stopped container takes 5 s here — see [docs/step-5.6-results-docker.md](docs/step-5.6-results-docker.md) and the explanation in [docs/docker-test-results.md](docs/docker-test-results.md) |
| Step 5.6 experiments, local processes | all 5 behave as expected — see [docs/step-5.6-results.md](docs/step-5.6-results.md) |
| Checkpoints not in e2e (unpublished ports, 11 logins → 429, expired token, MySQL down → 503) | all pass in Docker — see [docs/docker-test-results.md](docs/docker-test-results.md) |

---

## Run it — option A: Docker Compose

Requires Docker Desktop with `docker compose` v2.

```bash
cp .env.example .env          # Windows PowerShell: copy .env.example .env
docker compose up -d --build
docker compose ps             # wait until every container is "healthy"
node tests/e2e.mjs            # expect: 26 passed, 0 failed
```

- Only the gateway publishes a port (**8080**). The three services are reachable only on the internal
  `backend` network, which is what makes the `X-User-Id` header set by the gateway trustworthy.
- MySQL runs in a container and is published on host port **3307** for Workbench/DBeaver. If a local MySQL
  already uses 3307, set `MYSQL_HOST_PORT` in `.env` (for example `MYSQL_HOST_PORT=3308`).
- `db/init/01-init.sql` runs only on the first start of a new volume. To start over: `docker compose down -v`.
- Useful: `docker compose logs -f gateway` (JSON access log, one line per request).

## Run it — option B: locally without Docker

Requires Node.js 20+ and MySQL 8 listening on `localhost:3306`.

**1. Create the databases and users** (once, as MySQL root):

```bash
mysql -uroot -p < db/init/01-init.sql
```

On Windows PowerShell, `<` does not work; use:

```powershell
mysql -uroot -p -e "source db/init/01-init.sql"
```

This creates `product_db`, `cart_db`, `order_db` and one user per database
(`product_user`/`product_pass`, `cart_user`/`cart_pass`, `order_user`/`order_pass`).
Each service creates its own tables on startup, and Product Service seeds 5 products.

**2. Install dependencies** (once):

```bash
cd product-service && npm install && cd ..
cd cart-service    && npm install && cd ..
cd order-service   && npm install && cd ..
cd gateway         && npm install && cd ..
```

**3. Start the four services**, each in its own terminal, from the project root:

```bash
cd product-service && npm run dev   # :3001
cd cart-service    && npm run dev   # :3002
cd order-service   && npm run dev   # :3003
cd gateway         && npm run dev   # :8080
```

If your MySQL is not on port 3306, set `DB_PORT` before starting a service
(bash: `DB_PORT=3307 npm run dev`, PowerShell: `$env:DB_PORT=3307; npm run dev`).

**4. Check it:**

```bash
curl http://localhost:8080/health   # all three services "UP"
node tests/e2e.mjs                  # expect: 26 passed, 0 failed
```

---

## Demo users

Plain-text demo users live in [gateway/src/config.js](gateway/src/config.js) (lab only — a real system would
have an Auth Service with hashed passwords).

| username | password | role |
|---|---|---|
| alice | alice123 | user |
| bob | bob123 | user |
| admin | admin123 | admin |

```bash
curl -s -X POST http://localhost:8080/auth/login \
  -H 'Content-Type: application/json' -d '{"username":"alice","password":"alice123"}'
# -> {"accessToken":"<JWT>","tokenType":"Bearer","expiresIn":"1h"}
```

PowerShell:

```powershell
$t = (Invoke-RestMethod -Method Post http://localhost:8080/auth/login -ContentType 'application/json' -Body '{"username":"alice","password":"alice123"}').accessToken
Invoke-RestMethod http://localhost:8080/api/cart -Headers @{ Authorization = "Bearer $t" }
```

## API (through the gateway, port 8080)

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/auth/login` | public | `{ username, password }` → JWT. Limited to 10 attempts/min per IP |
| GET | `/auth/me` | user | claims of the current token |
| GET | `/health` | public | aggregated readiness: `200 UP` or `503 DEGRADED` with every service's status |
| GET | `/healthz` | public | gateway liveness (used by the Docker health check) |
| GET | `/api/products` | public | `?q=` name search, `?limit=` (max 100), `?offset=` |
| GET | `/api/products/:id` | public | |
| POST | `/api/products` | admin | `{ name, price, stock?, description? }` → 201 |
| PUT | `/api/products/:id` | admin | partial update of any of those fields |
| DELETE | `/api/products/:id` | admin | 204 |
| GET | `/api/cart` | user | items enriched with name/price from Product Service; `degraded: true` if it is down |
| POST | `/api/cart/items` | user | `{ productId, qty }` → 201; 409 if more than the stock |
| PATCH | `/api/cart/items/:productId` | user | `{ qty }`; `qty: 0` removes the item |
| DELETE | `/api/cart/items/:productId` | user | 204 |
| DELETE | `/api/cart` | user | empty the cart |
| POST | `/api/orders` | user | place an order from the cart (Saga, below). Optional headers: `Idempotency-Key`, `X-Simulate-Payment: fail` |
| GET | `/api/orders` | user | the caller's orders |
| GET | `/api/orders/:id` | user | 404 if the order belongs to someone else |
| POST | `/api/orders/:id/cancel` | user | cancel a `CONFIRMED` order and release its stock |

Errors use one JSON format: `{ "error": "CODE", "details": [...] }`.
`/internal/stock/*` on Product Service is for Order Service only and cannot be reached through the gateway.

## How it works

**Gateway** ([gateway/src](gateway/src)) — a declarative route table in `config.js`; every request gets an
`X-Request-Id` that is forwarded to the services; the JWT is verified at the gateway, which then sets
`X-User-Id` / `X-User-Role` itself. Only allow-listed headers are forwarded, so a client cannot forge
`X-User-Id`. A path-traversal guard blocks things like `/api/products/../internal/...`. Rate limit:
100 requests/min per IP.

**Resilience** (`src/lib/http.js` in Cart and Order Service) — 2-second timeout on every call; only
idempotent requests are retried (GET, or calls marked `retry: true`), with 100 ms then 200 ms backoff;
after 3 failures in a row the circuit opens and calls fail instantly for 10 seconds, then one trial request
is let through (half-open).

**`POST /orders` Saga** ([order-service/src/index.js](order-service/src/index.js)) — 1 read cart →
2 create a `PENDING` order → 3 reserve stock → 4 payment (simulated) → 5 `CONFIRMED` + clear the cart.
Every failure after stock is reserved runs the compensation (release the stock):

| Step that fails | Order ends as | Compensation | HTTP |
|---|---|---|---|
| Cannot read cart / prices unavailable / cart empty | not created | none | 502 / 503 / 400 |
| Reserve returns 409 | `FAILED` (`INSUFFICIENT_STOCK`) | none: reserve already rolled back | 409 |
| Product Service down or timeout | `FAILED` (`PRODUCT_SERVICE_UNAVAILABLE`) | release just in case | 503 |
| Payment fails (`X-Simulate-Payment: fail`) | `FAILED` (`PAYMENT_DECLINED`) | release the stock | 402 |
| Clearing the cart fails | still `CONFIRMED` | none: logged (best effort) | 201 |

**Idempotency** — sending the same `Idempotency-Key` again returns the same order (`200` with
`Idempotent-Replayed: true`) instead of creating a second one. This relies on
`UNIQUE KEY (user_id, idempotency_key)` on `orders` plus catching `ER_DUP_ENTRY` for two identical requests
that arrive at the same moment. Stock reserve/release are idempotent per order (`stock_reservations` table).

## Tests

```bash
node tests/e2e.mjs                             # 26 checks through the gateway (GATEWAY_URL overrides the default)
node tests/step-5.6-experiments.mjs --docker   # Step 5.6 experiments on the running Compose stack
node tests/step-5.6-experiments.mjs            # Step 5.6 experiments, local processes
```

`tests/step-5.6-experiments.mjs` stops and restarts Product Service to exercise the circuit breaker, the Saga
compensation and the Idempotency-Key.

- `--docker` uses the stack started with `docker compose up -d` (`docker compose stop|start product-service`,
  `docker compose exec cart-service wget -qO- localhost:3002/health`) and writes
  [docs/step-5.6-results-docker.md](docs/step-5.6-results-docker.md).
- Without `--docker` it starts the four services itself, so nothing else may be using ports 3001–3003 or
  8080, and writes [docs/step-5.6-results.md](docs/step-5.6-results.md).

The gateway keeps its rate-limit counters in memory: after 11 wrong logins, or right after another full test
run, wait a minute (or `docker compose restart gateway`) before running e2e again.

## Configuration

| Variable | Used by | Default |
|---|---|---|
| `PORT` | every service | 3001 / 3002 / 3003 / 8080 |
| `DB_HOST`, `DB_PORT` | product, cart, order | `localhost`, `3306` |
| `DB_USER`, `DB_PASSWORD`, `DB_NAME` | product, cart, order | `<service>_user`, `<service>_pass`, `<service>_db` |
| `PRODUCT_SERVICE_URL` | cart, order, gateway | `http://localhost:3001` |
| `CART_SERVICE_URL` | order, gateway | `http://localhost:3002` |
| `ORDER_SERVICE_URL` | gateway | `http://localhost:3003` |
| `JWT_SECRET` | gateway | `change-me-in-production` (Compose: from `.env`) |
| `JWT_EXPIRES_IN` | gateway | `1h` |
| `UPSTREAM_TIMEOUT_MS` | gateway | `5000` |
| `RATE_LIMIT_MAX`, `LOGIN_RATE_LIMIT_MAX` | gateway | `100`, `10` per minute per IP |
| `MYSQL_ROOT_PASSWORD`, `MYSQL_HOST_PORT` | Docker Compose (`.env`) | `rootpass`, `3307` |

## Project structure

```
microservices-lab/
├── docker-compose.yml
├── .env.example
├── db/init/01-init.sql      # creates product_db, cart_db, order_db + one user each
├── gateway/                 # :8080  route table, JWT, rate limit, proxy, aggregated health
├── product-service/         # :3001  CRUD + internal stock reserve/release
├── cart-service/            # :3002  cart, enriched from Product Service
├── order-service/           # :3003  orders, Saga, Idempotency-Key, cancel
├── tests/e2e.mjs            # 26 automated checks
├── tests/step-5.6-experiments.mjs
└── docs/
    ├── docker-test-results.md        # Compose run: e2e, Step 5.6 notes, extra checkpoints
    ├── step-5.6-results-docker.md
    └── step-5.6-results.md           # local-process run
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| `ER_ACCESS_DENIED_ERROR` | `01-init.sql` was not run, or the users already existed with another password (`CREATE USER IF NOT EXISTS` keeps the old one). As root: `ALTER USER 'product_user'@'%' IDENTIFIED BY 'product_pass';` (same for cart/order). In Docker: `docker compose down -v`, then up again |
| `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` | MySQL 8 `caching_sha2_password` without SSL; the pools already set `allowPublicKeyRetrieval: true` (lab only) |
| `ECONNREFUSED 127.0.0.1:3306` inside a container | use the service name: `DB_HOST=mysql` |
| Port 3306, 3307 or 8080 already in use | change the left side of `ports:` (or `MYSQL_HOST_PORT` in `.env`) |
| Gateway returns `503 SERVICE_UNAVAILABLE` | the target service is not running: `docker compose ps`, `docker compose logs <service>` |
| JWT rejected after a restart | `JWT_SECRET` changed or the token expired: log in again |
