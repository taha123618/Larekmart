# Observability & Error Tracking Guide

Operational reference for metrics, logs, traces, health checks, uptime/blackbox monitoring, and first-party client error tracking in Larekmart.

## Stack overview

| Pillar             | Tooling                                                                     | Local endpoint (Compose)                   |
| ------------------ | --------------------------------------------------------------------------- | ------------------------------------------ |
| Metrics            | Prometheus + service `/metrics` (via `@repo/monitoring`), exporters         | `http://localhost:9090`                    |
| Dashboards         | Grafana (auto-provisioned dashboards under `infrastructure/observability/`) | `http://localhost:3000`                    |
| Alerting           | Alertmanager + Prometheus rules (`infrastructure/observability/prometheus`) | `http://localhost:9093`                    |
| Logging            | Loki + Promtail (structured JSON logs with `x-request-id` correlation)      | `http://localhost:3100`                    |
| Tracing            | OpenTelemetry Collector + Grafana Tempo (W3C `traceparent`)                 | `:4317` gRPC / `:4318` HTTP, Tempo `:3200` |
| Uptime / synthetic | Blackbox Exporter (`prom/blackbox-exporter`) + gateway canary prober        | `http://127.0.0.1:9115`                    |
| Error tracking     | First-party browser telemetry → API Gateway ingest → Loki + Prometheus      | via `/api/v1/telemetry/client-errors`      |

Start the local observability stack:

```bash
pnpm monitoring:up          # docker compose -f docker-compose.observability.yml up -d
pnpm monitoring:logs
pnpm monitoring:down
```

## Health checks

Every backend service exposes:

- `GET /health` — liveness (process is running)
- `GET /health/live` — liveness alias on gateway
- `GET /health/ready` — readiness (dependencies reachable; Redis outage reports `degraded`, not `unhealthy`)
- `GET /metrics` — Prometheus exposition format

Kubernetes deployments add `startupProbe`, `readinessProbe`, and `livenessProbe` (see `infrastructure/kubernetes/base/`).

## Metrics

- Gateway request metrics: `gateway_requests_total{method,route}`, `gateway_request_duration_seconds`, `gateway_inflight_requests`, 4xx/5xx counters, rate-limit/bulkhead shed counters. Route labels are normalized (`normalizeGatewayRoute`) to avoid unbounded cardinality.
- Client error telemetry: `gateway_client_errors_total{app,kind}` — `app` is `client|admin|seller`, `kind` is the sanitized error name (max 64 chars).
- Uptime probes: `probe_success`, `probe_duration_seconds`, `probe_http_status_code`, `probe_ssl_earliest_cert_expiry`.
- Platform/ML/Kafka/DB metrics are defined across services and scraped via `infrastructure/observability/prometheus/prometheus.yml`.

## Uptime and synthetic monitoring

Two complementary layers:

1. **Blackbox Exporter probes** (HTTP + TCP, external DNS/TLS and in-cluster Services):
   - Local Compose: `blackbox-http` and `blackbox-tcp` jobs in `infrastructure/observability/prometheus/prometheus.yml`, backed by `infrastructure/observability/blackbox/blackbox.yml`.
   - Kubernetes: `infrastructure/kubernetes/observability/monitoring/blackbox-exporter.yaml` and `probes-uptime.yaml` (Prometheus Operator `Probe` CRDs for `larekmart.com`, `admin.larekmart.com`, `api.larekmart.com/health`, plus in-cluster gateway/client/admin Services).
   - Runbook: `docs/runbooks/uptime-blackbox.md`.
2. **Application canary prober** in `api-gateway` (`/api/v1/admin/canary/*`): read and checkout journeys with neutralized side effects. Runbook: `docs/runbooks/synthetic-probes.md`.

## First-party client error tracking

There is no external error-tracking SaaS dependency; errors are captured in-house end to end.

### Capture (browser)

- Customer Storefront: `apps/client/src/app/error.tsx`, `global-error.tsx` (plus `not-found.tsx`, `loading.tsx`).
- Admin Dashboard: `apps/admin/src/app/error.tsx`, `global-error.tsx`, and `(dashboard)/error.tsx`.
- Reporters (`apps/client/src/lib/report-client-error.ts`, `apps/admin/src/lib/report-client-error.ts`):
  - Deduplicate identical `name:message` pairs per session.
  - Cap at 20 reports per session and disable after a failed send.
  - Truncate long fields and attach `path`, `release` (`NEXT_PUBLIC_APP_VERSION` when set), and `occurredAt`.
  - Send `POST /api/v1/telemetry/client-errors` with `keepalive: true` and `credentials: "omit"`.

### Ingest (API Gateway)

- Route: `apps/api-gateway/src/routing/client-errors.routes.ts` — public, `TELEMETRY` rate-limit policy (30 requests/min per client IP), 32 KB body limit.
- Validation: strict Zod schema — `app` enum, `message` 1–1000 chars, optional `name`, `stack`, `componentStack`, `digest`, `path`, `release`, `occurredAt` (ISO datetime). Unknown properties return `400`.
- Redaction: `Bearer …` tokens and JWT-shaped strings are replaced with placeholders in `message`, `stack`, and `componentStack` before logging.
- Observability outputs:
  - Structured error log `Client runtime error reported` (requestId, app, kind, digest, path, release, occurredAt, truncated message/stack/componentStack, userAgent).
  - Counter `gateway_client_errors_total{app,kind}`.
  - Response: `202 Accepted` with `{ success: true, requestId }`.
- Alert: `ClientErrorRateHigh` (`sum by (app) (rate(gateway_client_errors_total[5m])) > 5` for 10m, warning).
- Runbook: `docs/runbooks/client-error-telemetry.md`.

Example request:

```bash
curl -X POST http://localhost:8090/api/v1/telemetry/client-errors \
  -H 'Content-Type: application/json' \
  -d '{
    "app": "client",
    "name": "TypeError",
    "message": "Cannot read properties of undefined",
    "stack": "TypeError: ...",
    "path": "/products/123",
    "occurredAt": "2026-12-26T10:00:00.000Z"
  }'
```

## Alerting and runbooks

- Rule source of truth: `infrastructure/observability/prometheus/rules/alerts.yml`.
- Kubernetes mirror: `infrastructure/kubernetes/observability/monitoring/prometheusrule-platform.yaml` (must stay in parity).
- Every alert is mapped to a runbook in `docs/runbooks/INDEX.md`.
- Verify parity and runbook coverage:

```bash
node scripts/verify-slo-and-chaos.mjs
```

## Validation checklist

```bash
docker compose -f docker-compose.observability.yml config --quiet
kubectl kustomize infrastructure/kubernetes/observability/monitoring
node scripts/verify-slo-and-chaos.mjs
pnpm --filter api-gateway test
```

## Related documents

- `docs/ARCHITECTURE.md` — cross-cutting architecture
- `docs/runbooks/INDEX.md` — incident runbooks
- `docs/SLO.md` — service level objectives
- `docs/DEVSECOPS-RUNBOOKS.md` — security incident procedures
- `docs/DEVOPS-SQA-STANDARDS.md` — DevOps and SQA standards
- `docs/AI-ENGINEERING-STANDARDS.md` — AI engineering standards
