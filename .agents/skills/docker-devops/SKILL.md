---
name: docker-devops
description: >
  Comprehensive Docker, Docker Compose, Kubernetes, CI/CD, observability,
  and production-operations guide for the Larekmart microservices platform.
  Use when working with containers, deployments, monitoring, or infrastructure.
---

# Docker DevOps & Cloud-Native Operations — Larekmart

Full DevOps, Kubernetes, and observability standards: `docs/DEVOPS-SQA-STANDARDS.md` (Part A).

## Purpose

This skill provides the authoritative reference for containerisation, orchestration,
observability, CI/CD, secrets management, and disaster recovery in the Larekmart
monorepo. Use it whenever you are:

- Adding any new feature, service, workflow, or infrastructure change (this skill is mandatory for all such work)
- Writing or modifying Dockerfiles
- Working with Docker Compose (development or observability stacks)
- Creating or updating Kubernetes manifests or Kustomize overlays
- Adding Prometheus metrics or Grafana dashboards
- Designing or changing CI/CD workflows
- Managing environment variables or secrets
- Performing database migrations in any environment
- Troubleshooting infrastructure issues

### When NOT to Use This Skill

- Pure frontend UI styling or non-infrastructure business logic (use `coding-standards` / `feature-lifecycle` instead).
- Do not introduce new DevOps tooling (e.g. GitOps controllers, heavy log stacks) solely for popularity; justify every addition against actual bottlenecks and operational value.

---

## 0. Mandatory Pre-Change Analysis & Prioritized Assessment Plan

Every new feature, service, workflow, or infrastructure change **MUST** execute this workflow in order
(full standards: `docs/DEVOPS-SQA-STANDARDS.md` Part A, steps 1–23). No step may be skipped.

1. **Analyze the Entire Project First**: Inspect overall project architecture, frontend/backend applications, services/modules, DB schemas/migrations, APIs/third-party integrations, auth/RBAC, queues/background jobs, WebSockets/real-time, file storage/external services, env/config, Docker/Compose, CI/CD, build/deployment, logging/monitoring, error handling/tests, security, dependency management, docs, `.agents/skills/*`, and existing manifests. Do not change infrastructure before understanding how the app works, communicates, stores data, and is deployed.
2. **Code and Infrastructure Evaluation**: Review codebase structure, build config, dependency management, env/config consistency, resource usage, DB access patterns, API performance, queue/job architecture, caching, storage handling, error handling, logging strategy, security practices, container/Kubernetes/deployment readiness, scalability, reliability, and operational complexity. Identify technical debt, infrastructure risks, deployment blockers, production failure scenarios, resource bottlenecks, security concerns, and configuration drift.
3. **Create a Prioritized Assessment Plan**: Separate **Current State** (architecture, infrastructure, deployment, containerization, CI/CD, monitoring, logging, security, scaling), **Problems & Gaps** (SPOFs, missing probes/observability, scaling limits, manual steps, missing rollbacks), **Recommended Architecture** (users -> CDN/DNS -> ingress/load balancer -> frontend/API/WebSocket services -> DB/Redis/queue/workers/object storage + observability stack — adapt to the real project, never force unnecessary services), and **Implementation Priorities** (`Critical`, `High`, `Medium`, `Low`, `Future`).
4. **Evaluate Services & Features Operationally**: For each service, determine required infrastructure, internal/external dependencies, DB/cache/queue/storage needs, scaling and CPU/memory expectations, failure scenarios, health-check/monitoring/logging/alerting needs, security considerations, deployment/rollback/recovery strategy — identifying traffic bottlenecks first.
5. **Execute the Mandatory Implementation Workflow**: Apply changes in order using the sections below — Docker & Compose (§2–§3), Kubernetes manifests/workloads/networking (§4, §11), autoscaling & HA (§5), Prometheus (§6), Grafana (§7), Alertmanager alerting (§18), centralized logging (§19), OpenTelemetry tracing (§20), CI/CD (§8), GitOps evaluation (§21), env & secrets (§9), DevSecOps review (§9, §11, `devsecops-standards` skill), backup/DR (§12, §17), performance & scalability (§15, §16), skills & documentation (§0.8, §24).
6. **Final Validation**: Validate Dockerfiles, build required images, validate Compose, run the stack locally where practical, verify service-to-service communication, env config, tests/quality checks, DB migrations, queues/workers, WebSockets, K8s manifests, liveness/readiness/startup probes, autoscaling config, Prometheus scraping, Grafana dashboards, Alertmanager alerts (safely), centralized logging, CI/CD workflows, security/image scans, backup/restore where practical, rollback procedures, and production build behavior. Fix discovered issues and re-run all affected validations. Mark unexecuted runtime checks `runtime-validation-required` — never report them as passed.
7. **Final Deliverables — DevOps, Kubernetes & Observability Assessment Report**: End every task with a concise report covering: overall project health; current architecture assessment; codebase evaluation; feature and service evaluation; infrastructure evaluation; Docker evaluation; Kubernetes readiness and implementation; CI/CD evaluation; Prometheus implementation; Grafana dashboards implemented; alerting strategy; logging and tracing implementation; security and DevSecOps findings; performance and scalability findings; reliability findings; backup and disaster-recovery assessment; technical debt; critical/high/medium/low priority issues; changes implemented; files modified; `.agents/skills/*` files created or updated; validation performed; remaining risks; recommended next steps.
8. **Skill & Documentation Sync**: Ensure every DevOps skill includes Purpose, When to use/not use, Project-specific conventions, Commands, Required validation, Common pitfalls, and Troubleshooting steps, then sync with `pnpm skills:sync` and run `pnpm verify:agent-standards` (also part of CI `validate-infra`), and update `README.md`, `docs/ARCHITECTURE.md`, deployment/CI/CD/monitoring/runbook docs so a new developer or DevOps engineer can run, deploy, observe, scale, roll back, restore, and troubleshoot the platform.

