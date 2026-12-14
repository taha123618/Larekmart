# Second-Wave Critical Architecture Bottlenecks Remediation Plan

**Date:** 2026-12-15  
**Target:** Larekmart Production Microservices Architecture (28 Services, API Gateway, Kubernetes)  
**Status:** Fully Implemented & Verified  
**Scope:** `apps/api-gateway`, `apps/product-service`, `apps/catalog-service`, `apps/fraud-service`, `apps/pricing-service`, `apps/tax-service`, `apps/cart-service`, `apps/promotion-service`, `apps/return-service`, `apps/review-service`, `apps/support-service`, `apps/inventory-service`, `apps/payment-service`, `packages/kafka`, `infrastructure/kubernetes/base`

---

## Executive Summary

Following the earlier hyperscale hardening passes, a fresh deep-codebase audit of the 28-service monorepo identified **5 remaining live critical architecture bottlenecks** that directly threaten multi-pod correctness, gateway memory stability, Redis event-loop latency, and broker fault tolerance:

1. **API Gateway Unbounded Prometheus Cardinality (OOM) & Per-Request Redis RYW Overhead**:
   - `apps/api-gateway/src/app.ts` records raw `request.url` (including UUIDs, numeric IDs, and arbitrary query parameters) in `gateway_requests_total`, causing unbounded Node.js heap growth and Prometheus TSDB explosion under traffic/crawler load.
   - `apps/api-gateway/src/gateway/proxy.ts` awaits `isReadYourWritesActive(redis.client, rywClientId)` on **every** proxied request (including mutations, non-replica services, and anonymous `req.ip` traffic).
2. **Multi-Pod Split-Brain in Process-Local Bloom & Cuckoo Filters**:
   - `product-service` (`productBloom`) and `catalog-service` (`catalogProductBloom`) hold local in-memory Bloom filters. When Pod A creates a product, Pod B's already-warmed Bloom filter returns **404 Not Found (false negative)** for legitimate new products until restart.
   - `fraud-service` stores `_replay_cuckoo_filter` in process-local RAM, allowing replay attacks distributed across replicas behind a load balancer to bypass duplicate detection.
3. **O(N) Blocking Redis `KEYS *` on Production Event & Invalidation Paths**:
   - `pricing-service` (`pricing.service.ts`), `tax-service` (`product.consumer.ts`), and `fraud-service` (`velocity.py`) invoke `redis.client.keys(...)`, stalling Redis's single-threaded event loop across the entire platform.
4. **Incomplete Dual-Redis (`REDIS_STATE_URL`) Isolation Across Services & Kubernetes**:
   - 8 lock/idempotency-bearing services (`cart`, `pricing`, `product`, `promotion`, `return`, `review`, `support`, `tax`) ignore `REDIS_STATE_URL` and write distributed locks/idempotency leases into volatile `allkeys-lru` Cache Redis (`:6379`).
   - `infrastructure/kubernetes/base/` lacks a `redis-state` StatefulSet/Service and `REDIS_STATE_URL` ConfigMap entry.
5. **Kafka `replicationFactor: 1` Single-Broker SPOF & Dual-Write Outbox Gaps**:
   - `packages/kafka/src/init-topics.ts` hardcodes `replicationFactor: 1` even on 3-broker clusters (losing 1 broker takes 1/3 of partitions offline).
   - `inventory-service` has an unused `inventory_db.outbox_events` table while making direct `publish()` calls outside transactions; stateless `payment-service` publishes critical Stripe webhook events directly without a durable retry buffer if Kafka is transiently down.

---

## Architecture Remediation Blueprint

```mermaid
flowchart TD
    subgraph P1["Pillar 1: Gateway Hot-Path"]
        G1[Incoming Request] --> G2[Normalize Route Label<br/>UUID/ID -> :id, strip query]
        G2 --> G3{GET/HEAD to<br/>catalog/product +<br/>explicit session?}
        G3 -->|Yes| G4[Check Redis RYW Lease]
        G3 -->|No| G5[Zero Redis RYW Overhead]
    end

    subgraph P2["Pillar 2: Multi-Pod Sync"]
        PA[Pod A Creates Product] -->|Publish Key| PS[Redis Pub/Sub<br/>product/catalog:bloom:sync]
        PS --> PB[Pod B Updates Local Bloom]
        FR[Fraud Service Pods] -->|Atomic SET NX EX| SR[(State Redis :6380)]
    end

    subgraph P3["Pillar 3: Zero Blocking KEYS"]
        PR[pricing-service & tax-service] -->|O-1 INCR| NV[Namespace Version Counter]
        FV[fraud-service velocity reset] -->|Non-blocking| SC[SCAN COUNT 100 + UNLINK]
    end

    subgraph P4["Pillar 4: Complete Dual-Redis"]
        L4[11 Stateful Services] -->|Locks / Idempotency / Replay| SR2[(K8s redis-state :6380<br/>noeviction + AOF)]
        L4 -->|Volatile Read Caches| CR2[(K8s redis :6379<br/>allkeys-lru)]
    end

    subgraph P5["Pillar 5: Kafka RF & Outboxes"]
        KT[init-topics.ts] -->|describeCluster| RF[RF=3 + min.insync.replicas=2<br/>on 3+ brokers]
        INV[inventory-service] -->|Atomic TX| ODB[(inventory_db.outbox_events)]
        PAY[payment-service] -->|Durable Buffer| SR3[(State Redis Pending Queue)]
    end
```

---

