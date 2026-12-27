# FinOps & Cost Governance

Hyperscale topologies multiply cost: every cell duplicates the full application tier,
databases, cache, search, and Kafka, and cross-region replication adds storage, WAF,
and egress. Cost governance is therefore part of the architecture, not an afterthought.

## 1. Cost drivers in the current topology

| Driver                                   | Where it comes from                                              | Control                                                                                                 |
| ---------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Per-cell duplicate stack                 | `infrastructure/kubernetes/cells/base` (all 28 services + data)  | Per-cell `ResourceQuota`/`LimitRange`, right-sized requests, scale-to-zero for non-hot cells            |
| Stateful duplication (Kafka/Mongo/PG/OS) | `infrastructure/kubernetes/base/data`, `messaging`               | Managed services where cheaper than self-hosted ops time; tiered retention (`KAFKA_TIER*_RETENTION_MS`) |
| Cross-region replication                 | `docs/MULTI-REGION-DR.md` replication mechanisms                 | Replicate only owner-region domains that need DR; keep passive cell scale minimal while idle            |
| Backup storage                           | `infrastructure/kubernetes/cells/base/cell-backup.yaml` (7 days) | Retention policy and off-peak schedules                                                                 |
| Edge egress                              | CloudFront distribution (`infrastructure/terraform/modules/cdn`) | Cache-hit ratio, price class, compression                                                               |
| Observability retention                  | `kube-prometheus-stack` (Prometheus 15d, 50Gi)                   | Tiered retention; low-cardinality labels; drop noisy metrics before they reach Prometheus               |
| Idle node capacity                       | Karpenter NodePools, HPA minima                                  | Aggressive consolidation and conservative scale-down (300s) to avoid flapping                           |

## 2. Tagging and label conventions

- **Cloud resources** receive the Terraform default tags `Project=larekmart`,
  `Environment=<env>`, `ManagedBy=Terraform` (see `infrastructure/terraform/versions.tf`).
- **Cell and region identity** is carried on Kubernetes objects via
  `larekmart.io/component`, and rendered region/cell overlays add
  `larekmart.io/region` and `larekmart.io/region-role` labels.
- Cost allocation groups by `larekmart.io/cell` and `larekmart.io/region` labels so
  spend can be attributed per cell and per region without adding high-cardinality
  labels to metrics.

## 3. Per-cell budget model

Define a monthly budget per cell and track it with the same SLO discipline as
reliability. The model is intentionally formula-based rather than a hardcoded number
because instance pricing changes:

```
monthlyCellCost =
    compute(nodes * instanceHourlyRate)
  + data(postgres, mongodb, redis, opensearch, kafka storage + IO)
  + observability(seriesCount * retentionDays)
  + network(egress + replication)
```

Alerts to add once a cost source is wired:

- **Warning** when a cell exceeds 80% of its monthly budget.
- **Critical** when projected month-end spend exceeds 100% of budget or a cell
  exceeds its `ResourceQuota` footprint for more than 24 hours.
- **Drift** alert when a new deployment or StatefulSet lands in a cell without the
  required `larekmart.io/cell` label.

## 4. OpenCost / Kubecost integration

Real-time Kubernetes cost allocation requires OpenCost or Kubecost. The integration
is intentionally not enabled by default (it adds a daemonset and a metrics backend).
When enabling it, deploy it once per cluster, not once per cell:

1. Add an Argo CD `Application` for the OpenCost Helm chart from
   `https://opencost.github.io/opencost-helm-chart` (chart `opencost`) in the
   `observability` namespace.
2. Point Prometheus at the OpenCost metrics endpoint and add a dashboard for
   per-cell/per-namespace cost.
3. Enable Kubecost/OpenCost budget alerts and route them to Alertmanager using the
   `warning` severity.
4. Keep the budget artifact under version control in the same change that enables
   the tool, not in a manual dashboard only.

## 5. Cost review cadence

- **Weekly**: review per-cell cost and the cost of cross-region replication lag and
  backup retention.
- **Per release**: ensure no new service, Datastore, or cell was added without a cost
  estimate and a budget entry.
- **Per milestone**: re-run the capacity model in `docs/SCALABILITY-ROADMAP.md` and
  compare it with measured benchmark evidence before scaling a cell or adding a region.