---

## 1. Directory Map

```text
infrastructure/
├── argocd/
│   ├── applications/           # App-of-apps: cells-root, observability, observability-secrets, prod/dev/staging
│   └── cells/apps/             # Per-cell Applications (cell-a, cell-b) + kafka-mirror-maker
├── kubernetes/
│   ├── base/                   # Namespace, ConfigMaps, Secrets, all Deployments/Services
│   │   ├── configmaps/         # common-config.yaml
│   │   ├── secrets/            # secret-templates.yaml, secret-store.yaml, external-secrets.yaml (ESO)
│   │   ├── frontends/          # client.yaml, admin.yaml, seller.yaml
│   │   ├── services/           # 28 backend service Deployments + ClusterIP Services (including promotion-service, tax-service, return-service, pricing-service, vendor-service, seller-service, commission-service, payout-service, fraud-service, support-service, and chat-service)
│   │   ├── workers/            # email-service.yaml (headless Kafka consumer)
│   │   ├── autoscaling/        # hpa.yaml (resource HPA) + keda-scaledobjects.yaml (Kafka lag autoscaling)
│   │   ├── pdb/                # pod-disruption-budgets.yaml
│   │   ├── network-policies/   # Zero-trust isolation rules
│   │   ├── ingress.yaml        # NGINX Ingress with TLS, CORS, WebSocket (routes all backend services + 3 frontends)
│   │   └── kustomization.yaml
│   ├── cells/                  # Isolated cell base + cell-a/cell-b overlays (build with LoadRestrictionsNone)
│   ├── multi-region/           # Active-passive overlays, failover tables, mirror/ (KafkaMirrorMaker2), examples/
│   ├── delivery/               # Argo Rollouts canary + AnalysisTemplates
│   ├── observability/secrets/  # ExternalSecret for Grafana admin credentials
│   ├── ingress-controller/     # ingress-nginx-values.yaml (Tuned Helm values for staging & prod)
│   └── overlays/
│       ├── development/        # 1 replica, local hostnames, :dev tags
│       ├── staging/            # staging hostnames, :staging tags
│       └── production/         # 2+ replicas, immutable SHA tags, full HA
├── terraform/                  # VPC, EKS, DB, Argo CD, security, karpenter, cdn, dns, s3 modules
├── chaos/                      # Chaos Mesh schedules and drill findings
└── observability/
    ├── prometheus/             # prometheus.yml + rules/alerts.yml
    ├── alertmanager/           # alertmanager.yml (Slack + PagerDuty)
    ├── grafana/                # provisioning/ + dashboards/*.json
    ├── loki/                   # loki.yml (31-day retention)
    └── promtail/               # promtail.yml (Docker log collection)

docker-compose.yml              # Full dev stack (all services + infra)
docker-compose.observability.yml # Prometheus, Grafana, Alertmanager, Loki, Promtail, exporters
.github/workflows/
├── ci.yml                      # Full CI/CD pipeline
├── migrate.yml                 # Manual-trigger DB migrations
├── security.yml                # Weekly Trivy/Snyk/pnpm audit
├── performance-gate.yml        # Nightly/manual staged benchmark regression gate (PERF_* secrets)
└── terraform.yml               # Terraform fmt/validate + Trivy IaC scan
```

---

## 2. Docker Conventions

### Multi-Stage Builds

All service Dockerfiles use Turbo Prune multi-stage builds:

1. `base` — Node.js LTS alpine with `pnpm` and `turbo` installed
2. `pruner` — runs `turbo prune --scope=<service> --docker` to isolate workspace
3. `deps` — installs production-only workspace dependencies
4. `runner` — minimal production image with `tsx` + `src/` source (ESM monorepo)

### ⚠️ Non-Root Security & Port Isolation (SEC-04)

All containers use UID 1000 (nodejs / appuser). Never run as root.
In `docker-compose.yml`, infrastructure ports exposed to the host system bind strictly to the loopback interface (`127.0.0.1:5432:5432`, `127.0.0.1:6379:6379`, `127.0.0.1:27017:27017`) rather than `0.0.0.0` to eliminate unauthorized local network access to development databases.

### Container-Internal Service Discovery

Services always use Docker/K8s service names, NEVER `localhost`:

