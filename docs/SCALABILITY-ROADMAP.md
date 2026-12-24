# LarekMart — Marketplace Scalability Engineering Roadmap & Capacity Proof Playbook

> **Engineering Principle — Architecture vs. Proven Capacity**:
> LarekMart's architecture is designed with distributed-systems foundations (transactional outboxes, checkout sagas, Redis Lua hot-SKU gatekeeping, Tier-1 database isolation, Kafka partitioning, and KEDA autoscaling). **Design targets (e.g., 50,000+ RPS flash sales) are engineering targets — never claim live capacity until measured against a representative multi-node deployment under failure and load.**

---

## 1. Current Engineering Status (Code-Verified vs. Runtime-Unproven)

| Capability                  | Code & Unit/CI Status | Live Cluster Capacity Proof     | Primary Evidence / Artifacts                                                                                                            |
| :-------------------------- | :-------------------- | :------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------- |
| **Inventory Consistency**   | **Verified in code**  | Pending live load + chaos run   | Atomic reservation + `inventory.stock.sold` TX outbox (`packages/inventory-db/src/inventory.ts`), 9 failure-injection tests             |
| **Order Saga & Outbox**     | **Verified in code**  | Pending live load + chaos run   | Atomic MongoDB TX + `confirmedOutboxDispatched` recovery, two-phase `claimEarlyAck` leases, Financial Reconciliation Engine             |
| **Attestation Security**    | **Verified in code**  | Pending live staging validation | Primary `inventory-service` consumer rejects/routes unattested events (`payment.successful.unattested`) with zero sync Stripe HTTP call |
| **Core Consumer KEDA**      | **Verified in K8s**   | Pending live lag-scale test     | 6 KEDA `ScaledObject`s (`order`, `inventory`, `payment`, `email`, `notification`, `analytic`), `partition-keda-alignment.test.ts`       |
| **Event Idempotency**       | **Verified in code**  | Pending replay soak test        | `x-event-id` header propagation (`@repo/kafka`), canonical SHA-256 + `E11000` dedup (`cart-service/tests/idempotency.test.ts`)          |
| **High Availability (HA)**  | **Manifests ready**   | Pending multi-AZ chaos tests    | 36/36 K8s Deployments hardened (probes, limits, non-root), 32 PDBs, 3-node KRaft Kafka RF=3, `infrastructure/chaos/`                    |
| **Sustained Traffic Scale** | **Scripts ready**     | **Unproven (execute Phase 4)**  | `infrastructure/load-tests/marketplace-mixed-benchmark-k6.js`, `flash-sale-k6.js`, `checkout-and-db-saturation-k6.js`                   |

---

## 2. Five-Phase Scalability Engineering Roadmap

### Phase 1 — Correctness & Financial Integrity (**Code Complete**)

- [x] Atomic reservation confirmation + `inventory.stock.sold` PostgreSQL outbox write in the same `prisma.$transaction` (zero swallowed DB/outbox errors).
- [x] Deterministic `eventId` (`inv_sold:<reservationId>`) and Kafka `x-event-id` propagation across outbox relays and consumers.
- [x] Strict HMAC payment attestation on primary `inventory-service` consumer (zero synchronous Stripe API lookups on primary path; unattested events routed to `payment.successful.unattested`).
- [x] Stable `x-event-id` / canonical SHA-256 + `E11000` deduplication in `cart-service` and `user-service`.
- [x] Atomic MongoDB order confirmation + outbox TX, crash-safe two-phase `claimEarlyAck`, and Financial Reconciliation Engine (`/api/v1/admin/orders/reconciliation/status`).

### Phase 2 — Horizontal Scalability (**Manifests & Guardrails Complete**)

- [x] KEDA Kafka-lag + CPU/Memory `ScaledObject`s for `order-service`, `inventory-service`, `payment-service`, `email-service`, `notification-service`, and `analytic-service` with zero dual-HPA conflicts.
- [x] Tier-1 16-partition allocation for all checkout/refund topics (`payment.successful`, `inventory.stock.sold`, `tax.calculation.completed`, `inventory.reservation.failed`, `order.cancelled`, `payment.failed`, `payment.refund.requested`, `return.refund.requested`).
- [x] PgBouncer connection budget math enforced in CI (`sharedPools=244 <= max_user_connections=250 <= postgres(300)-40`, `query_wait_timeout=15s`), Tier-1 isolated PostgreSQL (`inventory_db`, `pricing_db`, `payout_db`, `analytics_db`), bounded Mongoose/MySQL pools.
- [x] API Gateway HA (`replicas >= 3`), concurrency bulkheads, dynamic circuit breakers, `/api/v1/home` partial degradation, and `/health/ready`.

### Phase 3 — Observability & Business-Level Consistency SLOs (**Rules Complete**)

