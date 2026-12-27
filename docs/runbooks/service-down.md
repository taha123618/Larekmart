# Runbook: ServiceDown

**Alert:** `ServiceDown` (`up == 0` for 1m)

## Diagnosis

1. Check pod status and recent events:

   ```bash
   kubectl get pods -n larekmart -l app.kubernetes.io/name=<service> -o wide
   kubectl describe pod -n larekmart -l app.kubernetes.io/name=<service> | tail -40
   kubectl logs -n larekmart -l app.kubernetes.io/name=<service> --tail=200
   ```

2. Confirm whether it is a scrape/network issue vs the process:

   ```bash
   kubectl get endpoints -n larekmart <service>
   kubectl exec -n larekmart deploy/<service> -- wget -qO- http://localhost:<port>/health
   ```

3. Check node pressure and OOM kills (`kubectl describe node`, `kubectl get events -A --sort-by=.lastTimestamp | tail -30`).

## Mitigation

- CrashLoopBackOff: inspect last logs for config/DB/Redis/Kafka connection errors;
  restore dependent secret/config (`SecretStoreSyncFailure` runbook if secrets missing).
- OOMKilled: raise memory limits within pod budget and verify KEDA/HPA scaling.
- Single pod down with replicas healthy: Kubernetes reschedules; if stuck pending,
  check node capacity / Karpenter NodePool (`kubectl get nodepool`, `kubectl get nodes`).
- Rollback the most recent deploy if correlated (`scripts/rollback-deployment.sh <service>`).

## Verify

`up == 1` for all targets and `/health/ready` returns 200.
