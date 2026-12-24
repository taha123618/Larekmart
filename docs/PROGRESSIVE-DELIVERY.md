# Progressive Delivery (Canary) & Automated Rollback

Larekmart ships API changes through a gated canary pipeline instead of a single
100% rollout. The delivery bundle lives in `infrastructure/kubernetes/delivery`
and is opt-in so clusters without Argo Rollouts CRDs keep working unchanged.

## 1. Canary pipeline

| Stage | Traffic | Pause | Gate                                          |
| ----- | ------- | ----- | --------------------------------------------- |
| 1     | 10%     | 2m    | `success-rate` + `latency-p99`                |
| 2     | 25%     | 3m    | `success-rate` + `latency-p99`                |
| 3     | 50%     | 5m    | `success-rate` + `latency-p99`                |
| 4     | 75%     | 3m    | `success-rate` + `latency-p99`                |
| 5     | 100%    | —     | Rollout completes, old ReplicaSet scaled down |

### Routing

- `Rollout/larekmart-api-gateway` uses the NGINX traffic router with
  `stableIngress: larekmart-api-ingress`.
- The base ingress was split so `api.larekmart.com` lives in its own Ingress
  (`larekmart-api-ingress`). Canary split annotations are therefore scoped to
  the API host and never touch `larekmart.com`, `admin.larekmart.com`, or
  `seller.larekmart.com`.

### Analysis (automatic abort)

Each metric is evaluated every minute against in-cluster Prometheus
(`kube-prometheus-stack-prometheus.observability.svc.cluster.local:9090`):

| Template                | Success     | Failure (aborts after 2) | Source                                                            |
| ----------------------- | ----------- | ------------------------ | ----------------------------------------------------------------- |
| `success-rate`          | `>= 0.95`   | `< 0.90`                 | `http_requests_total{service="api-gateway"}`                      |
| `latency-p99`           | `<= 1000ms` | `> 1500ms`               | `http_request_duration_ms{service="api-gateway",quantile="0.99"}` |
| `checkout-availability` | `>= 0.999`  | `< 0.995`                | `api-gateway`, `order-service`, `payment-service` success ratio   |

`progressDeadlineSeconds: 600` with `progressDeadlineAbort: true` ensures a
stalled rollout is also aborted automatically. `abortScaleDownDelaySeconds: 30`
keeps the failed canary ReplicaSet around briefly for debugging before it is
removed.

## 2. Automated rollback

1. **In-flight canary failure** — Argo Rollouts aborts the AnalysisRun and sends
   100% of traffic back to the stable ReplicaSet.
2. **Post-deploy regression** — run the rollback helper:

   ```bash
   ./scripts/rollback-deployment.sh larekmart-api-gateway --dry-run
   ./scripts/rollback-deployment.sh larekmart-api-gateway
   ./scripts/rollback-deployment.sh inventory-service 3
   ```

   For a `Rollout`, the script runs `kubectl argo rollouts abort` then
   `undo --to-revision` (or patches `spec.abort=true` when the plugin is
   unavailable). For a plain `Deployment`, it runs `kubectl rollout undo`.

## 3. Adopting in an overlay

1. Install Argo Rollouts (CRDs + controller).
2. In the target overlay delete the base
   `Deployment/larekmart-api-gateway` (patch `$patch: delete`).
3. Add `infrastructure/kubernetes/delivery` as a kustomize resource.
4. Ensure the Prometheus address is reachable from the Rollouts controller.

See `infrastructure/kubernetes/delivery/README.md` for the exact patch and
commands.

## 4. Verification

```bash
node scripts/verify-progressive-delivery.mjs
bash -n scripts/rollback-deployment.sh
kustomize build infrastructure/kubernetes/delivery > /dev/null
```

CI runs these in the `Infrastructure & Manifest Validation` job.
