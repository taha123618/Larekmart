# Staged Benchmark Harness & Evidence Collection

This harness produces reproducible, infrastructure-backed capacity evidence for
Larekmart's Milestone-1 benchmark targets (see `docs/SCALABILITY-ROADMAP.md`).
It never fabricates results: an unreachable source is recorded as
`available: false` with an error string, and a report is only valid when
`executionMode` is `"live"`.

## Stages

`infrastructure/load-tests/staged-benchmark.sh` runs these k6 stages using
`infrastructure/load-tests/marketplace-mixed-benchmark-k6.js`:

| Stage       | Scale factor | Duration | Purpose                                     |
| ----------- | ------------ | -------- | ------------------------------------------- |
| `smoke`     | 0.05         | 60s      | CI/local sanity                             |
| `baseline`  | 0.25         | 3m       | Warm-up baseline artifact                   |
| `target`    | 1.0          | 5m       | Milestone-1 target-rate benchmark           |
| `sustained` | 1.0          | 15m      | Sustained soak + optional failure injection |

The sustained stage can inject a mid-load fault by applying
`infrastructure/chaos/benchmark-failure-injection.yaml` (a PodChaos pod-kill of
one `api-gateway` pod) after `FAILURE_INJECTION_DELAY_SECONDS` (default 120s).
The experiment is always removed on exit.

## Recorded artifacts

Every stage writes to `infrastructure/load-tests/results/<run-id>/`:

- `<stage>-k6-summary.json` — raw k6 summary-export.
- `<stage>-k6.log` — full k6 output.
- `<stage>-evidence.json` — normalized summary + raw source snapshots.
- `<stage>-evidence.json.meta.json` — run metadata and invariant status.
- `<stage>-summary.md` — human-readable summary.

### Required metrics

| Category          | Recorded fields                                                                            | Source                                                                                                                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP & iterations | actual HTTP RPS, iteration rate, dropped iterations, p50/p95/p99, error rate, timeout rate | k6 summary (`http_reqs`, `iterations`, `dropped_iterations`, `http_req_duration`, `marketplace_unexpected_error_rate`, `marketplace_timeout_rate`)                                                              |
| DB                | query latency, non-share locks, PgBouncer connection wait, active connections              | Prometheus (`pg_stat_activity_max_tx_duration`, `pg_locks_count`, `pgbouncer_pools_*`)                                                                                                                          |
| Redis             | command latency, primary memory utilization, up state                                      | Prometheus (`redis_commands_duration_seconds_total`, `redis_commands_total`, `redis_memory_*`, `redis_up`)                                                                                                      |
| Kafka             | event age, consumer lag, DLQ unread/routed                                                 | `kafka_consumer_event_age_seconds` (emitted by `@repo/kafka` via `@repo/monitoring` shared registry), `kafka_consumergroup_lag_sum`, `kafka_consumer_dlq_messages_total`, `larekmart_kafka_dlq_unread_messages` |
| Durability        | durable reservation count, durable order count                                             | PostgreSQL `inventory_reservations`, MongoDB `orders`                                                                                                                                                           |
| Invariant         | `availableQuantity + reservedQuantity + soldQuantity = quantity` violations + checked rows | PostgreSQL `inventory_items` (durable ledger authority)                                                                                                                                                         |
| Cluster           | pod restarts (15m), OOMKills, node count                                                   | Prometheus + kubectl snapshot fallback                                                                                                                                                                          |

## Invariant enforcement

`scripts/collect-benchmark-evidence.mjs` executes:

```sql
SELECT COUNT(*) FILTER (
  WHERE "availableQuantity" < 0
     OR "reservedQuantity" < 0
     OR "soldQuantity" < 0
     OR ("availableQuantity" + "reservedQuantity" + "soldQuantity") <> "quantity"
) AS invariant_violations,
COUNT(*) AS checked_rows
FROM inventory_items;
```

Any non-zero violation count makes the collector exit `2` and the harness abort
the run. The same invariant is also enforced at the database layer by the
`inventory_items_nonnegative_quantities_check` and
`inventory_items_quantity_breakdown_check` constraints.

## Running

```bash
# Full staged run against staging
GATEWAY_URL=https://staging-api.larekmart.com \
AUTH_TOKEN="$STAGING_USER_JWT" ADMIN_TOKEN="$STAGING_ADMIN_JWT" \
PROMETHEUS_URL=https://prometheus.staging.larekmart.com \
INVENTORY_DATABASE_URL="postgresql://..." \
MONGODB_URI="mongodb://..." \
STAGES=smoke,baseline,target,sustained \
FAILURE_INJECTION=1 \
  ./infrastructure/load-tests/staged-benchmark.sh
```

For local use, `PROMETHEUS_URL` defaults to `http://localhost:9090`.

### CI performance regression gate

`.github/workflows/performance-gate.yml` runs the same harness on a nightly
schedule (`0 3 * * *`) and on manual `workflow_dispatch` with a choice of stage
(`smoke`, `baseline`, `target`, `sustained`) and optional fault injection. It
maps repository secrets (`PERF_GATEWAY_URL`, `PERF_AUTH_TOKEN`,
`PERF_ADMIN_TOKEN`, `PERF_PROMETHEUS_URL`, `PERF_INVENTORY_DATABASE_URL`,
`PERF_MONGODB_URI`) into the harness environment and fails closed when any
required value is missing. After the run, it rejects evidence whose
`executionMode` is not `live` or whose `summary.inventoryInvariant.violations`
is non-zero, then uploads the run directory as an artifact.

## Verification

```bash
node scripts/verify-benchmark-harness.mjs
bash -n infrastructure/load-tests/staged-benchmark.sh
node --check scripts/collect-benchmark-evidence.mjs
node --check infrastructure/load-tests/marketplace-mixed-benchmark-k6.js
```

The schema for generated evidence lives at
`infrastructure/load-tests/benchmark-evidence.schema.json`.
