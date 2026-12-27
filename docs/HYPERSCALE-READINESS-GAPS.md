# Hyperscale Readiness Gaps

Status of the open data-plane and reliability gaps found in the December 2026
readiness review. Each item lists what was verified in code, what changed, and
what still needs a live environment (`runtime-validation-required`).

Do not treat any throughput number here as a measurement. The **50,000+ RPS**
figure is a design target; see `infrastructure/load-tests/README.md`.

## 1. Closed

### 1.1 Sharded claim expiry silently lost stock — fixed

- **Was**: `CLAIM_QUOTA_LUA` decremented the shard counter and wrote a claim key
  with a TTL. When the claim expired, no path restored the units, so the SKU
  stayed short until someone called `setStockCounter()`.
- **Now**: `apps/inventory-service/src/gatekeeper/quota-stock-allocator.ts`
  stores each claim as a hash and indexes it by deadline in `<quotaKey>:claims`.
  The claim, stock-sync and explicit `releaseExpiredClaims()` paths sweep
  expired claims and give their quota back. `finalize` is terminal, so a
  persisted sale is never compensated.
- **Proof**: `apps/inventory-service/tests/quota-claim-expiry.test.ts` runs the
  real Lua against Redis.

### 1.2 Stock sync overwrote active claims — fixed

- **Was**: `setQuota()` wrote `splitQuotaByWeight()` straight into each shard
  counter, ignoring claims in flight.
- **Now**: the counter becomes `database target − active claims on that shard`.
  A restock can no longer hand out units a live reservation holds.

### 1.3 `202 Accepted` reported `status: "RESERVED"` — fixed

- **Was**: `apps/inventory-service/src/routes/inventory.route.ts:558` answered
  `202` with `status: "RESERVED"` before the Kafka worker persisted anything.
- **Now**: `status: "ACCEPTED"`. Database reservations still start as `RESERVED`;
  only the HTTP body changed. `docs/API.md` and
  `docs/plans/hyperscale-flash-sale-architecture-hardening.md` match.

### 1.4 `REDIS_CLUSTER_NODES` no longer claims what the code does

- **Was**: the key was published in the base configmap and both cell overlays,
  but no code read it, so the manifests looked cluster-ready when they were not.
- **Now**: the key is not published in the shared configmaps. Cluster mode is a
  per-deployment env override, because switching every cache user at once would
  break any multi-key call whose keys lack a shared hash tag (see 1.5).
  Accepted stock shard settings (`REDIS_STOCK_SHARD_URLS`,
  `REDIS_STOCK_SHARD_WEIGHTS`, `INVENTORY_QUOTA_CLAIM_TTL_SECONDS`) stay empty
  in the **base** configmap (services outside cells keep the single-node path);
  the cell overlays now set the shard URLs and weights — see §1.7.

### 1.5 Redis Cluster client support — fixed

- **Was**: `infrastructure/kubernetes/base/data/redis-cluster.yaml` runs a
  6-pod cluster, but `@repo/redis` only built single-node or Sentinel clients,
  so no service could use it.
- **Now**: `createRedisClient()` returns an ioredis `Cluster` when
  `clusterNodes` / `REDIS_CLUSTER_NODES` is set, and `createCacheRedisService()`
  picks it up from the environment. The shared client type is now
  `RedisClient = Redis | Cluster`, so every package helper accepts either.
- **Proof**: `packages/redis/tests/cluster-client.test.ts` runs against a real
  3-node cluster: 20 keys across distinct slots, a two-key Lua call that works
  because both keys share `{tenant:warehouse}`, and a multi-key read without a
  tag that is refused.
- **To turn on**: set `REDIS_CLUSTER_NODES` on the deployment that should use
  the cluster, then check its multi-key commands use `{hashTag}` keys.
  Un-tagged multi-key commands fail with `CROSSSLOT`.

### 1.6 Multi-replica cell pods had no disruption budget — fixed

- **Now**: `cell-database.yaml` has PDBs for `cell-mongodb` (3 pods,
  `minAvailable: 2`) and `cell-pgbouncer` (2 pods, `minAvailable: 1`);
  `cell-cache.yaml` has one for `cell-redis-cache` (`minAvailable: 1`).

### 1.7 Sharded stock gatekeeper enabled in cell overlays — static config

- **Was**: `REDIS_STOCK_SHARD_URLS` was empty in both cell configmaps, so the
  single-counter path ran everywhere.
