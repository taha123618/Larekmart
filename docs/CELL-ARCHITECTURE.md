# Cell-Based Architecture (M4)

Larekmart isolates failures and load spikes by partitioning the marketplace into
independently deployable **cells**. Each cell owns a complete application tier,
cache, database set, messaging cluster, and network perimeter. A cell can scale,
degrade, or be drained without impacting other cells.

## 1. Cell topology

| Cell     | Namespace          | Region      | Overlay                                           | Argo CD Application |
| -------- | ------------------ | ----------- | ------------------------------------------------- | ------------------- |
| `cell-a` | `larekmart-cell-a` | `us-east-1` | `infrastructure/kubernetes/cells/overlays/cell-a` | `larekmart-cell-a`  |
| `cell-b` | `larekmart-cell-b` | `eu-west-1` | `infrastructure/kubernetes/cells/overlays/cell-b` | `larekmart-cell-b`  |

Each overlay composes `infrastructure/kubernetes/cells/base` and patches:

- the `cell-routing-table` ConfigMap with the cell-local routing table,
- `larekmart-common-config` with cell-local datastore, cache, Kafka, and
  service endpoints,
- `cell-pgbouncer` `DB_HOST`,
- the gateway `CELL_ID`, `REGION_ID`, and routing-table mount.

The cell base includes all 28 backend services (including the `email-service`
worker), plus per-cell primitives:

| Primitive         | Manifest                                             | Purpose                                                                                      |
| ----------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Quota & limits    | `resource-quota.yaml`, `limit-range.yaml`            | Bound a single cell's CPU/memory/PVC fan-out                                                 |
| Network isolation | `network-policies.yaml`                              | Default-deny all; allow DNS, ingress-nginx → gateway, intra-cell, Prometheus scrape only     |
| Cache/state       | `cell-cache.yaml`                                    | `cell-redis-cache` (allkeys-lru), `cell-redis-state` (AOF, noeviction)                       |
| Databases         | `cell-database.yaml`                                 | `cell-postgres`, `cell-pgbouncer`, `cell-mongodb`, `cell-mysql`, `cell-opensearch`           |
| Messaging         | `cell-messaging.yaml`                                | Strimzi `cell-kafka` + per-cell topics incl. `cell.reconciliation.requested`                 |
| Gateway routing   | `cell-routing-table.yaml`, `cell-gateway-patch.yaml` | Mounts routing table at `/etc/larekmart-cell/routing-table.json` and enables `CELLS_ENABLED` |

No NetworkPolicy permits pod-to-pod traffic across cell namespaces. Cross-cell
workflows are asynchronous (Kafka/outbox/reconciliation), never synchronous HTTP.

## 2. Gateway cell routing

The API Gateway resolves every proxied request to a cell before forwarding:

1. `packages/types/src/gateway.ts` defines `GATEWAY_HEADERS.CELL_ID` (`x-cell-id`)
   and `GATEWAY_HEADERS.REGION_ID` (`x-region`).
2. `apps/api-gateway/src/cells/cell-config.ts` parses and validates the routing
   table (`CELL_ROUTING_TABLE` JSON or `CELL_ROUTING_TABLE_PATH` file) and fails
   fast on malformed input. With no table, a single-cell fallback uses
   `CELL_ID`/`REGION_ID`.
3. `apps/api-gateway/src/cells/cell-router.ts` extracts routing inputs from the
   verified `authUserId`, query/path shard hints (`warehouseId`, `sellerId`,
   `vendorId`, `tenantId`), and guest/session headers (`x-guest-token`,
   `x-client-session-id`). Spoofable client headers such as `x-seller-id` are
   ignored.

### Resolution precedence

`warehouse > seller > vendor > tenant > user > guest > session` assignments,
then deterministic weighted rendezvous hashing over active cells (sticky per
identity). Cells may be `active`, `draining` (no new assignments, kept for
drains), or `disabled`. Region scoping filters candidates to the serving region.

Upstream URLs resolve in order: explicit `services[serviceName]`, then
`serviceUrlTemplate` (`{service}`, `{cell}`, `{port}` with `servicePorts` /
`defaultServicePort`), then the route's static target. Per-cell overlays expose
only the local cell as selectable, so a gateway never resolves another cell's
service hostname.

### Headers and metrics

- Client-supplied `x-cell-id` / `x-region` are stripped unconditionally at
  ingress; the gateway injects only its own resolved values.
- Prometheus counters: `gateway_cell_routed_requests_total{cell,service,reason}`,
  `gateway_cell_routing_fallback_total{service}`,
  `gateway_region_routed_requests_total{region,service,role,failover}`.
