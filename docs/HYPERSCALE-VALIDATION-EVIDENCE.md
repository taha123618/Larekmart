# Hyperscale Validation Evidence (M1–M6)

This document is the human-readable companion to
`infrastructure/evidence/hyperscale-readiness-evidence.json` and its schema
`infrastructure/evidence/hyperscale-evidence.schema.json`. It lists what the
repository proves with automated gates today, and what still requires a live
cluster run before any scale, failover, or restore claim is made.

> **Runtime Validation Required** — No live benchmark, failover, restore,
> chaos, or multi-cell isolation measurements are committed to this repository.
> The automated gates prove code, manifest, routing, schema, and CI wiring only.

## 1. Milestone evidence matrix

| Milestone                                               | Status in repo   | Runtime validation | Primary documentation                                                                                              | Gate                                                                                                                                                                |
| ------------------------------------------------------- | ---------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `M1-M2` — Data-plane scaling, Karpenter, SLOs           | verified-in-repo | required           | [DATA-PLANE-SCALING.md](DATA-PLANE-SCALING.md), [SLO.md](SLO.md), [SCALABILITY-ROADMAP.md](SCALABILITY-ROADMAP.md) | `bash scripts/verify-karpenter.sh`, `node scripts/verify-capacity-budgets.mjs`, `node scripts/verify-scaling-policies.mjs`, `node scripts/verify-slo-and-chaos.mjs` |
| `M3-DELIVERY` — CI governance, canary, rollback         | verified-in-repo | required           | [PROGRESSIVE-DELIVERY.md](PROGRESSIVE-DELIVERY.md), [CI-CD.md](CI-CD.md)                                           | `node scripts/verify-progressive-delivery.mjs`, `node scripts/verify-ci-governance.mjs`                                                                             |
| `M3-BENCHMARK` — staged benchmark + evidence collector  | verified-in-repo | required           | [BENCHMARK-HARNESS.md](BENCHMARK-HARNESS.md)                                                                       | `node scripts/verify-benchmark-harness.mjs`                                                                                                                         |
| `M4-CELLS` — cell architecture and gateway cell routing | verified-in-repo | required           | [CELL-ARCHITECTURE.md](CELL-ARCHITECTURE.md)                                                                       | `node scripts/verify-cells.mjs`                                                                                                                                     |
| `M5-MULTI-REGION` — multi-region DR, routing, backups   | verified-in-repo | required           | [MULTI-REGION-DR.md](MULTI-REGION-DR.md)                                                                           | `node scripts/verify-multi-region.mjs`                                                                                                                              |
| `M6-EVIDENCE` — evidence inventory and final checks     | verified-in-repo | none               | this document, `infrastructure/evidence/README.md`                                                                 | `node scripts/verify-hyperscale-evidence.mjs`                                                                                                                       |

## 2. What is verified in the repository

- **M1-M2**: Redis shard stock allocation and gatekeeper tests, Redis
  cache/state topology, PostgreSQL read replicas and PgBouncer connection
  budgets, partitioned inventory/outbox DDL, Karpenter NodePool plus HPA/KEDA
  ceilings, SLO recording/alerting rules, error-budget policy, runbooks.
- **M3-DELIVERY**: branch protection JSON, CODEOWNERS, non-bypassable reusable
  quality gates, Argo Rollouts canary with Prometheus analysis and automatic
  abort, and `scripts/rollback-deployment.sh`.
- **M3-BENCHMARK**: staged k6 harness (smoke/baseline/target/sustained), fault
  injection during the sustained stage, normalized evidence schema, and a
  collector that records unavailable sources honestly and enforces
  `availableQuantity + reservedQuantity + soldQuantity = quantity`.
- **M4-CELLS**: gateway cell routing (weighted rendezvous placement,
  reconciliation, header stripping, metrics), per-cell Kustomize isolation
  manifests (quota, network policies, cache, databases, messaging, backup), and
  per-cell Argo CD app-of-apps.
- **M5-MULTI-REGION**: active-passive routing table with ownership, RPO/RTO and
  failover owners, consistency policy, active-active guardrails, gateway
  regional routing and allocation/reconciliation modules, validated multi-region
  overlays, failover/rollback automation, and per-cell backup/restore drills.
- **M6-EVIDENCE**: the evidence manifest, schema, README, this document, and the
  verification gate that checks artifact existence, gate wiring, and honest
  status reporting.

## 3. Automated validation

Run all static gates locally:

