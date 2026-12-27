# Scheduled Automated Chaos Drills

These Chaos Mesh `Schedule` resources run recurring, off-peak failure-injection
drills as automated game days. They are intentionally **not** part of the base
application kustomization: apply them only to environments where automated
chaos is enabled (staging and production after observability + SLO alerts are
healthy).

## Prerequisites

- Chaos Mesh installed (see `../README.md`).
- Prometheus recording/alerting rules for SLOs deployed
  (`infrastructure/observability/prometheus/rules/slo-recording.yml` and
  `slo-alerts.yml`).
- On-call notified; change-freeze windows respected.

## Apply / suspend

```bash
kubectl kustomize infrastructure/chaos/schedules
kubectl apply -k infrastructure/chaos/schedules

# Global pause during a release freeze or incident:
kubectl annotate schedule --all -n larekmart chaos-mesh.org/pause=true \
  --overwrite
kubectl annotate schedule --all -n larekmart chaos-mesh.org/pause-
```

## Cadence (UTC, weekly)

| Schedule                       | Day/Time  | Chaos                          | Target                         | Primary SLO exercised                 |
| ------------------------------ | --------- | ------------------------------ | ------------------------------ | ------------------------------------- |
| `weekly-gateway-pod-kill`      | Mon 01:00 | PodChaos pod-kill              | `api-gateway` pod              | browsing/checkout availability        |
| `weekly-inventory-db-latency`  | Tue 02:00 | NetworkChaos delay 300ms±100ms | `inventory-service` → postgres | inventory latency / checkout          |
| `weekly-order-mongo-partition` | Wed 02:00 | NetworkChaos partition         | `order-service` ↔ mongo       | checkout availability                 |
| `weekly-kafka-broker-kill`     | Thu 02:00 | PodChaos pod-kill              | Kafka broker                   | async lag / checkout consistency      |
| `weekly-redis-state-failover`  | Fri 02:00 | PodChaos pod-kill              | `redis-state`                  | checkout consistency / inventory      |
| `weekly-product-cpu-stress`    | Sat 03:00 | StressChaos cpu 70%            | 1 `product-service` pod        | browsing latency + autoscaling signal |

## Evidence & findings

Each drill writes Chaos Mesh results (`kubectl get schedule,workflow,podchaos,networkchaos,stresschaos -n larekmart`).
Record outcomes in `infrastructure/chaos/findings/<YYYY-MM-DD>-<schedule>.md`
including: SLO burn observed, alerts fired, autoscaling reaction, recovery time,
and any invariant violations (must be zero for the inventory ledger).
