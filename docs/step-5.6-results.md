# Step 5.6 · Break it on purpose — results

Run on 2026-12-13T14:31:24.760Z · local processes (no Docker): "stop product-service" = kill its Node process.
Setup: alice's cart holds product 1 × 2. Gateway = http://localhost:8080.

## 1. Stop Product Service, call /health, /api/cart, /api/orders

| Request | HTTP | Time | Body |
|---|---|---|---|
| GET /health | 503 | 31 ms | `{"gateway":"UP","status":"DEGRADED","services":{"product":{"status":"DOWN","latencyMs":7},"cart":{"status":"UP","latencyMs":14},"order":{"status":"UP","latencyMs":16}}}` |
| GET /api/cart | 200 | 357 ms | `{"userId":"u1","items":[{"productId":1,"qty":2,"available":null}],"total":0,"degraded":true}` |
| POST /api/orders | 503 | 485 ms | `{"error":"PRICING_UNAVAILABLE"}` |

Cart Service's circuit to Product Service after step 1: **CLOSED**

## 2. Call GET /api/cart 3 more times, then check the circuit

| Request | HTTP | Time | Body |
|---|---|---|---|
| GET /api/cart #1 | 200 | 372 ms | `{"userId":"u1","items":[{"productId":1,"qty":2,"available":null}],"total":0,"degraded":true}` |
| GET /api/cart #2 | 200 | 27 ms | `{"userId":"u1","items":[{"productId":1,"qty":2,"available":null}],"total":0,"degraded":true}` |
| GET /api/cart #3 | 200 | 28 ms | `{"userId":"u1","items":[{"productId":1,"qty":2,"available":null}],"total":0,"degraded":true}` |

`GET localhost:3002/health` → `{"service":"cart-service","status":"UP","db":"UP","productCircuit":"OPEN"}`

Next GET /api/cart while OPEN → HTTP 200 in **23 ms** · `{"userId":"u1","items":[{"productId":1,"qty":2,"available":null}],"total":0,"degraded":true}`

## 3. Start Product Service, wait 10 s, call again

Circuit right after Product Service is back (before 10 s): **OPEN**

| Request | HTTP | Time | Body |
|---|---|---|---|
| GET /api/cart (after 10 s) | 200 | 76 ms | `{"userId":"u1","items":[{"productId":1,"qty":2,"name":"Mechanical Keyboard","price":2490,"subtotal":4980,"available":true}],"total":4980,"degraded":false}` |

Circuit after that call: **CLOSED**

## 4. Order with X-Simulate-Payment: fail → stock must come back

| Request | HTTP | Time | Body |
|---|---|---|---|
| POST /api/orders (payment fail) | 402 | 260 ms | `{"id":4,"user_id":"u1","status":"FAILED","total":4980,"idempotency_key":null,"failure_reason":"PAYMENT_DECLINED","created_at":"2026-12-13T14:31:37.000Z","updated_at":"2026-12-13T14:31:37.000Z","items":[{"productId":1,"name":"Mechanical Keyboard","unitPrice":2490,"qty":2}],"error":"PAYMENT_DECLINED"}` |

Stock of product 1: before **20** → after **20** (restored by compensation ✔)
Order 4: status **FAILED**, failure_reason **PAYMENT_DECLINED**

## 5. POST /api/orders twice with the same Idempotency-Key

Idempotency-Key: `exp5-1797172297977`

| Request | HTTP | Order id | Status | Idempotent-Replayed |
|---|---|---|---|---|
| 1st POST /api/orders | 201 | 5 | CONFIRMED | - |
| 2nd POST /api/orders | 200 | 5 | CONFIRMED | true |

Same id: **yes ✔** · stock 20 → 18 (deducted once: yes ✔)

Cleanup: order 5 cancelled (CANCELLED), stock back to 20, cart emptied.
