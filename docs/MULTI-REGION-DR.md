# Multi-Region Disaster Recovery (M5)

Larekmart runs an **active-passive** multi-region topology by default. Every
data domain has one explicit owner region, one eligible failover region, and
declared RPO/RTO objectives that are enforced by gateway routing, failover
automation, and restore drills.

## 1. Regions and cells

| Region      | Role                     | Cell     | Namespace          | Gateway                               |
| ----------- | ------------------------ | -------- | ------------------ | ------------------------------------- |
| `us-east-1` | `active` (primary)       | `cell-a` | `larekmart-cell-a` | `https://api.us-east-1.larekmart.com` |
| `eu-west-1` | `passive` (warm standby) | `cell-b` | `larekmart-cell-b` | `https://api.eu-west-1.larekmart.com` |

Each region hosts exactly one cell with its own application tier, Redis cache
and state, PostgreSQL, MySQL, MongoDB, OpenSearch, Kafka, and backup volume
(see `docs/CELL-ARCHITECTURE.md`). There are no synchronous cross-cell or
cross-region service calls; replication between regions happens at the data
layer and through Kafka/outbox handoff.

Multi-region manifests live under `infrastructure/kubernetes/multi-region`:

- `base/region-routing-table.yaml` — steady-state active-passive routing table
  (`region-routing-table` ConfigMap, mounted at
  `/etc/larekmart-region/region-routing-table.json`).
- `base/region-consistency-policy.yaml` — explicit consistency policy
  (`region-consistency-policy` ConfigMap).
- `base/region-gateway-patch.yaml` — enables `REGIONS_ENABLED`, sets
  `REGION_ID`, `REGION_ROUTING_TABLE_PATH`, and mounts the routing table.
- `overlays/us-east-1` — composes the `cell-a` overlay with the multi-region
  base.
- `overlays/eu-west-1` — composes the `cell-b` overlay, sets `REGION_ID` to
  `eu-west-1`, and labels the region role `passive`.
- `failover/region-routing-table.yaml` — promoted routing table
  (`failover.enabled=true`, `promotedRegion: eu-west-1`) for `cell-b`.
- `failover/rollback-routing-table.yaml` — returns `cell-b` to the steady-state
  active-passive table.
- `examples/active-active-routing-table.yaml` — opt-in active-active example,
  never included in an overlay.

Overlays compose cell overlays that reference shared base manifests outside
their Kustomize root, so build with
`--load-restrictor=LoadRestrictionsNone` (CI and Argo CD use the same flag).

## 2. Data ownership and RPO/RTO

`dataOwnership` in the routing table is the single source of truth for domain
ownership, consistency model, replication mechanism, and objectives:

| Domain      | Owner       | Failover owner | Consistency model          | Active-active | RPO  | RTO   | Replication                               |
| ----------- | ----------- | -------------- | -------------------------- | ------------- | ---- | ----- | ----------------------------------------- |
| `orders`    | `us-east-1` | `eu-west-1`    | `single-writer`            | `false`       | 60s  | 900s  | `mongodb-replica-set-async`               |
| `payments`  | `us-east-1` | `eu-west-1`    | `single-writer`            | `false`       | 30s  | 600s  | `postgres-streaming-replication-async`    |
| `inventory` | `us-east-1` | `eu-west-1`    | `single-writer`            | `false`       | 30s  | 900s  | `postgres-streaming-replication-async`    |
| `catalog`   | `us-east-1` | `eu-west-1`    | `read-your-writes-replica` | `false`       | 120s | 600s  | `postgres-streaming-replication-async`    |
| `users`     | `us-east-1` | `eu-west-1`    | `single-writer`            | `false`       | 60s  | 600s  | `postgres-streaming-replication-async`    |
| `finance`   | `us-east-1` | `eu-west-1`    | `saga-compensation`        | `false`       | 30s  | 1800s | `double-entry-ledger-reconciliation`      |
| `search`    | `us-east-1` | `eu-west-1`    | `read-your-writes-replica` | `false`       | 300s | 1200s | `opensearch-snapshot-restore`             |
| `media`     | `us-east-1` | `eu-west-1`    | `read-your-writes-replica` | `false`       | 300s | 900s  | `object-storage-cross-region-replication` |

