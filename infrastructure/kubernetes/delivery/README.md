# Progressive Delivery (Argo Rollouts Canary)

This directory contains opt-in canary delivery resources for Larekmart. They are
validated in CI but **not** included in the base kustomization so clusters
without Argo Rollouts CRDs stay unaffected.

## Contents

| File                       | Purpose                                                                                                                          |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `analysis-templates.yaml`  | Prometheus `AnalysisTemplate`s: `success-rate`, `latency-p99`, `checkout-availability`. Failures automatically abort the canary. |
| `rollout-api-gateway.yaml` | `Rollout` for `larekmart-api-gateway` + canary `Service`. Replaces the base Deployment when adopted.                             |
| `kustomization.yaml`       | Bundle for `kubectl apply -k infrastructure/kubernetes/delivery`.                                                                |

## Canary strategy

`larekmart-api-gateway` progresses through traffic weights: **10% → 25% → 50% →
75% → 100%** with pause windows (2m, 3m, 5m, 3m). NGINX canary routing is
attached to the dedicated `larekmart-api-ingress` (api.larekmart.com) so
storefront/admin/seller ingress hosts are never touched by canary split rules.

Background analysis (`startingStep: 1`) evaluates every minute:

- `success-rate` from `http_requests_total{service="api-gateway"}` — passes at
  ≥ 95%, fails (aborts) below 90% for 2 evaluations.
- `latency-p99` from `http_request_duration_ms{service="api-gateway",quantile="0.99"}`
  — passes ≤ 1000ms, fails above 1500ms for 2 evaluations.

On analysis failure (or `progressDeadlineAbort` after 600s), Argo Rollouts
immediately aborts the rollout and returns 100% of traffic to the stable
ReplicaSet; the failed ReplicaSet scales down after `abortScaleDownDelaySeconds: 30`.
This is the automated rollback path; see `scripts/rollback-deployment.sh` for
manual abort/undo.

## Adopting in an overlay

1. Install Argo Rollouts (CRDs + controller) in the cluster.
2. In the target overlay, delete the base `Deployment/larekmart-api-gateway`:

   ```yaml
   patches:
     - target:
         kind: Deployment
         name: larekmart-api-gateway
       patch: |
         $patch: delete
         apiVersion: apps/v1
         kind: Deployment
         metadata:
           name: larekmart-api-gateway
   ```

3. Include `infrastructure/kubernetes/delivery` as a resource in the overlay.
4. Ensure Prometheus in `observability` is reachable at
   `kube-prometheus-stack-prometheus.observability.svc.cluster.local:9090`.
5. Keep `larekmart-api-gateway` Service selector untouched; Argo Rollouts injects
   `rollouts-pod-template-hash` into stable and canary Services automatically.

To migrate internal services (inventory/order/payment), use
`kubectl argo rollouts convert deployment <name> -n larekmart` and add the same
`analysis` block; internal traffic split requires a service mesh or Gateway API
plugin (not installed by default).

## Commands

```bash
kubectl kustomize infrastructure/kubernetes/delivery
kubectl apply -k infrastructure/kubernetes/delivery
kubectl argo rollouts get rollout larekmart-api-gateway -n larekmart --watch
kubectl argo rollouts promote larekmart-api-gateway -n larekmart
kubectl argo rollouts abort larekmart-api-gateway -n larekmart
./scripts/rollback-deployment.sh larekmart-api-gateway
```
