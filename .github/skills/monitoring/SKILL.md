---
name: monitoring
description: Global guide for telemetry, structured logging, health checks, and metrics across Larekmart services using @repo/monitoring.
---

# Global Monitoring & Observability Skill

Use this skill when implementing, debugging, or reviewing monitoring, health checks, structured logging, error tracking, or performance metrics in any Larekmart service or frontend.

## 1. Centralized Observability Policy

Larekmart standardizes all observability across its microservices, frontends, and shared packages through `@repo/monitoring`.

- **Structured Logging**: Always use `createLogger(serviceName)` instead of bare `console.log` for service backends. Calling `createLogger` automatically initializes the OpenTelemetry `Tracer` with the service identity.
- **Distributed Tracing (OpenTelemetry)**: Traces are automatically streamed to Tempo (`http://localhost:4318/v1/traces`). W3C `traceparent` headers are propagated across HTTP and Kafka boundaries.
- **Adaptive Sampling**: Captures 100% of traces encountering HTTP 5xx errors, saga compensations, exceptions, or Kafka DLQ poison pills; applies 5% probabilistic sampling to high-frequency read traffic in production.
- **Transactional Outbox Continuity**: In transactional outbox services (`order-service`), persist transport headers (`headers: { traceparent, x-correlation-id }`) in MongoDB `OutboxEvent` documents so asynchronous sweepers preserve root trace lineage into Kafka.
- **Health Checks**: Every backend service must expose `GET /health` powered by `createHealthRegistry(serviceName)`.
- **Metrics**: Track request throughput, database latency, and Kafka event delivery using `MetricsRegistry`.
- **Error Normalization**: Use `AppError` for operational/business validation errors and `captureError` to record unexpected failures.

## 2. SLOs, error budgets & hyperscale telemetry

- **SLO catalog**: `docs/SLO.md` defines customer-journey SLOs (browsing 99.9%, search 99.5%, inventory 99.9%, checkout 99.95%) with availability/latency SLIs and 28-day windows.
- **Recording & alert rules**: `infrastructure/observability/prometheus/rules/slo-recording.yml` and `slo-alerts.yml` drive multi-window burn-rate alerts (`<Slo>ErrorBudgetBurnCritical/Warning`, `<Slo>LatencySloBreach`, `SloErrorBudgetExhausted`). Every alert carries a `runbook_url` into `docs/runbooks/error-budget-burn.md` or `docs/runbooks/high-latency-p99.md`; the runbook index is `docs/runbooks/INDEX.md`.
- **Error-budget policy**: ≥25% normal cadence; 5–25% reliability review and extended 10% canary hold; <5% or fast burn critical triggers feature freeze and rollback if correlated.
- **Routing metrics**: gateway emits `gateway_cell_routed_requests_total{cell,service}` and `gateway_region_routed_requests_total{region,service,role,failover}`. Keep label values bounded (declared cell/region ids only, never arbitrary client headers).
- **Chaos validation**: scheduled Chaos Mesh experiments live in `infrastructure/chaos/schedules/`; findings are recorded per drill under `infrastructure/chaos/findings/`. `node scripts/verify-slo-and-chaos.mjs` checks alert/runbook coverage and rule parity — keep `PrometheusRule`, rule YAML, runbooks, and `docs/SLO.md` synchronized.
- **MLOps metrics**: `ml_feature_drift_psi`, training duration, quality gate pass/fail, inference latency histogram, and model version gauge are documented in `mlops-standards` and must have matching alerts/panels.

## 3. Best Practices

1. **Child Logger Scoping**: When handling incoming HTTP requests or Kafka events, create a child logger with `requestId`, `userId`, or `correlationId`.
2. **Non-blocking Health Checks**: Health checks must never cause service hangs; configure appropriate timeouts (e.g. 3000ms–5000ms).
3. **Labels Discipline**: Do not use high-cardinality values (e.g. raw UUIDs, email addresses) as metric label keys; use route patterns (`/products/:id`) and status classes (`2xx`, `4xx`, `5xx`).
   - **Automatic Normalization**: `MetricsRegistry.recordHttpRequest()` in `@repo/monitoring` automatically normalizes dynamic path segments (UUIDs, 24-hex ObjectIds, integers, prefixed entity IDs, query strings) via `normalizeMetricRoute()` (tested by `packages/monitoring/tests/metrics-cardinality.test.ts`).
   - **PromQL & Alertmanager Contract**: `@repo/monitoring` exposes `http_request_duration_ms` (milliseconds) and `{ method, route, status, status_class }` labels (never `url`). Keep `infrastructure/observability/prometheus/rules/alerts.yml`, Grafana dashboards, and Alertmanager secret expansion synchronized (see tracked Wave-2 hotspot `W2-02` in `docs/CODEBASE-CONTEXT-INDEX.md`).
   - **API Gateway Readiness & Partial Degradation**: `/api/v1/home` uses `circuitBreaker` fast-fail (<1ms when OPEN) and emits `X-Degraded-Services`; `/health/ready` reports `openCircuitBreakers` and returns `503` when `REQUIRE_REDIS_READY=true` and Redis is unreachable.