`serviceDomains` maps each backend service to its domain (for example
`order-service -> orders`, `payment-service -> payments`,
`inventory-service -> inventory`, and `search-service -> search`). RPO and RTO
values are exposed to the gateway via `RegionRouter.getObjectives(domain)` and
are enforced operationally by `scripts/region-failover.sh` (replication lag
gate and rollout timeout) and `scripts/backup-restore-drill.sh` (restore age
and duration).

## 3. Regional routing in the API Gateway

`apps/api-gateway/src/regions` resolves every proxied request before the cell
layer:

1. `region-config.ts` parses and validates `REGION_ROUTING_TABLE` /
   `REGION_ROUTING_TABLE_PATH`. It fails fast on malformed tables and requires:
   - `mode` of `active-passive` or `active-active`,
   - a non-empty `regions` list with unique ids and explicit roles,
   - an `activeRegion` whose region has `role: active`,
   - non-empty `dataOwnership` with known owners, valid consistency models,
     non-negative `rpoSeconds`/`rtoSeconds`, and a replication mechanism,
   - in `active-passive` mode every domain `owner` equals `activeRegion`,
   - `failover.promotedRegion` references a `passive` region,
   - `serviceDomains` references only declared domains.
2. `region-router.ts` resolves the serving region:
   - **Active-passive**: traffic routes to `activeRegion`. When
     `failover.enabled=true` and `failover.promotedRegion` is set, traffic moves
     to that passive region; a domain may only be served by a promoted region
     if its `failoverOwner` matches, otherwise `RegionOwnershipError` is thrown.
   - **Active-active**: only domains flagged `activeActive` with a declared
     consistency model can use any active region (sticky by
     `regionAssignments`, then deterministic SHA-256 hash). All other domains
     keep single-writer ownership.
3. `proxy.ts` composes region then cell routing, strips client-supplied
   `x-region`, and injects only the gateway-resolved `x-region`
   (`GATEWAY_HEADERS.REGION_ID`). Prometheus records
   `gateway_region_routed_requests_total{region,service,role,failover}`.

## 4. Active-active guardrails

Active-active is **opt-in per domain** and only allowed with an explicitly
declared consistency model:

- `region-consistency-policy.yaml` sets `defaultMode: active-passive`,
  `activeActiveEligibleDomains: [catalog, search, media]`,
  `singleWriterDomains: [orders, payments, inventory, users, finance]`, and
  `allowedActiveActiveConsistencyModels: [eventual-crdt, saga-compensation]`.
- `parseRegionRoutingTable` rejects `mode: active-active` when the table-level
  `consistencyModel` is missing.
- In the example `examples/active-active-routing-table.yaml`, both regions are
  `active`, the table declares `consistencyModel: eventual-crdt`, only
  `catalog`, `search`, and `media` set `activeActive: true` (using
  `eventual-crdt`), and `orders`, `payments`, `inventory`, `users`, and
  `finance` stay `activeActive: false` single-writer/saga domains.
- `regionAssignments` pins sticky routing for catalog/search/media identities
  (for example `catalog:tenant-eu-1 -> eu-west-1`).

### Data residency example (EU)

`infrastructure/kubernetes/multi-region/examples/eu-data-residency-routing-table.yaml`
demonstrates the opt-in pattern for keeping EU shopper-facing domains (`catalog`,
`search`, `media`, `users`) owned by `eu-west-1` while commerce and finance
single-writer domains stay owned by the primary region and reconcile through sagas.
The file is an example only and is not included in any overlay; adopting it
requires reviewing the data-residency contract in `region-consistency-policy.yaml`
and the matching RPO/RTO table.

## 5. Regional inventory allocation and financial reconciliation

`apps/api-gateway/src/regions/regional-allocation.ts`:

- `allocateInventoryByRegion(totalQuantity, policy)` performs deterministic
  largest-remainder allocation across regions honoring integer quantities,
  `minReserve`, and `maxShare` caps. Results are always conserved
  (`conserved: true`, `delta: 0`), and invalid negative/non-integer quantities
  or unsatisfiable reserves throw.