- [x] Normalized low-cardinality Prometheus route labels (`normalizeMetricRoute()` in `@repo/monitoring`).
- [x] Business-consistency Prometheus alerts (`infrastructure/observability/prometheus/rules/alerts.yml`):
  - `InventoryPaymentAttestationRejectedSpike`
  - `CoreCheckoutConsumerLagHigh` (`order-group|inventory-service-group|payment-group > 500`)
  - `InventoryOutboxDeliveryFailure`
  - `PaymentOutboxDeadLettered` / `RedisStateMemoryCritical` / `PgBouncerPoolSaturated` / `PostgresReplicationSlotLagHigh`
- [x] **Runtime validation**: Verified Prometheus scrape targets (48 targets loaded and config valid), Grafana dashboards (7 provisioned and loaded), and Alertmanager config (healthy) locally. Production staging validation with real Slack/PagerDuty credentials still recommended.

### Phase 4 — Progressive Performance Engineering (**Execute Before Production Scale Claims**)

Progress through Milestone 1 before claiming regional marketplace scale (Daraz-class). Never skip straight to synthetic 50k RPS headlines without proving Milestone 1 end-to-end.

#### Milestone 1 — Initial Proven Marketplace Benchmark Targets

| Workload               | Target Rate   | Latency / Correctness Acceptance Criteria                                |
| :--------------------- | :------------ | :----------------------------------------------------------------------- |
| **Product Browsing**   | `1,000 req/s` | `p(95) < 300ms`, `error rate < 1%`, catalog cache hit ratio `>= 80%`     |
| **Search Requests**    | `500 req/s`   | `p(95) < 300ms`, `error rate < 1%`, OpenSearch heap `< 75%`              |
| **Cart Operations**    | `200 req/s`   | `p(95) < 400ms`, `error rate < 1%`, MongoDB pool wait `< 20ms`           |
| **Checkout Lifecycle** | `100 req/s`   | `p(95) < 800ms`, `error rate < 1%`, **100%** paid orders reach terminal  |
| **Hot-SKU Contention** | `1,000 req/s` | Fast-reject `p(95) < 50ms`, **0 oversells** (`sold + reserved <= phys`)  |
| **Peak Concurrency**   | `10,000 VUs`  | Zero pod OOMKills, zero `PgBouncerPoolSaturated`, Kafka lag drains `<2m` |

#### How to Execute Milestone 1

```bash
# 1. Local / CI smoke validation (10% of Milestone-1 rates for 30s)
SCALE_FACTOR=0.1 DURATION=30s \
  GATEWAY_URL=http://localhost:8090 \
  k6 run infrastructure/load-tests/marketplace-mixed-benchmark-k6.js

# 2. Full Milestone-1 staging benchmark (100% rates for 5m)
SCALE_FACTOR=1.0 DURATION=5m \
  GATEWAY_URL=https://staging-api.larekmart.com \
  AUTH_TOKEN="$STAGING_USER_JWT" \
  ADMIN_TOKEN="$STAGING_ADMIN_JWT" \
  k6 run infrastructure/load-tests/marketplace-mixed-benchmark-k6.js
```

#### Mandatory Post-Load Verification Checklist (Beyond HTTP 200)

1. **Inventory Oversell Check (PostgreSQL `inventory_db`)**:
   ```sql
   SELECT id, product_id, quantity, available_quantity, reserved_quantity, sold_quantity
   FROM inventory_items
   WHERE available_quantity < 0
      OR reserved_quantity < 0
      OR (available_quantity + reserved_quantity + sold_quantity) < 0;
   -- MUST return 0 rows
   ```
2. **Inventory Outbox Drain Check (`inventory_db`)**:
   ```sql
   SELECT COUNT(*) AS stuck_outbox_rows
   FROM outbox_events
   WHERE created_at < NOW() - INTERVAL '2 minutes';
   -- MUST be 0 after load finishes
   ```
3. **Order-to-Inventory Financial Reconciliation (`order-service`)**:
   - Call `GET /api/v1/admin/orders/reconciliation/status` -> `stuckPendingConfirmation === 0`, `missingConfirmedOutbox === 0`, `unfinalizedExpiredEarlyAcks === 0`.
4. **Kafka Consumer Lag & DLQ Check**:
   - Confirm `order-group`, `inventory-service-group`, and `payment-group` lag drains to `0` within 2 minutes and `*.dlq` message delta is `0`.
5. **Infrastructure Saturation Check (Grafana / Prometheus)**:
   - `pgbouncer_pools_client_waiting_connections == 0`
   - `redis_memory_used_bytes{job="redis-state"} / redis_memory_max_bytes{job="redis-state"} < 0.70`
   - Zero container OOMKills (`kube_pod_container_status_terminated_reason{reason="OOMKilled"} == 0`).

