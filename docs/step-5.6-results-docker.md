# Step 5.6 · Break it on purpose — results

Run on 2026-12-14T01:50:56.702Z · Docker Compose stack: `docker compose stop|start product-service`, circuit read with `docker compose exec cart-service wget -qO- localhost:3002/health`.
Setup: alice's cart holds product 1 × 2. Gateway = http://localhost:8080.

## 1. `docker compose stop product-service`, call /health, /api/cart, /api/orders

| Request | HTTP | Time | Body |
|---|---|---|---|
| GET /health | 503 | 1507 ms | `{"gateway":"UP","status":"DEGRADED","services":{"product":{"status":"DOWN","latencyMs":1500},"cart":{"status":"UP","latencyMs":1},"order":{"status":"UP","latencyMs":1}}}` |
| GET /api/cart | 504 | 5009 ms | `{"error":"GATEWAY_TIMEOUT","service":"cart"}` |
| POST /api/orders | 504 | 5009 ms | `{"error":"GATEWAY_TIMEOUT","service":"order"}` |

Cart Service's circuit to Product Service after step 1: **CLOSED**

## 2. Call GET /api/cart 3 more times, then check the circuit

| Request | HTTP | Time | Body |
|---|---|---|---|
| GET /api/cart #1 | 504 | 5006 ms | `{"error":"GATEWAY_TIMEOUT","service":"cart"}` |
| GET /api/cart #2 | 200 | 13 ms | `{"userId":"u1","items":[{"productId":1,"qty":2,"available":null}],"total":0,"degraded":true}` |
| GET /api/cart #3 | 200 | 6 ms | `{"userId":"u1","items":[{"productId":1,"qty":2,"available":null}],"total":0,"degraded":true}` |

`docker compose exec cart-service wget -qO- localhost:3002/health` → `{"service":"cart-service","status":"UP","db":"UP","productCircuit":"OPEN"}`

Next GET /api/cart while OPEN → HTTP 200 in **6 ms** · `{"userId":"u1","items":[{"productId":1,"qty":2,"available":null}],"total":0,"degraded":true}`

## 3. `docker compose start product-service`, wait 10 s, call again

Circuit right after Product Service is back (before 10 s): **CLOSED**

| Request | HTTP | Time | Body |
|---|---|---|---|
| GET /api/cart (after 10 s) | 200 | 12 ms | `{"userId":"u1","items":[{"productId":1,"qty":2,"name":"Mechanical Keyboard","price":2490,"subtotal":4980,"available":true}],"total":4980,"degraded":false}` |

Circuit after that call: **CLOSED**

## 4. Order with X-Simulate-Payment: fail → stock must come back

| Request | HTTP | Time | Body |
|---|---|---|---|
| POST /api/orders (payment fail) | 402 | 51 ms | `{"id":4,"user_id":"u1","status":"FAILED","total":4980,"idempotency_key":null,"failure_reason":"PAYMENT_DECLINED","created_at":"2026-12-14T01:51:34.000Z","updated_at":"2026-12-14T01:51:34.000Z","items":[{"productId":1,"name":"Mechanical Keyboard","unitPrice":2490,"qty":2}],"error":"PAYMENT_DECLINED"}` |

Stock of product 1: before **20** → after **20** (restored by compensation ✔)
Order 4: status **FAILED**, failure_reason **PAYMENT_DECLINED**

## 5. POST /api/orders twice with the same Idempotency-Key

Idempotency-Key: `exp5-1797213094447`

| Request | HTTP | Order id | Status | Idempotent-Replayed |
|---|---|---|---|---|
| 1st POST /api/orders | 201 | 5 | CONFIRMED | - |
| 2nd POST /api/orders | 200 | 5 | CONFIRMED | true |

Same id: **yes ✔** · stock 20 → 18 (deducted once: yes ✔)

Cleanup: order 5 cancelled (CANCELLED), stock back to 20, cart emptied.