- `reconcileRegionalInventory(totalQuantity, allocations)` verifies global
  conservation and rejects negative allocations.
- `reconcileRegionalFinance(entries)` computes per-region balances for
  double-entry ledgers, detects `global-imbalance` and `currency-mixing`, and
  plans inter-region `settlements` from deficit to surplus regions so
  post-settlement balances are zero. Financial domains remain single-writer and
  reconcile through sagas and ledgers, never active-active writes.

## 6. Backup and restore

Per-cell backups are defined in
`infrastructure/kubernetes/cells/base/cell-backup.yaml` and included in every
cell overlay:

- PVC `cell-backup-storage` (100Gi, ReadWriteOnce) keeps backups local to the
  cell; cross-region replication of the volume is a storage-layer concern.
- CronJob `cell-postgres-backup` runs hourly at `:15` UTC with
  `pg_dumpall`, gzip compression, an immediate `gunzip -c ... > /tmp/verify.sql`
  non-empty check, 7-day retention (`-mtime +7 -delete`), and a JSON manifest
  per backup.
- CronJob `cell-mongodb-backup` runs hourly at `:45` UTC with `mongodump
--archive --gzip`, a non-empty check, `mongorestore --dryRun` validation,
  7-day retention, and a JSON manifest.
- Both jobs run non-root with read-only root filesystems, resource limits,
  `concurrencyPolicy: Forbid`, `activeDeadlineSeconds: 1800`, and retry limits.

### Restore drill runbook

`scripts/backup-restore-drill.sh` validates the backup manifests, triggers the
backup CronJob, copies the newest dump, restores it into an ephemeral scratch
PostgreSQL/MongoDB pod, and verifies:

- the PostgreSQL restore preserves databases and has **0** violations of the
  `inventory_items` breakdown invariant
  (`availableQuantity + reservedQuantity + soldQuantity = quantity`, all
  non-negative),
- the MongoDB archive restores at least one database/collection,
- observed backup age is within `--rpo-seconds` (default 3600s) and restore
  duration is within `--rto-seconds` (default 1800s).

```bash
./scripts/backup-restore-drill.sh --dry-run
./scripts/backup-restore-drill.sh --namespace larekmart-cell-a --component all \
  --report infrastructure/evidence/backup-restore-drill-report.json
```

Dry-run prints the exact plan and emits `"mode":"dry-run"` without fabricating
measurements. Live runs emit a JSON report with per-component status,
`measuredRpoSeconds`, `measuredRtoSeconds`, and invariant results, and exit
non-zero on any objective or invariant violation.

## 7. Failover and rollback runbook

`scripts/region-failover.sh` automates promotion and rollback:

```bash
./scripts/region-failover.sh status --dry-run
./scripts/region-failover.sh promote --target-region eu-west-1 --dry-run
./scripts/region-failover.sh promote --target-region eu-west-1 \
  --report infrastructure/evidence/failover-report.json
./scripts/region-failover.sh revert --dry-run
```

Promotion steps:

1. Validate the failover table (`mode: active-passive`, `enabled: true`,
   `promotedRegion` matches the passive target, every domain declares
   `failoverOwner` for the target, `rpoSeconds`/`rtoSeconds` present).
2. Fail closed if measured PostgreSQL replication lag exceeds the RPO gate
   (`--max-lag-seconds`, default 60s). `--skip-lag-check` requires an explicit
   incident waiver.
3. Apply `failover/region-routing-table.yaml` to `cell-b`.
4. Restart and roll out `deployment/larekmart-api-gateway` in the target cell
   with `--timeout` equal to the RTO budget (default 1800s).
5. Switch global DNS/edge traffic to the promoted region via
   `EDGE_TRAFFIC_SWITCH_CMD` (or manually when unset).
6. Verify `https://api.eu-west-1.larekmart.com/health/ready` and fail if
   elapsed time exceeds RTO.

