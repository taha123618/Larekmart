# Runbook: HighErrorRate

**Alert:** `HighErrorRate` — 5xx rate > 5% for 2m on a service.

## Diagnosis

1. Find affected routes/services:

   ```promql
   topk(10, sum by (service, route, status) (rate(http_requests_total{status=~"5.."}[5m])))
   ```

2. Correlate with gateway errors and downstream status:

   ```promql
   sum by (service) (rate(gateway_proxy_errors_total[5m]))
   sum by (service) (rate(gateway_proxy_timeouts_total[5m]))
   ```

3. Inspect structured logs for `level=error` and `x-request-id` from the failing window.
4. Check circuit breaker state (`gateway_circuit_breaker_state`) and whether a
   dependency is unhealthy (`ServiceDown`, DB/Redis/Kafka alerts).

## Mitigation

- Dependency outage: fix dependency first (see `database-saturation.md`,
  `redis-failover.md`, `kafka-and-cdc.md`).
- Recent rollout: abort/rollback (`kubectl argo rollouts abort <rollout> -n larekmart`
  then `scripts/rollback-deployment.sh <service>`).
- Overload: confirm autoscaling (HPA/KEDA custom metrics) and rate limiting are active;
  verify pod capacity against `workload-connection-budgets`.
- Schema/event incompatibility: check Schema Registry alert and consumer DLQs.

## Verify

5xx ratio < 1% for 10 minutes, error-budget burn alerts resolved.
