# Runbook: HighLatencyP99 / SLO Latency Breach

**Alerts:** `HighLatencyP99`, `BrowsingLatencySloBreach`, `SearchLatencySloBreach`,
`InventoryLatencySloBreach`, `CheckoutLatencySloBreach`, `SyntheticProbeLatencyHigh`

## Diagnosis

1. Identify slow services and routes:

   ```promql
   topk(10, max by (service, route) (http_request_duration_ms{quantile="0.99"}))
   ```

2. Compare with gateway duration histogram and upstream errors:

   ```promql
   histogram_quantile(0.99, sum by (le, service) (rate(gateway_request_duration_seconds_bucket[5m])))
   ```

3. Check database connection saturation:
   `PgBouncerClientWaitHigh`, pool metrics (`pgbouncer_pools_client_waiting_connections`),
   slow queries, and read-replica replication lag.
4. Check Redis latency/evictions, Kafka consumer lag, and CPU throttling
   (`container_cpu_cfs_throttled_periods_total`).
5. Verify scaling: is HPA/KEDA at `maxReplicas` cap? Check pod count vs
   `workload-connection-budgets`.

## Mitigation

- Saturated DB pool: follow `database-saturation.md`; reduce pool pressure via PgBouncer.
- Hot partition/oversell storm: check inventory gatekeeper fast-reject rate and Redis state.
- Read-replica lag: RYW middleware falls back to primary; confirm `catalog-service` primary failover.
- Scale bottleneck: raise replicas within budget caps or enable additional Karpenter nodes
  (`kubectl get nodes`, `kubectl get nodepool larekmart-general -o yaml`).
- Recent deploy: abort/rollback canary.

## Verify

p99 below SLO threshold for 15 minutes; burn-rate alerts resolved.
