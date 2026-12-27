# Larekmart Observability & Telemetry Configuration

This directory contains configuration files, alert rules, and dashboards for the Larekmart observability stack.

> **Note**: The YAML and JSON files in this directory (`prometheus.yml`, `alerts.yml`, `alertmanager.yml`, `dashboards/*.json`, `loki.yml`, `promtail.yml`, `cloudwatch-exporter/config.yml`) are **application configuration files** for telemetry daemons, not raw Kubernetes API manifests. Do not pass them directly to `kubectl apply -f`. The one Kubernetes-ready bundle is `falco/` (`kustomization.yaml` renders the Falco DaemonSet, RBAC, Service and generated `falco-rules` ConfigMap); it is synced by Argo CD app `observability-security`. Kubernetes log shipping and the in-cluster Loki workload live in `infrastructure/kubernetes/observability/logging/` (Promtail DaemonSet, Loki StatefulSet, `loki-rules` ConfigMap, Argo app `observability-logging`); the `cloudwatch-exporter` Deployment/ServiceMonitor lives in `infrastructure/kubernetes/observability/monitoring/cloudwatch-exporter.yaml`.

---

## Directory Overview

- **`alertmanager/alertmanager.yml`**: Routing, inhibition rules, and Slack (`${SLACK_WEBHOOK_URL}`) / PagerDuty (`${PAGERDUTY_INTEGRATION_KEY}`) notification receivers for cluster alerts.
- **`prometheus/prometheus.yml`**: Scrape targets and scrape intervals for all 28 backend microservices, `api-gateway`, backing datastores (PostgreSQL, MongoDB, Redis Cache + Redis State, Kafka via `kafka-exporter:9308`, OpenSearch, ClickHouse, MinIO, Debezium CDC `/q/metrics`), system exporters, cAdvisor (`:8087`/`/healthz`), Falco (`falco-exporter:9376`), Tempo, and OpenTelemetry Collector. The local Compose Prometheus runs in agent mode with rules evaluated downstream; `remote_write` is `[]` and only enabled when a real central write endpoint exists (never point it at a non-existent host).
- **`prometheus/rules/alerts.yml`**: Production alert definitions covering service downtime (`ServiceDown`), 5xx error spikes (`HighErrorRate`), p99 latency (`HighLatencyP99`), per-minute payment webhook signature tampering (`PaymentWebhookSignatureFailureSpike`), pod crash loops, resource saturation, and Kafka lag.
- **`otel-collector/otel-collector-config.yml`**: OpenTelemetry Collector pipeline configuration with OTLP gRPC (`4317`) and HTTP (`4318`) receivers, memory limiter, batch processor, and Prometheus exporter.
- **`grafana/dashboards/`**: Pre-built Grafana JSON dashboards (`infrastructure.json`, `service-health.json`).
- **`grafana/provisioning/`**: Automated datasource and dashboard provider configurations.
- **`loki/loki.yml`**: Loki log storage and chunk engine configuration, including the `ruler` (rules loaded from `/etc/loki/rules`, alerting to Alertmanager) and `ruler_storage` (local) blocks.
- **`loki/rules/fake/security-correlation.yaml`**: Seven LogQL security correlation alert rules (credential stuffing, admin-route probing, authorization denials, Falco shell/IMDS/ransomware precursors, Kyverno admission denials), `tier: security`. Mirror parity with the `loki-rules` K8s ConfigMap is enforced by `scripts/verify-enterprise-security.mjs`.
- **`promtail/promtail.yml`**: Log scraper and Docker log pipeline configurations (Compose).
- **`cloudwatch-exporter/config.yml`**: prom/cloudwatch_exporter metric definitions for `AWS/WAFV2` `BlockedRequests`/`AllowedRequests` (`aws_wafv2_blocked_requests_sum`); scraped by Prometheus job `cloudwatch-exporter` and in-cluster via ServiceMonitor + IRSA role `larekmart-cloudwatch-exporter`.
- **`falco/`**: `falco-rules.yaml` (12 runtime detection rules), `falco-daemonset.yaml` (Falco + `falco-exporter` sidecar scraping the gRPC unix socket and exposing `falco_events` on `:9376`), `falco-rbac.yaml`, `falco-service.yaml`, and `kustomization.yaml` (generates the `falco-rules` ConfigMap). Prometheus Operator scrapes `falco-exporter` through `infrastructure/kubernetes/observability/monitoring/falco-servicemonitor.yaml`.

---