## Pillar-by-Pillar Specifications

### Pillar 1: API Gateway Bounded Metrics & Scoped RYW

- Add `normalizeGatewayRoute(url, matchedRoute)` in `apps/api-gateway/src/observability/route-label.ts`: strips query strings, replaces UUIDs, 24-hex Mongo ObjectIds, and numeric path segments with `:id`, and prefers Fastify's `request.routeOptions?.url` when non-wildcard.
- Update `apps/api-gateway/src/app.ts` to record `normalizeGatewayRoute(...)` in `gatewayRequestsTotal`.
- Update `apps/api-gateway/src/gateway/proxy.ts` so `isReadYourWritesActive` runs **only** when:
  1. `req.method === "GET" || req.method === "HEAD"`
  2. `REPLICA_BACKED_SERVICES.has(route.serviceName)` (`catalog-service`, `product-service`)
  3. An explicit caller identity exists (`req.authUserId`, `x-client-session-id`, or `x-guest-token`) — never raw `req.ip`.

### Pillar 2: Cross-Pod Bloom Fanout & Distributed Fraud Replay Detection

- **`product-service` & `catalog-service`**: Publish newly created product/catalog keys to dedicated Redis Pub/Sub channels (`product:bloom:sync`, `catalog:bloom:sync`) and subscribe on a duplicate ioredis connection per pod so every replica immediately updates its in-memory `BloomFilter`.
- **`fraud-service`**: Add `REDIS_STATE_URL` support in `app/core/config.py` and replace process-local replay tracking with atomic Redis `SET <key> 1 EX <ttl> NX` (`app/redis/replay.py`), gracefully falling back to the local CuckooFilter only when Redis is unreachable.

### Pillar 3: O(1) Namespace Versioning & Non-Blocking SCAN/UNLINK

- **`pricing-service`**: Version product pricing cache keys via `@repo/redis` `getNamespaceVersion` / `bumpNamespaceVersion`. `invalidateProductPricing(productId)` bumps either the per-product version counter or global pricing version counter in O(1) — zero `redis.client.keys()`.
- **`tax-service`**: Version tax rule cache keys via `@repo/redis` `getNamespaceVersion` / `bumpNamespaceVersion`. `handleTaxRulesUpdatedEvent` bumps the tax rules namespace version in O(1) — zero `redis.client.keys()`.
- **`fraud-service`**: Replace `await client.keys(...)` in `VelocityTracker.reset()` with non-blocking `scan_iter(match=..., count=100)` + batched `unlink(...)`.

### Pillar 4: Dual-Redis Completion Across Services & Kubernetes

- Export a dedicated `stateRedis` (`createStateRedisService`) alongside cache `redis` (`createCacheRedisService`) across `cart-service`, `pricing-service`, `product-service`, `promotion-service`, `return-service`, `review-service`, `support-service`, and `tax-service`, routing all idempotency locks, cluster locks, and leader election leases to `stateRedis`.
- Add `infrastructure/kubernetes/base/data/redis-state.yaml` (StatefulSet + ClusterIP Service on port `6380` with `--maxmemory-policy noeviction --appendonly yes` and Pod Security Standards Restricted compliance), add `REDIS_STATE_URL: "redis://redis-state.larekmart.svc.cluster.local:6380"` and `REDIS_CACHE_URL` to `configmaps/common-config.yaml`, allow TCP `6380` in `network-policies/network-policies.yaml`, and register in `infrastructure/kubernetes/base/kustomization.yaml`.

### Pillar 5: Dynamic Kafka RF=3, Inventory Outbox & Payment Durable Redis Outbox

- **`packages/kafka/src/init-topics.ts`**: Query `admin.describeCluster()` to determine live broker count. Compute `getTopicReplicationFactor(brokerCount)` (`min(3, brokerCount)` unless `KAFKA_REPLICATION_FACTOR` overrides) and set `min.insync.replicas: "2"` when `replicationFactor >= 3`.
- **`apps/inventory-service`**: Add `src/outbox/inventory-outbox.ts` writing events to `inventory_db.outbox_events` with optimistic Kafka dispatch + leader-fenced sweeper (`DistributedLeaderElector` on `stateRedis`), preserving Debezium CDC schema compatibility.
- **`apps/payment-service`**: Add `src/outbox/payment-redis-outbox.ts` backed by State Redis (`payment:outbox:pending`) so verified Stripe webhook events (`payment.successful`, `payment.failed`, `payment.refund.completed`) are durably queued and retried by a leader-fenced sweeper if Kafka is transiently unavailable.

---

## Verification Matrix

| Pillar   | Verification Gate                                                                                                                              |
| :------- | :--------------------------------------------------------------------------------------------------------------------------------------------- |
| Pillar 1 | `apps/api-gateway/tests/unit/route-label-and-ryw.test.ts` + `pnpm --filter api-gateway check-types`                                            |
| Pillar 2 | `product-service`, `catalog-service`, and `fraud-service` cross-pod Bloom sync & Redis replay tests (`pytest` + `tsx`)                         |
| Pillar 3 | Zero production `.keys(` grep invariant + `pricing-service`, `tax-service`, `fraud-service` test suites                                        |
| Pillar 4 | `check-types` & unit tests across all 8 stateful services + `kubectl kustomize` on `development`, `staging`, `production`                      |
| Pillar 5 | `packages/kafka/tests/partitioning.test.ts` (RF + min.insync.replicas), `inventory-service` outbox test, `payment-service` durable outbox test |