| Infrastructure | Internal Host                               |
| -------------- | ------------------------------------------- |
| PostgreSQL     | `postgres:5432`                             |
| MongoDB        | `mongo:27017` (aliases: `mongo`, `mongodb`) |
| Mongo Express  | `mongo-express:8081`                        |
| Redis          | `redis:6379`                                |
| Kafka          | `kafka:9092`                                |
| OpenSearch     | `opensearch:9200`                           |

### Environment Configuration via `env_file`

In `docker-compose.yml`, all microservices and frontends load their environment configuration directly from their workspace directory via `env_file:`:

```yaml
env_file:
  - ./apps/<service>/.env
```

### KAFKA_BROKERS Override

```ts
// packages/kafka/src/client.ts already reads process.env.KAFKA_BROKERS
// Set this env var to "kafka:9092" inside any Docker service/container
```

### Dynamic Runtime Configuration for Next.js Frontends

Next.js frontends (`client` and `admin`) eliminate compile-time baking of gateway URLs:

- `client`: `CLIENT_API_GATEWAY_URL` and `CLIENT_WS_URL`
- `admin`: `ADMIN_API_GATEWAY_URL` and `ADMIN_WS_URL`
  These environment variables are read at runtime by the `/api/config` route handler and hydrated into client state via `<RuntimeConfigProvider>`, enabling the same built container images to run across development, staging, and production environments.

### Docker Hardened Images (DHI) & Docker Scout Workflow

All production container images must adhere to the zero-known-remediable-vulnerability gate before release:

1. **Docker Hardened Images (DHI) Standard**:
   - Use `ARG BASE_IMAGE` parameterization in all Dockerfiles.
   - Default base is pinned Alpine (`node:22-alpine`, `alpine:3.25`, `redis:7.4-alpine`).
   - For enterprise builds, provide DHI drop-in: `docker build --build-arg BASE_IMAGE=dhi.io/node:22 .`

2. **Docker Scout Quickview Audits**:
   - Run audit command across all project images:
     ```bash
     pnpm docker:scout                     # Full catalog audit
     pnpm docker:scout <image>:<tag>       # Single image quickview
     pnpm docker:scout --cves <image>:<tag># Detailed CVE breakdown
     ```
   - Automatically supports `registry://` lookups when the local Docker daemon is offline.

3. **Production Gate SLA**:
   - **Critical Vulnerabilities**: 0 tolerated. Must be remediated immediately.
   - **High Vulnerabilities**: 0 remediable tolerated. Fix via base image upgrade or package update.
   - **Medium / Low**: Remediate when upstream fix is available; document non-remediable findings in `docs/DOCKER.md` VEX register.

---

## 3. Docker Compose Workflows

### Full Development Stack

```bash
# Start all backing infrastructure
docker compose up -d postgres mongo mongo-express redis kafka opensearch kafka-ui

# Start all services
docker compose up -d

# Tail logs for a specific service
docker compose logs -f product-service

# Rebuild a single service image
docker compose build --no-cache product-service

# Validate compose syntax
docker compose config --quiet
```

### Observability Stack

```bash
# Start observability (attaches to larekmart-network)
pnpm monitoring:up
# or: docker compose -f docker-compose.observability.yml up -d

# Access dashboards
open http://localhost:3001   # Grafana (admin / grafana_admin_secret)
open http://localhost:9090   # Prometheus
open http://localhost:9093   # Alertmanager
open http://localhost:3100   # Loki

# Validate config
docker compose -f docker-compose.observability.yml config --quiet
```

---

## 4. Kubernetes Operations

### Validate Before Applying

```bash
# Always validate first — never apply without checking
kubectl kustomize infrastructure/kubernetes/overlays/production

# Apply a specific overlay
kubectl apply -k infrastructure/kubernetes/overlays/development

# Check rollout status
kubectl rollout status deployment/product-service -n larekmart --timeout=3m

# Get all resources
kubectl get pods,svc,hpa,ingress -n larekmart
```

### Rolling Deployments

```bash
# Update an image tag (triggers zero-downtime rolling update)
kubectl set image deployment/product-service product-service=ghcr.io/org/larekmart/product-service:v1.2.3 -n larekmart

# Rollback if deployment fails
kubectl rollout undo deployment/product-service -n larekmart
kubectl rollout history deployment/product-service -n larekmart
```

### Scale Services

```bash
kubectl scale deployment/catalog-service --replicas=5 -n larekmart
```

### Watch Pod Events

```bash
kubectl describe pod <pod-name> -n larekmart
kubectl logs -f <pod-name> -n larekmart --previous  # previous container if crashed
```

---

## 5. Autoscaling

Services with HPAs (`client`, `catalog-service`, `search-service`, `cart-service`, `order-service`):

- Scale up at **70% CPU or 80% Memory**
- Min replicas: 2, Max replicas: 6–10
- Scale-down stabilisation window: **5 minutes** (prevents flapping)
- Never modify the HPA `maxReplicas` above 10 without first checking DB connection limits

### Hyperscale capacity & Karpenter (M1–M2)

- Node capacity is provisioned by Karpenter (`infrastructure/kubernetes/karpenter`); verify with `bash scripts/verify-karpenter.sh`.
- Capacity budgets and connection ceilings are verified by `node scripts/verify-capacity-budgets.mjs`, and HPA/KEDA policy alignment (including the KEDA `maxReplicaCount <= partition count` invariant) by `node scripts/verify-scaling-policies.mjs`.
- KEDA `ScaledObject` consumer autoscaling scales on Kafka consumer-group lag; keep HPA and KEDA targets mutually exclusive on the same metric to avoid fighting.