## How to Run

### 1. Docker Compose (Local Observability Stack)

Start the full observability ecosystem locally with a single command:

```bash
docker compose -f docker-compose.observability.yml up -d
```

Access services locally:

- **Grafana**: http://localhost:3001 (Credentials: `admin` / `admin`)
- **Prometheus**: http://localhost:9090
- **Alertmanager**: http://localhost:9093
- **Loki**: http://localhost:3100
- **cAdvisor**: http://localhost:8087 (`--port=8087`, healthcheck `/healthz`)
- **Kafka Exporter**: http://localhost:9308/metrics
- **CloudWatch Exporter**: http://localhost:9106/metrics
- **OTel Collector OTLP**: gRPC `localhost:4317` / HTTP `http://localhost:4318`

---

### 2. Kubernetes Deployment (Production & Staging)

Kubernetes uses Prometheus Operator-native configuration (`kube-prometheus-stack`, `release: kube-prometheus-stack`) instead of raw scrape ConfigMaps:

- **Argo CD Helm app**: `infrastructure/argocd/applications/observability.yaml` installs `kube-prometheus-stack` into the `observability` namespace with `grafana.sidecar.dashboards` enabled (label `grafana_dashboard: "1"`), Alertmanager routing/inhibition from Helm values (`alertmanager.tplConfig: false` so Go templates pass through), and `prometheus.remoteWrite: []` (disabled until a central write endpoint exists).
- **Alertmanager credentials**: `infrastructure/kubernetes/observability/monitoring/alertmanager-externalsecret.yaml` creates `alertmanager-webhook-credentials` (`slack_webhook_url`, `pagerduty_routing_key`) from Vault via External Secrets; the chart mounts it at `/etc/alertmanager/secrets/observability/alertmanager-webhook-credentials/` and the config references it with `slack_api_url_file` / `routing_key_file`.
- **Monitoring assets**: `infrastructure/kubernetes/observability/monitoring/` is synced by `infrastructure/argocd/applications/observability-monitoring.yaml` and contains:
  - `servicemonitors-platform.yaml` — one `ServiceMonitor` per backend service and `api-gateway` (`namespaceSelector.matchNames: [larekmart]`, `jobLabel` from `app.kubernetes.io/name` or `app.kubernetes.io/component` for the gateway).
  - `servicemonitors-data.yaml` — `redis` / `redis-state` / `redis-cluster`, `opensearch` (`/_prometheus/metrics`), `minio` (`/minio/v2/metrics/cluster`), `clickhouse` (`:9363`), `schema-registry` (`/_metrics`), plus the `postgres-exporter` (`:9187`), `pgbouncer-exporter` (`:9127`), `mongodb-exporter` (`:9216`) and `kafka-exporter` (`:9308`) Deployment/Service pairs in `infrastructure/kubernetes/base/data/metrics-exporters.yaml`, with `jobLabel` matching the alert expressions.
  - `podmonitors-cdc.yaml` — Debezium connectors scraped on `/q/metrics`.
  - `prometheusrule-platform.yaml` — `PrometheusRule` `observability/larekmart-platform-rules`, generated from `prometheus/rules/alerts.yml` (all 47 alerts). `node scripts/verify-slo-and-chaos.mjs` fails CI if it drifts from `alerts.yml`.
  - `dashboards.yaml` — one ConfigMap per dashboard JSON, labeled `grafana_dashboard: "1"`.

In production the Redis Service is an `ExternalName` to ElastiCache, so
`overlays/production/redis-metrics-exporter.yaml` deploys a TLS `redis-exporter`
Service labeled `app.kubernetes.io/name: redis` that the existing `redis-master`
ServiceMonitor scrapes as `job="redis"`.

```bash
# Render the monitoring bundle locally
kubectl kustomize infrastructure/kubernetes/observability/monitoring > /dev/null
```

Larekmart's Kubernetes `NetworkPolicy` allows Prometheus scraping from both the `monitoring` and `observability` namespaces (`allow-prometheus-scrape`) on every service metrics port and data-plane exporter port (`8000-8026`, `8030`, `8080`, `8081`, `9000`, `9090`, `9121`, `9122`, `9127`, `9187`, `9200`, `9216`, `9308`, `9363`). `allow-data-plane-ingress` lets same-namespace workloads reach the in-cluster data-plane pods, and cell namespaces use `cell-allow-observability-scrape`. Production also adds `allow-egress-to-managed-data-plane` for the VPC CIDR.
