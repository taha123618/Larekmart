# `@repo/redis`

Shared dual-plane Redis infrastructure for Larekmart services. The package owns connection
creation (with infinite capped-backoff reconnection), service key namespaces, typed cache helpers,
namespace-versioned invalidation, health probes, fixed-window rate limiting, distributed idempotency
leases, cluster locks, 3-node Redlock consensus, distributed leader election, dynamic feature flags,
probabilistic structures, and bounded state-backed stores.

---

## Dual-Plane Architecture

Larekmart strictly separates volatile cache workloads from durable state workloads:

- **Cache Plane (`createCacheRedisService`, port `6379`)**: `allkeys-lru` / volatile caches, catalog read-throughs, rate limits, and feature flag reads.
- **State Plane (`createStateRedisService`, port `6380`, `REDIS_STATE_URL`)**: `noeviction` + AOF persistence for distributed locks, idempotency leases, Stripe webhook two-phase leases, leader election, fraud replay guards, and `BoundedStateMap` / `BoundedStateList` write-through stores.

---

## Public API

- **Service Facade**:
  - `createCacheRedisService(options)` / `createStateRedisService(options)` / `createRedisService(options)`: per-service facades providing `client`, `keys`, `ping()`, and `close()`.
  - `createRedisClient`, `closeRedisClient`, `closeAllRedisClients`: per-URL client lifecycle helpers with `maxRetries: Infinity` and 5s capped backoff so pods automatically reconnect after Redis failovers.
  - `createKeyBuilder(prefix)` & `checkRedisConnection`.
- **Typed Cache Operations**:
  - `cacheRead`, `cacheSet`, `cacheDel`, `cacheIncr`, `cacheExpire`: best-effort typed cache operations distinguishing `hit`, `miss`, and `error`.
  - `bumpNamespaceVersion`, `getNamespaceVersion`: O(1) bulk namespace invalidation.
- **Bounded State-Backed Stores (`BoundedStateMap`, `BoundedStateList`)**:
  - Drop-in bounded `Map` / append-only `List` structures with FIFO/LRU memory caps and asynchronous write-through (`HSET`/`HDEL`/`RPUSH`/`LTRIM`) + `hydrate()` backed by the Redis State plane (`:6380`).
- **Dynamic Feature Flagging (`FeatureFlagEngine`)**:
  - OpenFeature-compatible evaluation with bounded local LRU cache (`maxLocalCacheEntries = 1,000`), Redis Pub/Sub invalidation, and non-blocking cursor `SCAN` + chunked `MGET` listing.
- **Distributed Mutation Idempotency & Rate Limiting**:
  - `checkRateLimit`, `acquireIdempotencyLock`, `commitIdempotencyResponse`, `releaseIdempotencyLock`, `claimEventIdempotency`.
  - Owner-token fencing (`{ ownerToken }`) and payload binding via `computeRequestHash()` / `{ requestHash }` so a reused key with a different body is rejected as a conflict.
  - Lease renewal via `renewIdempotencyLease` (owner-fenced, Lua `PEXPIRE`) so long-running in-progress mutations keep their lease alive.
- **Distributed Cluster Locking, Redlock & Leader Election**:
  - `acquireClusterLock`, `releaseClusterLock`, `renewClusterLock`, `withClusterLock`, `acquireRedlockConsensus`, `DistributedLeaderElector` (fail-closed atomic Redis `INCR` fencing tokens — never wall-clock `Date.now()`).
- **Cluster Sharding & Read-Your-Writes (RYW / WAL LSN)**:
  - `crc16`, `createTenantWarehouseHashTag`, `assertClusterSlotAlignment`, `markReadYourWrites`, `markReadYourWritesWithLSN`, `getSessionLSN`, `parseLSN`.

---

## Verification & Testing

```bash
# Offline unit test suite (dual-plane isolation, cluster sharding, feature flags, idempotency, probabilistic)
pnpm --filter @repo/redis test

# Type check
pnpm --filter @repo/redis check-types

# Online integration verification (requires active Redis server on localhost:6379)
pnpm --filter @repo/redis verify:redis
```