Rollback (`revert`) applies
`failover/rollback-routing-table.yaml`, restarts the gateway, switches edge
traffic back to `us-east-1`, and verifies the primary gateway health endpoint.
The rollback table keeps `failover.enabled: false` and no `promotedRegion`, so
all domains return to their canonical `us-east-1` owner.

Edge/DNS switching support: `infrastructure/terraform/modules/dns` (opt-in via
`enable_dns`) provisions Route53 primary/secondary failover CNAME records guarded
by an HTTPS health check on the primary target and exports `dns_name_servers`.
Provide a DNS or edge switch command through `EDGE_TRAFFIC_SWITCH_CMD` (and
`EDGE_TRAFFIC_SWITCH_BACK_CMD` for rollback) so promotion stays scripted; when
they are unset, `scripts/region-failover.sh` logs that manual switching is
required.

## 8. Cross-region Kafka replication (MirrorMaker 2)

Event continuity across regions is provided by a Strimzi `KafkaMirrorMaker2`
resource in the passive cell:

- Manifest: `infrastructure/kubernetes/multi-region/mirror/kafka-mirror-maker.yaml`
  (`KafkaMirrorMaker2/larekmart-mm2`, namespace `larekmart-cell-b`), applied with
  its own Kustomize root so it is deployed once per active-passive pair and never
  loops.
- It mirrors transactional and projection topics from the active cell
  (`us-east-1` / `cell-kafka` in `larekmart-cell-a`) to the passive cell
  (`eu-west-1` / `cell-kafka` in `larekmart-cell-b`) using the topic pattern
  `^(orders|payments|inventory|catalog|users|finance|search|media|cell)\..*$`
  and mirrors consumer groups with `groupsPattern: ".*"`.
- Replication uses `SASL_SSL` with a dedicated `mm2-replication` principal and
  per-cluster CA certificates. The password is synced by
  `mm2-replication-externalsecret.yaml` from the `larekmart-cluster-secret-store`
  (`production/larekmart/messaging` → `mm2_replication_password`); no password is
  committed.
- Argo CD deploys the mirror through
  `infrastructure/argocd/cells/apps/kafka-mirror-maker.yaml` (Application
  `larekmart-kafka-mirror-maker`, destination `larekmart-cell-b`), which is
  discovered by the `larekmart-cells` app-of-apps.
- MirrorMaker 2 is additive to the data-layer replication listed in the
  `dataOwnership` table (MongoDB replica sets, PostgreSQL streaming
  replication, OpenSearch snapshot restore, object-storage replication). It
  carries event handoff such as `cell.reconciliation.requested` so the passive
  region can rebuild projections before promotion.

```bash
kubectl kustomize infrastructure/kubernetes/multi-region/mirror > /dev/null
```

Replication lag, checkpoint health, and failover correctness remain
`Runtime Validation Required` until measured on a deployed active-passive pair.

## 9. Validation

```bash
kubectl kustomize --load-restrictor=LoadRestrictionsNone \
  infrastructure/kubernetes/multi-region/overlays/us-east-1 > /dev/null
kubectl kustomize --load-restrictor=LoadRestrictionsNone \
  infrastructure/kubernetes/multi-region/overlays/eu-west-1 > /dev/null
kubectl kustomize infrastructure/kubernetes/multi-region/mirror > /dev/null
bash -n scripts/region-failover.sh scripts/backup-restore-drill.sh
./scripts/region-failover.sh promote --dry-run
./scripts/region-failover.sh revert --dry-run
./scripts/backup-restore-drill.sh --dry-run
node scripts/verify-multi-region.mjs
```

CI runs the same Kustomize builds, shell syntax checks, dry-runs, and
`verify-multi-region.mjs` in the `Infrastructure & Manifest Validation` job,
plus the gateway region routing unit tests (`runRegionRoutingTests`).

### Runtime Validation Required

Code, manifests, schema validation, allocation/reconciliation logic, and
dry-runs are verified in CI. Real cross-region replication lag, DNS/edge
traffic switching, actual failover timing against the RTO budget, and live
restore drills require a deployed multi-region cluster and valid credentials;
they must be executed and recorded before claiming measured DR capacity.