---

## 6. Prometheus Metrics

Services expose `GET /metrics` via `@repo/monitoring`. The Prometheus config in
`infrastructure/observability/prometheus/prometheus.yml` scrapes all services.

**Key Metrics to Watch:**

- `http_requests_total{status=~"5.."}` — error rate
- `http_request_duration_seconds` — latency histograms
- `up` — service availability
- `kafka_consumergroup_lag_sum` — consumer lag
- `redis_memory_used_bytes / redis_memory_max_bytes` — Redis pressure
- `pg_stat_activity_count` — PostgreSQL connections

**Alert Rules:** see `infrastructure/observability/prometheus/rules/alerts.yml`

---

## 7. Grafana Dashboards

| Dashboard      | UID                        | Purpose                                          |
| -------------- | -------------------------- | ------------------------------------------------ |
| Service Health | `larekmart-service-health` | Error rate, latency, request rate per service    |
| Infrastructure | `larekmart-infra`          | CPU, memory, Redis, Postgres, Kafka consumer lag |

Add new dashboards as JSON files in `infrastructure/observability/grafana/dashboards/`.
They are auto-provisioned on Grafana startup.

---

## 8. CI/CD Pipeline

```text
push to main/develop
    │
    ├── code-quality      (lint, format check, tsc check-types)
    ├── build             (turbo build + Prisma generate)
    ├── go-tests          (notification-service: go test -race)
    ├── python-tests      (recommendation-service: ruff + mypy)
    │
    ├── docker-build      (15 services in parallel — matrix strategy)
    │   ├── Buildx multi-arch (amd64 + arm64)
    │   ├── Push to ghcr.io with SHA tag
    │   └── Trivy vulnerability scan per image
    │
    ├── validate-k8s      (kustomize build all overlays, compose config check)
    │
    ├── deploy-staging    (on push to develop — kubectl apply staging overlay)
    └── deploy-production (on push to main — requires GitHub environment approval)
```

**Manual workflows:**

- `migrate.yml` — manually trigger Prisma DB migrations per environment
- `security.yml` — weekly Trivy/Snyk scan (runs automatically Mon 03:00 UTC)
- `performance-gate.yml` — nightly/manual staged k6 benchmark gate; requires `PERF_*` secrets and fails closed when missing or when evidence is not `live`

**Supply-chain hardening rules:**

- Pin every GitHub Action to a full 40-character commit SHA with a trailing `# version` comment — never floating tags.
- Security gates must block the merge: Semgrep runs a tag+digest-pinned image, Trivy filesystem scan uses `severity: CRITICAL,HIGH`, `exit-code: "1"`, `ignore-unfixed: true`; Snyk, `license-checker`, and SBOM steps must not use `continue-on-error` or `|| true`.
- Rollback steps must not swallow `kubectl rollout undo` failures: track a `FAILED` flag, emit `::error::` annotations, and exit non-zero after attempting all deployments.
- Kernel/release secrets used in step `if:` conditions belong in job-level `env:`, never in step-level `env:` (step `if:` cannot see its own `env`).

---

## 9. Secrets Management

### Development

Secrets live in `.env` (gitignored). Reference `.env.example` for all required vars.
Never commit real secrets.

### Kubernetes Production

The `infrastructure/kubernetes/base/secrets/secret-templates.yaml` is a **template only**.
In production, use one of:

- **External Secrets Operator** (ESO) — sync from AWS Secrets Manager / GCP Secret Manager / HashiCorp Vault
- **Sealed Secrets** — encrypt Kubernetes Secrets and commit the sealed form
- **Helm Secrets** / SOPS — for Helm-based deployments

**Required Kubernetes Secrets** (`larekmart-secrets`):

```yaml
POSTGRES_PASSWORD, MONGODB_URI, MONGODB_CART_URI,
CLERK_SECRET_KEY, CLERK_PUBLISHABLE_KEY,
STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
```

Dedicated ExternalSecrets use the cluster-scoped `larekmart-cluster-secret-store`:
`grafana-admin-credentials` (`infrastructure/kubernetes/observability/secrets/`,
key `production/larekmart/observability`) and `mm2-replication-credentials`
(`infrastructure/kubernetes/multi-region/mirror/`, key
`production/larekmart/messaging`). Never commit default passwords or provider
credentials; observability charts read the Grafana admin secret via
`grafana.admin.existingSecret`.

---

## 10. Database Migrations

### Development

```bash
pnpm --filter @repo/product-db db:migrate     # development migration
pnpm --filter @repo/inventory-db db:migrate
pnpm --filter @repo/catalog-db db:migrate
pnpm --filter @repo/shipping-db db:migrate
pnpm --filter media-service db:migrate        # Drizzle migrations (media_db)
pnpm --filter review-service db:migrate       # Drizzle migrations (review_db)
pnpm --filter wishlist-service db:migrate     # Drizzle migrations (larekmart_wishlist_db)
pnpm --filter promotion-service db:migrate    # Drizzle migrations (larekmart_promotion_db)
pnpm --filter tax-service db:migrate          # Drizzle migrations (tax_db, MySQL)
pnpm --filter return-service db:migrate       # Drizzle migrations (return_db, MySQL)
```