- **Now**: `infrastructure/kubernetes/cells/base/cell-cache.yaml` adds a second
  independent primary `cell-redis-stock-shard-1` (StatefulSet + headless
  Service, AOF everysec, `noeviction`, 10Gi PVC), and both cell overlays set
  `REDIS_STOCK_SHARD_URLS` to `cell-redis-state-0` + `cell-redis-stock-shard-1-0`
  with `REDIS_STOCK_SHARD_WEIGHTS: "1,1"`. The base configmap keeps the keys
  empty so non-cell deployments retain the single-node path.
- **Runtime validation**: `kubectl kustomize --load-restrictor LoadRestrictionsNone`
  renders both overlays, but actual sharding behaviour (claim routing across
  both primaries, shard failover) is `runtime-validation-required` until the
  cells are deployed. The base-cell state Redis (`cell-redis-state`) is still
  a single pod; in-cell HA for state Redis is covered by §2.1.

## 2. Open

### 2.1 Cell databases have no in-cell high availability

- `cell-postgres` (`replicas: 1`, `cell-database.yaml:21`), `cell-mysql`
  (line 314) and `cell-opensearch` (line 422, `discovery.type: single-node`)
  are single pods; `cell-redis-state` is `replicas: 1` (`cell-cache.yaml:114`).
- **Warning**: raising `cell-postgres` replicas to 2 does **not** add HA. A
  StatefulSet has no replication; two primaries diverge. Real HA needs streaming
  replicas, a failover controller, and read/write split — a separate project.
- **Recommended topology** (not yet applied; runtime-validation-required):
  - `cell-postgres`: primary + 1 streaming replica under Patroni or a managed
    Postgres, with a read/write Service split and `minAvailable: 1` PDB.
  - `cell-mysql`: primary + 1 replica with semi-sync replication.
  - `cell-opensearch`: 3-node cluster (`discovery.type: zen`, `cluster.initial_master_nodes`)
    with `replicas: 3` and a PDB of `minAvailable: 2`.
  - `cell-redis-state`: Sentinel or Cluster (Redis Cluster client now exists in
    `@repo/redis`; see section 1.5).
- **Current cover**: regional DR and per-cell backups
  (`docs/MULTI-REGION-DR.md`, `infrastructure/kubernetes/cells/base/cell-backup.yaml`).

### 2.2 OpenSearch security plugin is disabled in cells

- `cell-database.yaml` sets `plugins.security.disabled: "true"`, so any pod in
  `larekmart-cell` can read and write the index without credentials. The
  `cell-allow-intra-cell` NetworkPolicy allows that traffic.
- `search-service` and `product-service` already send
  `OPENSEARCH_USERNAME`/`OPENSEARCH_PASSWORD` when both are set, so the code
  side exists.
- **Enablement (template provided, not applied)**:
  `cell-database.yaml` now ships a `cell-opensearch-security-config` ConfigMap
  (roles, internal users, basic auth) marked `template-disabled`. To enable:
  1. Generate node/admin/HTTP TLS certs into Secret `cell-opensearch-tls`.
  2. Mount that Secret, set `plugins.security.disabled=false`.
  3. Mount the ConfigMap as the security plugin config directory.
  4. Add `OPENSEARCH_USERNAME`/`OPENSEARCH_PASSWORD` Secret refs to
     `search-service` and `product-service` deployments.
  5. Run `securityadmin.sh` once against the cluster.
- **Not done here**: flipping the flag needs the demo certificates plus admin
  credentials in both deployments. A wrong value stops the pod from starting,
  and this change cannot be tested without a cluster (runtime-validation-required).

### 2.3 No live throughput or failover evidence

- `staged-benchmark.sh` stages are smoke 0.05, baseline 0.25, target 1.0,
  sustained 1.0; the default k6 run uses `SCALE_FACTOR=0.1` (~280 iteration
  starts/s, `marketplace-mixed-benchmark-k6.js:28`).
- **To run (requires the full stack up)**:
  ```bash
  docker compose up -d
  ./infrastructure/load-tests/seed-flash-sale.sh
  SCALE_FACTOR=0.1 DURATION=30s k6 run infrastructure/load-tests/marketplace-mixed-benchmark-k6.js
  ```
  For capacity proof, use `staged-benchmark.sh` with `STAGES=smoke,baseline,target,sustained`.
- **Blocker observed (2026-12-26)**: `docker compose up -d` triggered a rebuild
  and `seller-service` failed `pnpm install --frozen-lockfile`. This is a
  pre-existing build issue, not caused by these changes. Until it is fixed, no
  live benchmark numbers can be produced.
- No run result is stored in this repo. Until one is, every RPS, latency and
  failover claim is `runtime-validation-required`.

## 3. Not verified in this pass

- MongoDB shard-key query plans for seller-order reads.
- Multi-shard claim compensation when a pod dies mid-claim (the sweep covers
  lease expiry, not an in-flight request).
- Whether CI actually blocks merges on the required checks.
