# Uptime Blackbox Probes Runbook

Covers synthetic uptime alerts produced by the Blackbox Exporter:

- `UptimeProbeFailed`
- `UptimeProbeDegraded`
- `UptimeProbeLatencyHigh`
- `UptimeTlsCertificateExpiring`

## How probes work

- **Local / Compose**: `prom/blackbox-exporter` scrapes HTTP targets (`api-gateway`, `client`, `admin`, `product-service`) and TCP dependencies (`postgres`, `redis`, `kafka`, `mongo`) via the `blackbox-http` and `blackbox-tcp` Prometheus jobs.
- **Kubernetes**: `infrastructure/kubernetes/observability/monitoring/blackbox-exporter.yaml` deploys the exporter in `observability`; `probes-uptime.yaml` declares `Probe` resources for external hostnames and in-cluster Services.
- Metrics: `probe_success` (1/0), `probe_duration_seconds`, `probe_http_status_code`, `probe_ssl_earliest_cert_expiry`.

## Diagnosis

1. Confirm the failing target:

   ```bash
   # Kubernetes
   kubectl get probe -n observability
   kubectl run curl-debug --rm -it --image=curlimages/curl:8.10.1 -- \
     curl -sS -o /dev/null -w "%{http_code} %{time_total}s\n" <target-url>

   # Local Compose (probe manually through the exporter)
   curl -sS "http://127.0.0.1:9115/probe?module=http_2xx&target=http://api-gateway:8090/health"
   ```

2. Check Prometheus for the active state:
   ```promql
   probe_success{instance="<target>"}
   probe_duration_seconds{instance="<target>"}
   ```
3. Correlate with service logs and recent rollouts:
   ```bash
   kubectl rollout history deployment/<service> -n larekmart
   kubectl logs -n larekmart deploy/<service> --tail=200
   ```

## Remediation

| Alert                          | Severity | Action                                                                                                                                                                              |
| ------------------------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UptimeProbeFailed`            | critical | Verify DNS, ingress, TLS, and pod readiness. Restart/roll back the failing deployment if it stopped responding after a release. Verify the blackbox-exporter pod itself is running. |
| `UptimeProbeDegraded`          | warning  | Investigate intermittent 5xx/timeouts; check upstream latency, database saturation, and ingress retries.                                                                            |
| `UptimeProbeLatencyHigh`       | warning  | Check service p99 latency, database/PgBouncer contention, and network path between exporter and target.                                                                             |
| `UptimeTlsCertificateExpiring` | warning  | Verify cert-manager Certificate status and renew via ACME if renewal stalled.                                                                                                       |

## Escalation

- If external probes fail while internal probes pass, suspect DNS, CDN, WAF, or ingress controller issues.
- If both fail, page the platform on-call and follow `docs/runbooks/service-down.md`.