### Production

Use the manual `migrate.yml` GitHub Actions workflow with environment protection.
Never run `db:migrate` directly in production — always use `db:deploy` (deterministic).

**Rule:** Generate the Prisma client after every schema change:

```bash
pnpm --filter @repo/product-db db:generate
```

---

## 11. Network Policies (Zero-Trust)

In Kubernetes:

- **Default deny all** is applied globally
- Only Ingress NGINX can reach frontend/backend pods
- Only the `monitoring` namespace (Prometheus) can scrape `/metrics`
- No direct pod-to-pod HTTP — **services communicate exclusively via Kafka**

---

## 12. Backup & Disaster Recovery

### PostgreSQL

```bash
# Dump all DBs
docker exec larekmart-postgres pg_dumpall -U postgres > backup_$(date +%Y%m%d).sql
# Restore
docker exec -i larekmart-postgres psql -U postgres < backup_20240101.sql
```

### MongoDB

```bash
# Dump (requires admin authentication)
docker exec larekmart-mongo mongodump --uri="mongodb://root:example@localhost:27017/?authSource=admin" --out=/data/backup
# Restore
docker exec larekmart-mongo mongorestore --uri="mongodb://root:example@localhost:27017/?authSource=admin" /data/backup
```

### Redis

- Redis is configured with AOF persistence (every second) in `docker/redis/redis.conf`
- RDB snapshots also enabled

**RPO target:** < 1 hour | **RTO target:** < 30 minutes

---

## 13. Chaos Engineering & Mixed-Traffic Drills

Chaos assets live in `infrastructure/chaos/` and are rendered with Kustomize:

```bash
kubectl kustomize infrastructure/chaos/            # render/validate only
kubectl apply -k infrastructure/chaos/             # apply to a non-prod cluster
kubectl get workflows.chaos-mesh.org -n larekmart  # watch a drill
```

Key scenarios:

| Manifest                               | What it injects                                                                    |
| -------------------------------------- | ---------------------------------------------------------------------------------- |
| `flash-sale-mixed-traffic.yaml`        | **Parallel** order-plane latency + catalog replica replication lag during checkout |
| `catalog-replica-replication-lag.yaml` | Read-plane lag only, to exercise LSN-aware primary fallback                        |
| `checkout-saga-failure.yaml`           | Checkout Saga rollback across order/payment/inventory                              |

`flash-sale-mixed-traffic.yaml` is a serial `Workflow`: a `Parallel` branch degrades
`order-service ↔ mongo` and `catalog-service → postgres-replica` at the same time, then a
60s `Suspend` observes recovery. Expected invariants:

- Checkout fast-sheds with HTTP `503` + `Retry-After: 15` once the bulkhead/adaptive limit
  clamps — it must not create duplicate or partially-paid orders.
- Storefront reads fail over to the primary through the `x-db-lsn` guard; no stale-product
  regressions after the lease expires.
- Kafka consumers recover without DLQ spikes once latency clears.

Always validate with `kubectl kustomize` before applying, and never run destructive chaos
against production without an explicit window and rollback plan.

## 14. Troubleshooting

### Container not starting

```bash
docker compose logs <service>                        # Check logs
docker inspect larekmart-<service>                   # Check config
docker compose ps                                    # Check status
```

### Service can't reach Kafka

- Verify `KAFKA_BROKERS=kafka:9092` is set in the service's environment
- Confirm Kafka container is healthy: `docker compose ps kafka`

### MongoDB Authentication / Initialization

- Container builds from `docker/mongodb/Dockerfile` with `docker/mongodb/init-db.js` running on first start
- Web Admin UI: Mongo Express is running on `http://localhost:8081` (`mongoexpressuser` / `mongoexpresspass`)
- Check ping: `docker exec larekmart-mongo mongosh -u root -p example --authenticationDatabase admin --eval "db.adminCommand('ping')"`

### Postgres connection refused

- Check `DATABASE_URL` uses `postgres` as host (not `localhost`)
- Verify pgvector extension: `docker exec larekmart-postgres psql -U postgres -c "\\dx"`

### OpenSearch not indexing

- Check memory lock: `vm.max_map_count=262144` required on Linux hosts
- Mac Docker Desktop: ulimits handled by VM, usually fine

### High Kafka consumer lag

- Increase replicas for affected consumer services (email, analytic, notification)
- Check for poison-pill messages: inspect DLQ or add error handling in consumer loop

---

## 15. Flash-Sale Load Testing & Benchmarking (k6)

The monorepo contains a dedicated high-throughput load test suite under `infrastructure/load-tests/` simulating 50,000+ RPS flash sales.

```bash
# Seed Redis Stock Gatekeeper (100 units across 10 buckets)
./infrastructure/load-tests/seed-flash-sale.sh

# Run k6 checkout storm (uses local k6 or grafana/k6 Docker container)
./infrastructure/load-tests/run-flash-sale.sh
```