- Dynamic upstreams are served through `@fastify/reply-from` `getUpstream`;
  when cells and regions are both disabled the proxy stays on its static target.

## 3. Placement and rebalancing

`apps/api-gateway/src/cells/placement.ts` provides deterministic,
capacity-aware placement:

- `hashToUnitInterval` + `pickWeightedCell` implement weighted rendezvous hashing.
- `placeEntities(cells, entities, currentAssignments?)` pins explicitly pinned
  entities, computes largest-remainder capacity targets from cell weights, and
  assigns pinned-first then hash-ordered remaining entities. It is stable: an
  unchanged input produces zero `moves`.
- `reconcilePlacements` / `applyPlacementReconciliation` compute and apply
  assignment diffs immutably. New sellers, vendors, warehouses, tenants, and
  users can be placed and orphaned assignments cleaned up without mutating the
  original table.

## 4. Cross-cell workflow coordination

Because synchronous cross-cell calls are forbidden, operations that touch two
cells run as explicit, idempotent compensated workflows recorded as
`CrossCellOperation` records:

- `reconcileCrossCellOperations` groups `inventory-transfer`,
  `financial-settlement`, and `order-handoff` operations by
  `workflowId::entityKey::kind`.
- Inventory quantity and financial minor units are checked for conservation
  (`applied` quantities and amounts must sum to zero). Discrepancies are
  reported as `unconserved-quantity`, `unconserved-amount`, `self-transfer`, or
  `conflicting-duplicate`.
- Identical duplicate idempotency keys are ignored; conflicting duplicates and
  failed/pending operations are counted for follow-up.

Per-cell Kafka publishes `cell.reconciliation.requested` for durable handoff
between cells.

## 5. Failure isolation

- A spike or failure in `cell-a` (DB, Redis, Kafka, or service crash loops) is
  contained by its ResourceQuota, LimitRange, and NetworkPolicy; other cells
  continue serving their assigned entities.
- Kafka consumer lag or poison pills are isolated per cell broker and topic.
- Draining a cell: set `status: draining` in the global routing table, wait for
  in-flight work to finish, move entities with `reconcilePlacements`, then
  disable the cell. `cell-a` and `cell-b` assignment examples live in each
  overlay's routing-table patch.

## 6. GitOps: Argo CD app-of-apps

- `infrastructure/argocd/applications/cells-root.yaml` is the app-of-apps entry
  point (discovered by the root app because it lives under
  `infrastructure/argocd/applications`). It syncs
  `infrastructure/argocd/cells/apps` recursively.
- `infrastructure/argocd/cells/apps/cell-a.yaml` and `cell-b.yaml` deploy each
  cell overlay to its own namespace with automated sync, self-heal, retries,
  and `ignoreDifferences` on Deployment replicas.
- `infrastructure/argocd/applicationsets/cells-appset.yaml` is the equivalent
  ApplicationSet for clusters that prefer generator-based cell rollout.
- Overlays reference `base` service manifests outside their root, so builds and
  Argo sources use `buildOptions: "--load-restrictor=LoadRestrictionsNone"`.
- Each cell owns its storage: `cells/base/cell-storage.yaml` deploys a dedicated
  `cell-minio` and `cell-clickhouse` StatefulSet (20Gi PVC each) plus the
  `cell-clickhouse-config` ConfigMap (Prometheus metrics on `9363`, ClickHouse
  Kafka engine pointed at `cell-kafka-kafka-bootstrap:9092`). The per-cell
  `common-config-patch.yaml` injects `MINIO_ENDPOINT`, `CLICKHOUSE_HOST` and
  `CLICKHOUSE_PORT`.
- Secrets are per-cell: `overlays/cell-a/external-secret.yaml` and
  `overlays/cell-b/external-secret.yaml` create the `larekmart-secrets`
  ExternalSecret in each cell namespace from the shared
  `larekmart-cluster-secret-store`, reading isolated Vault paths
  `production/larekmart/cells/cell-{a,b}/{database,auth,payments,cache,search,storage,analytics,security}`.

## 7. Validating

```bash
kubectl kustomize --load-restrictor=LoadRestrictionsNone \
  infrastructure/kubernetes/cells/overlays/cell-a > /dev/null
kubectl kustomize --load-restrictor=LoadRestrictionsNone \
  infrastructure/kubernetes/cells/overlays/cell-b > /dev/null
node scripts/verify-cells.mjs
# Gateway cell routing unit tests (run when Redis-backed integration tests are skipped):
node --import tsx apps/api-gateway/tests/unit/cell-router.test.ts
```

CI runs the same checks in the `Infrastructure & Manifest Validation` job plus
`pnpm --filter api-gateway test` in the workspace test gate.
