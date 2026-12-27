# Runbook: Synthetic Probe Failures

**Alerts:** `SyntheticCheckoutProbeFailure`, `SyntheticReadProbeDegraded`, `SyntheticProbeLatencyHigh`

## Diagnosis

- Inspect canary probe metrics from api-gateway:

  ```promql
  canary_probe_runs_total
  canary_probe_consecutive_failures
  canary_probe_sla_percentage
  canary_probe_duration_seconds
  ```

- Check probe execution logs at gateway; confirm whether failures are global or localized
  (single service, single cell, single dependency).
- Compare with real traffic SLOs — probes often fire before user-facing burn alerts.

## Mitigation

- Route-specific failure: follow `high-error-rate.md` / `service-down.md` for the probe's target.
- Checkout probe failure: follow `checkout-consistency.md` and `database-saturation.md`.
- Read probe degraded: check search/product/OpenSearch and read-replica lag
  (`catalog-replica-replication-lag` findings in chaos docs).
- Latency: follow `high-latency-p99.md`.

## Verify

`canary_probe_consecutive_failures == 0` and `canary_probe_sla_percentage` recovers,
read/checkout synthetic scenarios pass end-to-end.