### Key Performance Targets (SLOs)

- **Stock Fast-Reject Latency**: `p(99) < 10ms` (Redis Lua precheck rejects in-memory without touching PostgreSQL).
- **Price Quote Latency**: `p(95) < 35ms` (Zero-DB HMAC-SHA256 signed quote token).
- **Order Commit Latency**: `p(95) < 150ms` (MongoDB atomic write + transactional outbox relay).
- **Zero Oversell Invariant**: Strictly `0` over-selling violations across high concurrency.
- **Idempotency**: Sub-5ms replay cache hit on duplicate `x-idempotency-key`.

---

## 16. Tier-1 Database Isolation & PgBouncer Routing

To sustain 50,000+ RPS without connection starvation, high-velocity transactional ledgers are physically isolated:

- `postgres-inventory` (port 5434) → `inventory_db`
- `postgres-pricing` (port 5435) → `pricing_db`
- `postgres-payout` (port 5436) → `payout_db`
- `mysql-returns` (port 3307) → `return_db`
- `pgbouncer` (port 6432) routes connections using `pool_mode = transaction`.

> [!IMPORTANT]
> When routing SQLAlchemy asyncpg connections through PgBouncer, prepared statement caching MUST be disabled (`statement_cache_size=0` and `prepared_statement_cache_size=0`) to prevent `InvalidSqlStatementNameError` collisions.

---

## 17. Disaster Recovery & Backup Runbook

### Service Level Objectives

- **RPO**: < 5 minutes for Tier-1 ledgers; < 1 hour for analytics.
- **RTO**: < 30 minutes for checkout plane; < 2 hours for full platform.

### Daily Backup Execution

```bash
# Backup Tier-1 PostgreSQL instances
for DB in inventory_db pricing_db payout_db; do
  pg_dump -h pgbouncer -p 6432 -U postgres -d "${DB}" -Fc -Z 6 -f "/var/backups/${DB}.dump"
done

# Backup MongoDB Orders
mongodump --uri="mongodb://root:example@mongo:27017/order_db?authSource=admin" --archive="/var/backups/order_db.archive" --gzip
```

### Schema & Data Restoration

```bash
pg_restore -h target-host -p 5432 -U postgres -d inventory_db --clean --if-exists -j 4 /var/backups/inventory_db.dump
pnpm db:status
```

---

## 18. Alertmanager & Operational Alerting Rules

Prometheus alert rules evaluate against scrape metrics and dispatch alerts to Alertmanager. In Docker Compose the config is `infrastructure/observability/alertmanager/alertmanager.yml`; on Kubernetes the same routing/inhibition runs from the Helm values in `infrastructure/argocd/applications/observability.yaml` with credentials injected from `alertmanager-webhook-credentials` (`alertmanager-externalsecret.yaml`). ServiceMonitors, PodMonitors, the platform `PrometheusRule` (mirroring `alerts.yml`), and Grafana dashboard ConfigMaps live in `infrastructure/kubernetes/observability/monitoring/` and sync via the `observability-monitoring` Argo CD app. When editing `alerts.yml`, update `prometheusrule-platform.yaml` too — `node scripts/verify-slo-and-chaos.mjs` fails on drift. Data-plane alerts resolve via the exporter Deployment/Service pairs in `infrastructure/kubernetes/base/data/metrics-exporters.yaml` (`postgres-exporter`, `pgbouncer-exporter`, `mongodb-exporter`, `kafka-exporter`) scraped by `servicemonitors-data.yaml`; the production overlay adds a TLS ElastiCache `redis-exporter` because the `redis-master` Service becomes an `ExternalName`. Keep exporter Deployments, ServiceMonitors, and `allow-prometheus-scrape` ports in sync — the same verify script enforces parity.

### Standard Alert Rules Hierarchy (`infrastructure/observability/prometheus/rules/alerts.yml`)

- **Critical (P0 - Immediate PagerDuty/Incident Dispatch)**:
  - `ServiceDown`: Any critical service endpoint unreachable for > 1m.
  - `HighHttpErrorRate`: 5xx error rate exceeds 5% of total requests over 5m window.
  - `PodCrashLooping`: Pod restarts > 5 times within 10 minutes.
  - `KafkaConsumerLagHigh`: Consumer group lag exceeds 10,000 unread messages for > 3m.
  - `DatabaseConnectionPoolExhaustion`: Database active connections > 85% of max pool size.
  - `DiskSpaceLow`: Available volume capacity < 15% on any stateful persistent volume.
- **Warning (P1 - Slack/Engineering Team Notification)**:
  - `HighHttpLatency`: p95 latency > 500ms on core API routes for > 5m.
  - `RedisMemoryHigh`: Redis memory usage exceeds 80% of `maxmemory`.
  - `CertificateExpiringSoon`: TLS certificate expires in < 14 days.

### Alert Grouping, Deduplication & Suppression

- Group alerts by `cluster`, `namespace`, and `alertname` with `group_wait: 30s` and `group_interval: 5m` to prevent alert fatigue.
- Inhibit warning alerts if a matching critical alert is already firing (e.g. inhibit `HighHttpLatency` when `ServiceDown` is active).
- Every critical alert must contain an annotation `runbook_url` linking to the operational runbook in `docs/operations/`.

