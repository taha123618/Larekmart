# Larekmart Flash-Sale Load Testing & Saga Benchmark

High-throughput distributed load testing suite designed with [k6](https://k6.io/). The **50,000+ RPS** figure is a design target, not a measured result. The default run uses `SCALE_FACTOR=0.1` (~280 scheduled iteration starts per second); scale factor 1.0 targets ~2,800 iteration starts per second.

- **Pricing Service**: Zero-DB cryptographic HMAC-signed price quote generation (`/api/v1/prices/quote`).
- **Inventory Service**: Atomic Redis Lua stock gatekeeper & bucket partitioning (`/api/v1/inventory/reservations`).
- **Order Service**: High-concurrency COD checkout, MongoDB write-plane scalability, and transactional outbox relay (`/api/v1/orders/cod`).
- **API Gateway**: Idempotency caching, reverse-proxy circuit breaking, and sub-millisecond route dispatch.

---

## Architecture Tested

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as Simulated Buyer (k6 VU)
    participant Gateway as API Gateway (:8090)
    participant Pricing as Pricing Service (:8019)
    participant Inventory as Inventory Service (:8007)
    participant Redis as Redis Gatekeeper (:6379)
    participant Order as Order Service (:8001)
    participant Outbox as Transactional Outbox (Mongo)
    participant Kafka as Kafka Cluster (:9092)

    Buyer->>Gateway: POST /api/v1/prices/quote (Bearer JWT)
    Gateway->>Pricing: Forward Request
    Pricing-->>Gateway: HTTP 200 + HMAC signedQuoteToken (0 DB hops)
    Gateway-->>Buyer: Price Quote with signed cryptographic token

    Buyer->>Gateway: POST /api/v1/inventory/reservations (Qty: 1)
    Gateway->>Inventory: Forward Request
    Inventory->>Redis: Atomic Lua Precheck (claim decrement)
    alt Stock Available (> 0)
        Redis-->>Inventory: Granted (claimToken, remainingStock)
        Inventory-->>Gateway: HTTP 202 Accepted (queued to Kafka batch worker)
        Gateway-->>Buyer: Reservation Claim Granted
    else Stock Exhausted (== 0)
        Redis-->>Inventory: Fast Reject (<1ms, 0 Postgres hops)
        Inventory-->>Gateway: HTTP 409 Conflict
        Gateway-->>Buyer: Fast Reject (Controlled graceful rejection)
    end

    opt Stock Granted
        Buyer->>Gateway: POST /api/v1/orders/cod (signedQuoteToken, reservationId)
        Gateway->>Order: Forward Request + Idempotency Interceptor
        Order->>Order: Cryptographic Token Verification (0 DB hops)
        Order->>Outbox: Atomic Order Document + OutboxEvent write
        Order-->>Gateway: HTTP 201 Created (orderId)
        Gateway-->>Buyer: Order Created
        Outbox->>Kafka: Async Outbox Relay publishes order.confirmed
    end
```

---

## SLO Targets & Performance Thresholds

| Metric                        | Threshold        | Architectural Mechanism                                                                               |
| :---------------------------- | :--------------- | :---------------------------------------------------------------------------------------------------- |
| **Stock Fast-Reject Latency** | `p(99) < 10ms`   | Redis Lua atomic precheck rejects depleted stock in memory without touching PostgreSQL.               |
| **Pricing Quote Latency**     | `p(95) < 35ms`   | Server-authoritative HMAC SHA-256 quote tokens eliminate round-trips to the catalog database.         |
| **Order Commit Latency**      | `p(95) < 150ms`  | Single-document atomic MongoDB write + local outbox write; Kafka publishing is strictly asynchronous. |
| **Oversell Violations**       | **`0` (Strict)** | Distributed atomic Redis counter prevents allocating > initial stock regardless of concurrency.       |
| **Duplicate Orders**          | **`0` (Strict)** | Distributed Redis `x-idempotency-key` filter returns cached response upon duplicate submission.       |

---

## Available k6 Benchmark Suites

| Script                              | Workload & Purpose                                                                                                                                                                                                                                         |
| :---------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `marketplace-mixed-benchmark-k6.js` | **Unified Milestone-1 Progressive Benchmark** — mixed browsing (1k rps), search (500 rps), cart (200 rps), checkout (100 rps), hot-SKU (1k rps) + teardown reconciliation checks (see [`docs/SCALABILITY-ROADMAP.md`](../../docs/SCALABILITY-ROADMAP.md)). |
| `flash-sale-k6.js`                  | Isolated hot-SKU flash-sale contention & Redis Lua gatekeeper oversell stress test.                                                                                                                                                                        |
| `gateway-and-home-k6.js`            | API Gateway + `/api/v1/home` aggregation latency & circuit-breaker degradation benchmark.                                                                                                                                                                  |
| `checkout-and-db-saturation-k6.js`  | End-to-end checkout & PgBouncer/MongoDB connection saturation benchmark.                                                                                                                                                                                   |
| `websocket-concurrency-k6.js`       | Real-time WebSocket connection fan-out & Redis Pub/Sub broadcast benchmark.                                                                                                                                                                                |

---

## Quick Start

### Prerequisites

Make sure Larekmart core services or the full stack is running:

```bash
docker compose up -d
```

### 1. Seed Flash-Sale Inventory

Initialize 100 units of the hot SKU across Redis gatekeeper buckets:

```bash
chmod +x infrastructure/load-tests/*.sh
./infrastructure/load-tests/seed-flash-sale.sh
```

### 2. Execute the Flash-Sale Benchmark

Run the k6 load test (automatically uses local `k6` or Docker image `grafana/k6:latest`):

```bash
./infrastructure/load-tests/run-flash-sale.sh
```

To customize parameters (target URL, stock amount, duration):

```bash
TARGET_URL="http://localhost:8090" \
ALLOCATED_STOCK=250 \
./infrastructure/load-tests/run-flash-sale.sh
```

---

## Staged Benchmark Harness & Evidence Artifacts

For capacity proof runs, use the staged harness:

```bash
GATEWAY_URL=https://staging-api.larekmart.com \
AUTH_TOKEN="$STAGING_USER_JWT" ADMIN_TOKEN="$STAGING_ADMIN_JWT" \
STAGES=smoke,baseline,target,sustained FAILURE_INJECTION=1 \
  ./infrastructure/load-tests/staged-benchmark.sh
```

Each stage records k6 summaries plus infrastructure/ledger evidence under
`infrastructure/load-tests/results/<run-id>/` (HTTP RPS, iteration rate,
dropped iterations, p50/p95/p99, error/timeout rates, DB/Redis/Kafka/cluster
signals, durable reservation/order counts, and the exact inventory invariant
`availableQuantity + reservedQuantity + soldQuantity = quantity`). See
[`docs/BENCHMARK-HARNESS.md`](../../docs/BENCHMARK-HARNESS.md).

---

## Live Monitoring During Flash Sale

Open Grafana (`http://monitoring.localhost` or `http://localhost:3001`):

1. **Inventory Dashboard**: Monitor `inventory_gatekeeper_claims_total` vs `inventory_gatekeeper_fast_rejects_total`.
2. **PgBouncer & PostgreSQL**: Observe active connection count — notice connection count remains flat even when 3,000+ concurrent requests arrive, thanks to transaction pooling and Redis fast-rejects.
3. **Kafka & Outbox Relay**: Observe outbox relay queue depth and Kafka consumer throughput on topic `order.confirmed`.

---

## Additional Phase 3 Benchmark Suites

| Script                                                                   | Purpose                                                                                                                                             | Example Command                                                                                                                             |
| :----------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------ |
| [`gateway-and-home-k6.js`](./gateway-and-home-k6.js)                     | API Gateway HA, authenticated & anonymous `/api/v1/home` aggregation, catalog/search p95/p99 latency, and `X-Degraded-Services` partial degradation | `k6 run -e GATEWAY_URL=http://localhost:8090 -e AUTH_TOKEN=$JWT infrastructure/load-tests/gateway-and-home-k6.js`                           |
| [`checkout-and-db-saturation-k6.js`](./checkout-and-db-saturation-k6.js) | Concurrent inventory reservation + COD checkout + duplicate `Idempotency-Key` replay + PgBouncer saturation (`query_wait_timeout=15s`)              | `k6 run -e GATEWAY_URL=http://localhost:8090 -e AUTH_TOKEN=$JWT -e PRODUCT_ID=1 infrastructure/load-tests/checkout-and-db-saturation-k6.js` |
| [`websocket-concurrency-k6.js`](./websocket-concurrency-k6.js)           | Concurrent WebSocket connections (`notification-service` / `chat-service`) & Redis Pub/Sub broadcast headroom                                       | `k6 run -e WS_URL=ws://localhost:8090/ws/notifications -e AUTH_TOKEN=$JWT infrastructure/load-tests/websocket-concurrency-k6.js`            |
