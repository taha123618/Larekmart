# Runbook: Kubernetes Pod & Node Capacity

**Alerts:** `PodCrashLooping`, `PodNotReady`, `DeploymentReplicasMismatch`,
`HighCPUUsage`, `LowMemoryAvailable`, `DiskSpaceRunningLow`, `DiskSpaceCritical`

## Diagnosis

```bash
kubectl get pods -n larekmart --field-selector=status.phase!=Running
kubectl get events -n larekmart --sort-by=.lastTimestamp | tail -30
kubectl top nodes
kubectl top pods -n larekmart --sort-by=cpu | head -20
kubectl get nodepool larekmart-general -o yaml
kubectl describe node <node> | grep -A5 -E "Conditions|Allocated resources"
```

## Mitigation

- **Pending pods**: check Karpenter NodePool limits (`spec.limits.cpu/memory`),
  instance type/zone availability, and AWS capacity; verify discovery tags
  (`karpenter.sh/discovery=larekmart-eks`) on private subnets and cluster SG.
- **CrashLooping**: inspect logs; check liveness/readiness probe thresholds and
  dependency connectivity.
- **Replica mismatch**: KEDA/HPA unable to scale — check `kubectl get hpa,scaledobject -n larekmart`,
  prometheus-adapter health (`kubectl logs -n observability deploy/prometheus-adapter`).
- **Disk pressure**: clean ephemeral data; confirm node root volume (100Gi encrypted gp3),
  log retention, and Loki/Prometheus retention. Evict/scale bursty workloads via Karpenter consolidation.
- **Node pressure**: consider raising NodePool limits or adding a dedicated pool for hot workloads.

## Verify

All pods Running/Ready, no probe failures, `kubectl top nodes` headroom recovered,
`scripts/verify-karpenter.sh` passes.