---

## 19. Centralized Structured Logging (Loki & Promtail)

The platform implements unified structured logging across all 28 services and 3 frontends via Grafana Loki and Promtail.

### Structured JSON Log Standard

Every log line emitted to stdout/stderr must conform to structured JSON format:

```json
{
  "timestamp": "2026-11-24T21:30:00.000Z",
  "level": "info",
  "service": "order-service",
  "environment": "production",
  "requestId": "req_01jcbxyz",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "message": "Order confirmed and outbox event published",
  "durationMs": 42.5,
  "statusCode": 201
}
```

### Log Hygiene & Zero Credential Leakage Rule

- **Strictly Prohibited**: Never log passwords, Clerk bearer tokens, refresh tokens, credit card numbers, Stripe API keys, database credentials, or PII.
- Automatically redact sensitive headers (`Authorization`, `Cookie`, `x-internal-secret`) in HTTP log interceptors.
- Configure Loki retention policies (default: 31 days) with chunk compression to manage disk utilization efficiently.

---

## 20. OpenTelemetry & Distributed Tracing (W3C Trace Context)

When requests span multiple microservices, asynchronous Kafka queues, and background workers, end-to-end distributed tracing is mandatory:

```text
User Request
    │
    ▼
[API Gateway] ──(inject W3C traceparent)──▶ [Backend Microservice]
                                                   │
                                          (outbox event with traceId)
                                                   ▼
                                            [Kafka Cluster]
                                                   │
                                            (read message.headers)
                                                   ▼
                                           [Background Worker]
```

- **W3C Trace Context**: All services propagate `traceparent` and `tracestate` headers across HTTP and Kafka envelope headers.
- **Sampling Strategy**: Adaptive rate sampling (100% of errors, 1% of successful high-velocity read requests).
- **Correlation**: Correlate metrics, logs, and traces using the shared `traceId` and `x-request-id`.

---

## 21. GitOps & Declarative Continuous Delivery (ArgoCD / Flux)

For production Kubernetes deployments, use declarative GitOps to enforce environment consistency and prevent drift:

- **Source of Truth**: Git repository `infrastructure/kubernetes/overlays/<env>` holds the desired state.
- **Automated Drift Detection**: GitOps controller (ArgoCD/Flux) detects discrepancies between live cluster state and git manifests.
- **Immutability**: Manifests reference immutable container tags (`sha-<commit>`), never mutable `:latest`.
- **Fast Rollbacks**: Rolling back a deployment is achieved by reverting the git commit referencing the image tag; GitOps automatically reconciles the cluster to the prior state within seconds.
- **App-of-apps (M4/M5)**: Argo CD applications under `infrastructure/argocd/applications` manage cells, observability, and multi-region overlays; cell/region overlays compose shared base manifests outside their Kustomize root, so build with `--load-restrictor=LoadRestrictionsNone` (`node scripts/verify-cells.mjs`, `node scripts/verify-multi-region.mjs`). `infrastructure/argocd/cells/apps/kafka-mirror-maker.yaml` deploys the cross-region MirrorMaker 2 kustomization into `larekmart-cell-b`.
- **Progressive delivery (M3)**: `infrastructure/kubernetes/delivery` defines the opt-in Argo Rollouts canary for `api-gateway` (10% → 25% → 50% → 75% → 100%) with automated AnalysisRun abort. Use `scripts/rollback-deployment.sh <workload> [revision]` (supports `--dry-run`) for both Rollout and Deployment rollbacks; see `docs/PROGRESSIVE-DELIVERY.md` and `node scripts/verify-progressive-delivery.mjs`.

---

## 22. Senior DevOps Engineer & Cloud Infrastructure Architect Standards Checklist

Before advancing any feature or infrastructure change to staging or production, verify:

- [ ] Pre-change analysis, code/infrastructure evaluation, prioritized assessment plan (`Current State`, `Problems & Gaps`, `Recommended Architecture`, `Critical` -> `Future`), and per-service operational evaluation documented (§0.1–§0.4).
- [ ] Full DevOps workflow executed in order (§0.5); unexecuted runtime checks marked `runtime-validation-required`.
- [ ] Multi-stage Dockerfile uses `turbo prune` and runs as non-root user (UID 1000).
- [ ] Kubernetes manifests define explicit CPU/memory `requests` and `limits` based on profiling.
- [ ] `livenessProbe`, `readinessProbe`, and `startupProbe` (where needed) are configured with sensible timeouts.
- [ ] Pod Disruption Budget (`PDB`) is configured on all multi-replica workloads.
- [ ] HPA (CPU/memory) and KEDA `ScaledObject` (Kafka consumer lag) autoscaling policies are validated.
- [ ] Zero-trust `NetworkPolicy` isolates pod ingress and egress.
- [ ] Prometheus `/metrics` endpoint is exposed and scraped.
- [ ] Grafana operational dashboard and Alertmanager alert rules with runbooks are verified.
- [ ] Centralized structured JSON logging is enabled with zero credential leakage.
- [ ] OpenTelemetry W3C trace headers are propagated across HTTP and Kafka.
- [ ] CI/CD pipeline builds immutable container tags with Trivy vulnerability scanning.
- [ ] Database migrations are backward-compatible, tested, and automated.
- [ ] Backup and disaster recovery procedures (RPO/RTO) are documented and verified.
- [ ] Hyperscale gates pass: `verify-karpenter.sh`, `verify-capacity-budgets.mjs`, `verify-scaling-policies.mjs`, `verify-slo-and-chaos.mjs`, `verify-progressive-delivery.mjs`, `verify-benchmark-harness.mjs`, `verify-cells.mjs`, `verify-multi-region.mjs`, `verify-hyperscale-evidence.mjs`, `verify-ci-governance.mjs`.
- [ ] Evidence artifacts are honest: unexecuted runtime checks are marked `runtime-validation-required` rather than reported as measured (`docs/HYPERSCALE-VALIDATION-EVIDENCE.md`).
- [ ] Documentation, runbooks, and skills updated and synced (`pnpm skills:sync`); concise DevOps, Kubernetes & Observability Assessment Report delivered (§0.7).

