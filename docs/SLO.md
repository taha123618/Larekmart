# Service Level Objectives (SLOs) & Error-Budget Policy

This document defines the user-facing reliability targets for Larekmart, how they
are measured, and how error budgets govern releases and operations.

## 1. SLO catalog

| SLO         | User journey                                               | Services in scope                                                                   | Availability objective (rolling 28d) | Latency objective (p99)                |
| ----------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------------- |
| `browsing`  | Browse storefront, product details, catalog, cart, sign-in | `api-gateway`, `product-service`, `catalog-service`, `cart-service`, `auth-service` | **99.9%**                            | < 1000 ms (`BrowsingLatencySloBreach`) |
| `search`    | Storefront search & discovery                              | `api-gateway`, `search-service`                                                     | **99.5%**                            | < 1500 ms (`SearchLatencySloBreach`)   |
| `inventory` | Stock checks and reservation create/confirm                | `inventory-service`                                                                 | **99.9%**                            | < 500 ms (`InventoryLatencySloBreach`) |
| `checkout`  | Order creation, payment authorization, checkout APIs       | `api-gateway`, `order-service`, `payment-service`                                   | **99.95%**                           | < 1000 ms (`CheckoutLatencySloBreach`) |

### 1.1 SLI definitions

All Node services emit metrics through `@repo/monitoring`:

- **Availability SLI** = non-5xx request ratio over the window:

  ```promql
  sum(rate(http_requests_total{service=~"<scope>",status!~"5.."}[W]))
  /
  clamp_min(sum(rate(http_requests_total{service=~"<scope>"}[W])), 1e-9)
  ```

  `4xx` client errors are excluded from availability failures by design.

- **Latency SLI** = p99 latency from `http_request_duration_ms{quantile="0.99"}`
  aggregated with `max by (service)` across the SLO scope.
- **Error-budget burn rate** = `(1 - availability_ratio) / (1 - objective)`.

Windows recorded: `5m`, `30m`, `1h`, `6h` (`infrastructure/observability/prometheus/rules/slo-recording.yml`).

## 2. Alerting (multi-window, multi-burn-rate)

Defined in `infrastructure/observability/prometheus/rules/slo-alerts.yml`:

| Alert                          | Burn rate condition             | Severity | Meaning                                            |
| ------------------------------ | ------------------------------- | -------- | -------------------------------------------------- |
| `<Slo>ErrorBudgetBurnCritical` | 5m > 14.4 **and** 1h > 14.4     | critical | 2% of 28d budget consumed in 1h (page immediately) |
| `<Slo>ErrorBudgetBurnWarning`  | 30m > 6 **and** 6h > 6          | warning  | 5% of budget consumed in 6h (ticket / investigate) |
| `<Slo>LatencySloBreach`        | p99 above SLO for 10m           | warning  | Latency SLO violation on a scoped service          |
| `SloErrorBudgetExhausted`      | 1h burn > 1 for any SLO for 30m | warning  | Burning faster than the sustainable rate           |

Every alert carries `runbook_url` pointing at `docs/runbooks/error-budget-burn.md` or
`docs/runbooks/high-latency-p99.md`.

## 3. Error-budget policy

1. **Budget remaining ≥ 25%**: normal release cadence, canary rollouts proceed.
2. **Budget remaining 5–25%**: reliability review required before risky rollouts;
   progressive delivery holds extended at 10% canary.
3. **Budget remaining < 5% or fast burn critical**: feature freeze for the affected
   SLO, rollback of recent changes if correlated, focus on error-budget recovery.
4. The burn alerts page the service on-call via Alertmanager (`severity=critical`)
   and post to Slack (`warning`). All pages require a documented follow-up in the
   incident record within 24 hours.

## 4. Deployment of rules

- **Prometheus Operator / kube-prometheus-stack**: two `PrometheusRule` objects
  labeled `release: kube-prometheus-stack` are applied by Argo CD
  (`infrastructure/argocd/applications/observability-monitoring.yaml`):
  - `observability/larekmart-slo-rules` — generated from the two YAML files above.
  - `observability/larekmart-platform-rules` — `infrastructure/kubernetes/observability/monitoring/prometheusrule-platform.yaml`,
    a mirror of `alerts.yml`.
- **Standalone Prometheus (Docker Compose)**: mount `slo-recording.yml`,
  `slo-alerts.yml`, and `alerts.yml` under `/etc/prometheus/rules/` and re-enable
  `rule_files` (the local compose config runs Prometheus in agent mode with
  `remote_write: []`; add a central write endpoint in `prometheus.yml` or in the
  Helm values `prometheus.remoteWrite` when one exists).
- Keep `PrometheusRule`, rule YAML files, runbooks, and this doc synchronized:
  `node scripts/verify-slo-and-chaos.mjs` checks alert/runbook coverage and rule
  parity in CI.

## 5. Automated chaos validation

Scheduled Chaos Mesh experiments live in `infrastructure/chaos/schedules/`
(weekly game-day cadence, off-peak business hours) and exercise the failure
modes that erode these SLOs:

| Schedule                       | Chaos type             | Target                           | Expected SLO behavior                                                                         |
| ------------------------------ | ---------------------- | -------------------------------- | --------------------------------------------------------------------------------------------- |
| `weekly-gateway-pod-kill`      | PodChaos `pod-kill`    | `api-gateway`                    | Checkout/browsing error rate stays within budget; traffic shifts to healthy replicas          |
| `weekly-inventory-db-latency`  | NetworkChaos delay     | `inventory-service` → PostgreSQL | Gatekeeper fast-fail prevents oversell; inventory latency burn stays below critical threshold |
| `weekly-order-mongo-partition` | NetworkChaos partition | `order-service` ↔ MongoDB       | Order outbox buffers durably; checkout availability recovers within budget window             |
| `weekly-kafka-broker-kill`     | PodChaos `pod-kill`    | Kafka brokers                    | Consumer lag alert fires and recovers; no SLO budget exhaustion                               |
| `weekly-redis-state-failover`  | PodChaos `pod-kill`    | `redis-state`                    | Gatekeeper/outbox replay recovers; checkout availability burn warning at most                 |

Results are recorded per drill under `infrastructure/chaos/findings/` (see
`infrastructure/chaos/README.md`).
