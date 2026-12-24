# Runbook: SLO Error-Budget Burn

**Alerts:** `Browsing|Search|Inventory|CheckoutErrorBudgetBurnCritical`,
`Browsing|Search|Inventory|CheckoutErrorBudgetBurnWarning`, `SloErrorBudgetExhausted`

## 1. Triage (first 5 minutes)

1. Confirm the SLO and time window in the alert labels (`slo=browsing|search|inventory|checkout`).
2. Open the SLO overview in Grafana and inspect the burn-rate recording rules:

   ```promql
   slo:checkout_error_budget_burn_rate:ratio_5m
   slo:checkout_error_budget_burn_rate:ratio_1h
   slo:checkout_availability:ratio_5m
   ```

3. Identify the dominant failing service:

   ```promql
   sum by (service) (rate(http_requests_total{status=~"5.."}[5m]))
   /
   clamp_min(sum by (service) (rate(http_requests_total[5m])), 1e-6)
   ```

4. Compare against recent deployments/rollouts (`kubectl argo rollouts get rollout <name> -n larekmart`)
   and the active chaos schedule (`kubectl get schedule -n larekmart`).

## 2. Mitigation

- **Fast burn critical**: immediately pause progressive rollouts
  (`kubectl argo rollouts abort <rollout> -n larekmart`) and run
  `scripts/rollback-deployment.sh <service>` if the degradation started after a release.
- **Saturation symptoms** (CPU/memory/DB connections): follow the relevant
  dependency runbooks — `database-saturation.md`, `redis-failover.md`, `kafka-and-cdc.md`.
- **Traffic spike**: verify KEDA/HPA scaled out; check `workload-connection-budgets`
  caps and circuit breaker state (`gateway_circuit_breaker_state`).
- **Dependency outage on one cell** (when cells are enabled): drain the affected
  cell at the gateway using the cell placement map; see `docs/CELLS.md`.

## 3. Error-budget policy actions

- Budget remaining < 25%: reliability review before further risky changes.
- Budget remaining < 5% or critical fast burn: feature freeze for the SLO,
  rollback suspect changes, recover budget before resuming releases.

## 4. Verify recovery & follow-up

- Burn-rate alerts resolve and `slo:<slo>_availability:ratio_1h` returns above objective.
- Confirm synthetic probes pass (`SyntheticCheckoutProbeFailure` absent).
- Record incident timeline, contributing factors, and a follow-up action item within 24h.