---

## 23. Enterprise MLOps & Continuous Training (CT) Standards

When working with ML services (`fraud-service`, `recommendation-service`) or ML infrastructure:

- **Local MLOps Stack**: Start MLflow (`:5001`), MinIO S3 (`:9002/:9003`), and Postgres via `docker compose -f docker-compose.mlops.yml up -d`.
- **Kubernetes ML Infrastructure**: Maintain PSS `restricted` compliance, least-privilege RBAC (`mlops-rbac.yaml`), Zero-Trust `NetworkPolicy` (`mlops-network-policy.yaml`), scheduled `CronJob`s (`retraining-cronjobs.yaml`), and GPU templates (`gpu-inference-template.yaml`) under `infrastructure/kubernetes/base/mlops/`.
- **Single-Command Verification**: Run `pnpm audit:mlops` before merging ML or MLOps changes (validates Kustomize, Compose, Trivy IaC/Dockerfiles, and all Python ML test suites). See `docs/MLOPS-ARCHITECTURE-AND-RUNBOOKS.md`.

---

## 24. Hardened Infrastructure Guardrails & Active IaC Hotspots

- **Debezium CDC Parity**: Both `infrastructure/cdc/debezium/*/application.properties` and `infrastructure/kubernetes/base/messaging/debezium-cdc.yaml` enforce RF=3 offset storage, `acks=all`, `enable.idempotence=true`, `filtered` publication mode, `heartbeat.interval.ms=10000`, `x-event-id` header placement, K8s `larekmart-secrets` + `POSTGRES_HOST`, and `/q/health/{started,live,ready}` probes.
- **Database Connection Budget**: Shared PostgreSQL (`max_connections=300`) behind PgBouncer (`max_user_connections=250`, shared pool sum `244`, `query_wait_timeout=15s`, >= 50 reserved headroom) — enforced by `packages/kafka/tests/architecture-governance.test.ts`.
- **100% K8s Deployment Compliance**: All 36/36 base K8s Deployments (including `email-service` on `:8030` with `RollingUpdate`) enforce CPU/memory requests/limits, `livenessProbe`, `readinessProbe`, and non-root `securityContext`.
- **Hyperscale Topology Docs (M1–M6)**: `docs/DATA-PLANE-SCALING.md` (sharded Redis stock gatekeeper, read replicas, PgBouncer budgets, partitioning, Mongo sharding, Kafka retention), `docs/SLO.md` (SLO catalog + burn alerts + chaos schedules), `docs/CELL-ARCHITECTURE.md` (cells, gateway routing, reconciliation, Argo CD), `docs/MULTI-REGION-DR.md` (active-passive DR, MirrorMaker 2, EU data-residency example, failover/restore scripts), `docs/PROGRESSIVE-DELIVERY.md`, `docs/BENCHMARK-HARNESS.md`, `docs/HYPERSCALE-VALIDATION-EVIDENCE.md`, `docs/FINOPS.md` (per-cell budgets, OpenCost/Kubecost), `docs/runbooks/online-schema-change.md` (expand/migrate/contract), and `docs/adr/0008-zero-trust-workload-identity.md` (proposed mTLS/SPIFFE). Runtime-only claims must be marked `runtime-validation-required` until a live run is recorded.
- **Phase 2/3 Load & Chaos Suites**: Run `infrastructure/load-tests/{flash-sale,gateway-and-home,checkout-and-db-saturation,websocket-concurrency}-k6.js` and `infrastructure/chaos/{kafka-broker-kill,redis-state-failover,...}.yaml`.
- **Tracked IaC / CI Open Hotspots (see `docs/CODEBASE-CONTEXT-INDEX.md`)**: Fix Terraform/Ansible hardcoded `10.0.0.0/16` CIDRs (dev `10.10.0.0/16`, prod `10.20.0.0/16`), CD migration `DATABASE_URL`/`MYSQL_URL` bindings, `production.yml` `curl || true` dead rollback, `fraud-service` Docker context, Go `1.27`/`1.22` skew, `commission-service` root Dockerfile, PgBouncer baked `userlist.txt`, and bypassed CI security gates.
