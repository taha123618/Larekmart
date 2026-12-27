# Data-Plane Scaling Guide (Milestone 2)

This guide describes the data-plane capacity work that lets Larekmart survive
flash-sale bursts and sustained multi-region growth without hot single-node
bottlenecks. Every section lists the owning manifests/code and how to verify it.

## 1. Inventory stock allocation across Redis shards

- **Code**: `apps/inventory-service/src/gatekeeper/quota-stock-allocator.ts`
  (weighted largest-remainder quota split across independent Redis shard
  stores), wired into `redis-stock-gatekeeper.ts`.
- **Invariant**: `availableQuantity + reservedQuantity + soldQuantity = quantity`
  is preserved per SKU; each shard claim/rollback is a single-key Lua script,
  and duplicate `claimId`s are idempotent.
- **Claim lifecycle**: a claim is `CLAIMED` (stock deducted, indexed by deadline
  in `<quotaKey>:claims`) and becomes terminal on `finalize` (persisted as a
  sale, never compensated) or on `rollback` (stock restored). Expired unpersisted
  claims give their stock back: the claim, stock-sync, and explicit
  `releaseExpiredClaims()` paths sweep the index before they touch the counter,
  so an abandoned claim cannot keep stock unavailable.
- **Claim-safe sync**: `setStockCounter()` applies the database target minus the
  units still held by active claims per shard.
- **Verify**: `pnpm --filter inventory-service test` (covers
  `tests/quota-stock-allocator.test.ts`, `tests/quota-claim-expiry.test.ts`
  against real Redis, and `tests/gatekeeper-claim-lifecycle.test.ts`).

## 2. Redis topology: cache cluster + State Sentinel HA

| Plane | Endpoint env                    | Manifest                                                 | Policy                                                   |
| ----- | ------------------------------- | -------------------------------------------------------- | -------------------------------------------------------- |
| Cache | `REDIS_URL` / `REDIS_CACHE_URL` | `infrastructure/kubernetes/base/data/redis-cluster.yaml` | 6-node Redis Cluster (3 primaries + 3 replicas), LRU/LFU |

> **Note**: `@repo/redis` builds an ioredis `Cluster` when `REDIS_CLUSTER_NODES`
> is set (it is not set in the shared configmaps). Application traffic still
> uses `redis-master`. Before a deployment opts in, its multi-key commands must
> use `{hashTag}` keys, otherwise they fail with `CROSSSLOT`. See
> `docs/HYPERSCALE-READINESS-GAPS.md` § 1.5.
> | State | `REDIS_STATE_URL` / `REDIS_STATE_SENTINELS` | `infrastructure/kubernetes/base/data/redis-state.yaml` | 3 pods + Sentinel sidecars, `noeviction`, AOF |

- `@repo/redis` (`packages/redis/src/client.ts`) resolves Sentinel addresses
  from `REDIS_STATE_SENTINELS` + `REDIS_STATE_SENTINEL_NAME` (default
  `mymaster`) and fails over automatically via ioredis `sentinels`.
- Sentinel quorum is 2 of 3; PDB keeps at least 2 pods.
- **Verify**: `pnpm --filter @repo/redis test` (sentinel parsing/config tests).

## 3. PostgreSQL read scaling and connection budgets

- **Write path**: `pgbouncer` (:6432) -> `postgres-cluster` primary.
- **Read path**: `pgbouncer-read` (:6433) -> `postgres-read` headless service
  fronting 2 streaming read replicas (`data/postgres-read-replica.yaml`).
  Replica readiness checks `pg_is_in_recovery()`, uses `Parallel` startup and
  optional per-pod physical replication slots via
  `POSTGRES_REPLICA_SLOT_PREFIX`.
- **Connection budgets**: `configmaps/workload-connection-budgets.yaml` pins
  per-workload replica ceilings (`MAX_REPLICAS_*`) and per-pod DB pool ceilings
  (`DB_POOL_MAX_*`). PgBouncer pool sizes are derived to keep server-side
  connections under `max_connections`:
  - write: `10 * 2 replicas * 17 DBs = 340 <= 400`
  - read: `5 * 2 replicas * 17 DBs = 170 <= 200`
- **Verify**: `node scripts/verify-capacity-budgets.mjs` (fails if any HPA/KEDA
  ceiling exceeds its budget, pool sizes drift, or a deployment lacks topology
  spread constraints).

## 4. Table partitioning and archival

- **DDL**: `packages/inventory-db/prisma/sql/partitioning/001_partition_inventory_tables.sql`
  - `inventory_reservations`: 16 HASH partitions on `inventoryItemId`
    (preserves PK/unique semantics)
  - `inventory_movements`: monthly RANGE partitions on `createdAt`
  - `outbox_events`: monthly RANGE partitions on `created_at`
  - helper functions for partition creation, dropping, and bounded reservation
    archival.
- **Runtime**: `data/partition-maintenance-cronjob.yaml` runs daily against the
  primary DB.
- **Order-service outbox**: MongoDB `outbox_events` uses a 7-day partial TTL
  index on `publishedAt` (`packages/order-db/src/outbox-model.ts`).
- See `packages/inventory-db/prisma/sql/partitioning/README.md` for rollout.

## 5. MongoDB sharded cluster operations

- **Cluster**: `data/mongodb-sharded.yaml` — 2 shards x 3 members, 3 config
  servers, 2 `mongos` routers, PDBs, zone/host topology spread, network policy.
- **Bootstrap/shard keys**: `data/mongodb-sharding-init.yaml` is an idempotent
  Job that initiates replica sets, registers shards, and shards:
  - `larekmart_orders.orders` on `{ userId: "hashed" }`
  - `larekmart_orders.seller_order_projections` on `{ sellerId: "hashed" }`
  - leaves `order_idempotencies` / `saga_early_acks` unsharded to preserve
    single-document unique guards.
- **Credentials**: `mongodb-sharded-auth` Secret placeholder must be replaced by
  an ExternalSecret before deploy (`__REQUIRED_EXTERNAL_SECRET__`).
- **Verify**: `MONGODB_URI=... ./scripts/verify-mongodb-sharding.sh`.
- **Order reads**: seller endpoints read the sharded projection with safe
  fallback/backfill (`apps/order-service/src/projections/seller-order-projection.ts`).

## 6. Kafka capacity and retention budgets

- **Tiers** (`packages/kafka/src/init-topics.ts`):
  - Tier 1 transactional/sagas: 16 partitions, 7-day retention, 256MiB segments
  - Tier 2 telemetry: 16 partitions, 3-day retention, 256MiB segments
  - Tier 3 operational: 8 partitions, 7-day retention
  - Default/admin: 4 partitions, 3-day retention
  - DLQ: 14-day retention (`KAFKA_DLQ_RETENTION_MS`)
- **Declarative floor**: `messaging/kafka-topics.yaml` (Strimzi `KafkaTopic`)
  for the highest-velocity core topics and the DLQ example.
- **Broker config**: `messaging/kafka-cluster.yaml` enables 100Gi storage per
  broker, `min.insync.replicas=2`, 256MiB segments, 168h broker retention
  safety net, and flash-sale thread/buffer tuning.
- **Verify**: `pnpm --filter @repo/kafka test` (partitioning, KEDA alignment,
  and retention-policy suites).

## 7. Capacity governance checklist

Run before merging any scaling change:

```bash
node scripts/verify-capacity-budgets.mjs
pnpm --filter @repo/kafka check-types && pnpm --filter @repo/kafka test
pnpm --filter @repo/redis check-types && pnpm --filter @repo/redis test
./scripts/verify-mongodb-sharding.sh  # in-cluster or against staging mongos
```