```bash
bash scripts/verify-karpenter.sh
node scripts/verify-capacity-budgets.mjs
node scripts/verify-scaling-policies.mjs
node scripts/verify-slo-and-chaos.mjs
node scripts/verify-progressive-delivery.mjs
node scripts/verify-benchmark-harness.mjs
node scripts/verify-cells.mjs
node scripts/verify-multi-region.mjs
node scripts/verify-hyperscale-evidence.mjs
node scripts/verify-ci-governance.mjs
```

Live-cluster gate (requires `mongosh` and a running cluster with at least two
shards; this is not runnable locally without infrastructure):

```bash
MONGODB_URI="mongodb://mongos:27017/larekmart_orders" bash scripts/verify-mongodb-sharding.sh
```

Unit and type checks:

```bash
cd apps/api-gateway && node --import tsx --input-type=module -e \
  'const a = await import("./tests/unit/cell-router.test.ts"); await a.runCellRouterTests(); const b = await import("./tests/unit/region-routing.test.ts"); await b.runRegionRoutingTests();'
pnpm check-types
pnpm test
```

The same gates run in CI in the `validate-infra` job of
`.github/workflows/reusable-quality-gates.yml`, together with Kustomize builds
for cell and multi-region overlays.

## 4. Live evidence still required

Each item below is tracked in `liveEvidence` in the manifest with status
`runtime-validation-required`, its harness/script, artifact pattern, command,
and acceptance criteria.

| Evidence                     | Harness / script                                                                           | Expected artifact                                                  | Command                                                                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Staged benchmark             | `infrastructure/load-tests/staged-benchmark.sh` + `scripts/collect-benchmark-evidence.mjs` | `infrastructure/load-tests/results/<run-id>/<stage>-evidence.json` | `STAGES=smoke,baseline,target,sustained FAILURE_INJECTION=1 ./infrastructure/load-tests/staged-benchmark.sh`                                       |
| Regional failover / rollback | `scripts/region-failover.sh`                                                               | `infrastructure/evidence/failover-report.json`                     | `./scripts/region-failover.sh promote --target-region eu-west-1 --report infrastructure/evidence/failover-report.json`                             |
| Backup / restore drill       | `scripts/backup-restore-drill.sh`                                                          | `infrastructure/evidence/backup-restore-drill-report.json`         | `./scripts/backup-restore-drill.sh --namespace larekmart-cell-a --component all --report infrastructure/evidence/backup-restore-drill-report.json` |
| Chaos game days              | `infrastructure/chaos/schedules/`                                                          | `infrastructure/chaos/findings/<drill>-<date>.md`                  | `kubectl apply -k infrastructure/chaos/schedules/`                                                                                                 |
| Cell failure isolation       | `infrastructure/kubernetes/cells/*`                                                        | `infrastructure/evidence/cell-isolation-drill-report.json`         | `kubectl apply -k infrastructure/kubernetes/cells/overlays/cell-a && kubectl apply -k infrastructure/kubernetes/cells/overlays/cell-b`             |

Benchmark evidence is only valid when `executionMode` is `live`. Failover and
restore reports must show `dryRun: false`, objective measurements, and passing
invariants. Chaos and cell isolation drills must record measured outcomes in
their findings documents.

Existing historical findings are kept for reference (for example
`infrastructure/chaos/findings/catalog-replica-lag-drill-2026-11-03.md`) and
are not treated as proof of the remaining live validations.

## 5. Honesty policy

- No fabricated live evidence: unreachable or unmeasured sources are recorded
  as unavailable or left pending, never guessed.
- Dry-runs print the planned commands and emit `mode: "dry-run"` or
  `dryRun: true`; they never write measured reports or pass/fail measurements.
- Static verification reports only what the committed checks actually proved.
- When new live evidence is captured, update `liveEvidence`, the manifest's
  `runtimeValidationSummary.pendingEvidenceIds`, and this table in the same
  change, and re-run `node scripts/verify-hyperscale-evidence.mjs`.

## 6. Related documentation

- [DATA-PLANE-SCALING.md](DATA-PLANE-SCALING.md)
- [SLO.md](SLO.md)
- [PROGRESSIVE-DELIVERY.md](PROGRESSIVE-DELIVERY.md)
- [BENCHMARK-HARNESS.md](BENCHMARK-HARNESS.md)
- [CELL-ARCHITECTURE.md](CELL-ARCHITECTURE.md)
- [MULTI-REGION-DR.md](MULTI-REGION-DR.md)
- [CI-CD.md](CI-CD.md)
- [SCALABILITY-ROADMAP.md](SCALABILITY-ROADMAP.md)
- [FINOPS.md](FINOPS.md)
- [runbooks/online-schema-change.md](runbooks/online-schema-change.md)
- [adr/0008-zero-trust-workload-identity.md](adr/0008-zero-trust-workload-identity.md)