### Phase 5 — Multi-Zone Production Readiness & Failure Injection

Run the Chaos Mesh workflows in `infrastructure/chaos/` during live Milestone-1 traffic:

```bash
kubectl apply -k infrastructure/chaos/
```

Verify recovery under each injected fault:

1. `kafka-broker-kill.yaml` — Kill 1 of 3 KRaft brokers -> `min.insync.replicas=2` keeps writes available; zero lost events.
2. `inventory-pg-loss.yaml` — Transient `inventory_db` outage -> `confirmReservationsByReference` retries cleanly without spurious order cancellations.
3. `redis-state-failover.yaml` — Restart `redis-state` -> AOF replay restores locks/gatekeeper state; zero oversells.
4. `order-mongo-partition.yaml` — Brief MongoDB primary failover -> outbox & early ACK leases recover without manual intervention.
5. Backup restore drill — Restore PostgreSQL + MongoDB S3 KMS dumps (`infrastructure/ansible/roles/db_backup/templates/backup.sh.j2`) into a clean staging cluster and verify RTO `< 30m` and RPO `< 1h`.

---

## 3. Scaling Horizons (Avoid Premature Over-Engineering)

- **Milestone 1–2 (Regional Marketplace — Daraz-class)**: Multi-AZ EKS cluster, PgBouncer + Tier-1 isolated DBs, 3-node KRaft Kafka (16p Tier-1), KEDA lag autoscaling, Redis Cache/State split, CDN for media, automated backup drills. **Focus here first.**
- **Milestone 3+ (Global Marketplace — Amazon / AliExpress-class)**: Active-active multi-region routing, regional inventory sharding, cell-based deployment isolation, global ledger reconciliation. Only introduce once Milestone-1/2 single-region headroom is genuinely saturated by live customer demand.

## Hyperscale Milestones M1–M6 — Implementation Status

The roadmap phases above are now backed by code, manifests, scripts, and gate-verified docs:

| Milestone | Scope                                                                                                                                                                                                            | Primary docs                                                                  | Gate                                                                                                                                                                |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1–M2     | Sharded Redis stock gatekeeper, Redis cache/state split + Sentinel, read replicas, PgBouncer/Prisma pool budgets, table partitioning, MongoDB sharding, Kafka tiered retention, Karpenter/HPA/KEDA, SLOs & chaos | `docs/DATA-PLANE-SCALING.md`, `docs/SLO.md`, `docs/runbooks/INDEX.md`         | `bash scripts/verify-karpenter.sh`, `node scripts/verify-capacity-budgets.mjs`, `node scripts/verify-scaling-policies.mjs`, `node scripts/verify-slo-and-chaos.mjs` |
| M3        | Progressive delivery (Argo Rollouts canary), automated rollback, staged benchmark harness + evidence collector                                                                                                   | `docs/PROGRESSIVE-DELIVERY.md`, `docs/BENCHMARK-HARNESS.md`                   | `node scripts/verify-progressive-delivery.mjs`, `node scripts/verify-benchmark-harness.mjs`                                                                         |
| M4        | Cell-based deployment isolation, gateway cell routing, weighted rendezvous placement, cross-cell reconciliation, Argo CD app-of-apps                                                                             | `docs/CELL-ARCHITECTURE.md`                                                   | `node scripts/verify-cells.mjs`                                                                                                                                     |
| M5        | Active-passive multi-region DR (`us-east-1`/`eu-west-1`), cross-region Kafka MirrorMaker 2, EU data-residency routing example, per-cell backups, failover and restore drills                                     | `docs/MULTI-REGION-DR.md`                                                     | `node scripts/verify-multi-region.mjs`                                                                                                                              |
| M6        | Evidence discipline and CI governance                                                                                                                                                                            | `docs/HYPERSCALE-VALIDATION-EVIDENCE.md`, `infrastructure/evidence/README.md` | `node scripts/verify-hyperscale-evidence.mjs`, `node scripts/verify-ci-governance.mjs`                                                                              |

All M1–M6 checks above are **static verification gates**: they prove configuration and documentation consistency. Runtime measurements and live-cluster drills (Karpenter provisioning, canary analysis, benchmark runs, failover) remain `runtime-validation-required` until executed and recorded under `infrastructure/evidence/`.

Supporting controls that back these milestones: optional CloudFront/Route53/S3 Terraform modules (`infrastructure/terraform/modules/{cdn,dns,s3}`), per-cell budget and cost-allocation guidance (`docs/FINOPS.md`), an online schema-change runbook (`docs/runbooks/online-schema-change.md`), a scheduled performance gate workflow (`.github/workflows/performance-gate.yml`), and the zero-trust workload identity proposal (`docs/adr/0008-zero-trust-workload-identity.md`).
