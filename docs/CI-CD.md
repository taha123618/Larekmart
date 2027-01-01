# CI/CD Pipeline Architecture & Production Operations Guide

This document is the authoritative engineering specification for the Continuous Integration and Continuous Deployment (CI/CD) pipelines in the **Larekmart** microservices monorepo.

---

## 1. System Overview & Architecture

Larekmart is a production-grade distributed microservices e-commerce platform built as a **pnpm + Turborepo monorepo**. The ecosystem consists of:

- **3 Frontends**: Storefront (`apps/client`, Next.js 16), Admin Dashboard (`apps/admin`, Next.js 16), and Seller & Merchant Dashboard (`apps/seller`, Nuxt 3).
- **1 Edge API Gateway**: Fastify 5 (`apps/api-gateway`).
- **27 Polyglot HTTP Backend Microservices**: Node.js (Fastify, Express, Hono, Koa, NestJS), Go 1.27 (Chi), and Python 3.12+ (FastAPI).
- **1 Headless Worker**: Email Service (`apps/email-service`).
- **Shared Internal Packages**: Contracts (`@repo/types`), Event Messaging (`@repo/kafka`), Observability (`@repo/monitoring`), Caching (`@repo/redis`), Search (`@repo/opensearch`), and 8 Database Packages (`product-db`, `inventory-db`, `order-db`, `cart-db`, `catalog-db`, `shipping-db`, `user-db`, `vendor-db`).
- **Container Registry**: GitHub Container Registry (`ghcr.io/taha123618/larekmart/*`).
- **Orchestration**: Kubernetes (Kustomize overlays for `development`, `staging`, `production`) and Docker Compose.

```
                              Feature Branch / PR
                                       │
                    ┌──────────────────┴──────────────────┐
                    ▼                                     ▼
        Pull Request to `staging`               Pull Request to `main`
                    │                                     │
                    ▼                                     ▼
     ┌─────────────────────────────────────────────────────────┐
     │                STAGE 1: Code Quality Gate               │
     │  - pnpm lint (admin + client + seller)                  │
     │  - pnpm format:check (Prettier)                         │
     │  - pnpm db:generate (Prisma & Drizzle)                  │
     │  - pnpm check-types (Strict TypeScript compilation)     │
     │  - Secret detection & credential scanning (Trivy)       │
     └────────────────────────────┬────────────────────────────┘
                                  │
     ┌────────────────────────────┴────────────────────────────┐
     │              STAGE 2: Multi-Language Tests              │
     │  - Workspace Test Suites (Turborepo: pnpm test)         │
     │  - Go Race Detection (go test -v -race ./...)           │
     │  - Python Ruff Linting & Pytest Suite (uv run pytest)   │
     └────────────────────────────┬────────────────────────────┘
                                  │
     ┌────────────────────────────┴────────────────────────────┐
     │          STAGE 3: Build & Manifest Validation           │
     │  - Turborepo Production Build (pnpm build)              │
     │  - Kustomize Overlay Validation (dev, staging, prod)    │
     │  - Docker Compose Syntax Validation                     │
     └────────────────────────────┬────────────────────────────┘
                                  │
                    Merged / Pushed to Branch
                                  │
         ┌────────────────────────┴────────────────────────┐
         ▼                                                 ▼
   Push to `staging`                                Push to `main`
         │                                                 │
┌─────────────────────────┐                       ┌─────────────────────────┐
│ STAGE 4: Container Build│                       │ STAGE 4: Container Build│
│ - Shared Base Node Build│                       │ - Shared Base Node Build│
│ - 28 Apps/Svcs Matrix   │                       │ - 28 Apps/Svcs Matrix   │
│ - GHCR Push (:SHA,:stag)│                       │ - GHCR Push (:SHA,:late)│
│ - Trivy CVE Audit       │                       │ - Trivy CVE Audit       │
└────────────┬────────────┘                       └────────────┬────────────┘
             │                                                 │
┌────────────┴────────────┐                       ┌────────────┴────────────┐
│ STAGE 5: Staging Deploy │                       │ STAGE 5: Production Gate│
│ - DB Migrations (All)   │                       │ - GitHub Environment    │
│ - Kustomize apply       │                       │   Manual Approval Gate  │
│ - 5m Rollout Watch      │                       │ - DB Migrations (All)   │
│ - Synthetic Smoke Tests │                       │ - Kustomize Rolling Upd │
│ - Auto-Rollback on Fail │                       │ - Zero-Downtime Rollout │
└─────────────────────────┘                       │ - Health Verification   │
                                                  │ - Auto-Rollback on Fail │
                                                  └─────────────────────────┘
```

---

## 2. Branch-Specific Pipeline Strategies

### 2.1 `staging` Branch (Integration & Pre-Production)

- **Triggers**: Pull requests targeting `staging`, and direct merges/pushes to `staging`.
- **Purpose**: Verifies that all cross-service integrations, shared library contracts, Kafka payloads, and database migrations work harmoniously in a realistic, production-like environment before reaching production.
- **Automated Workflow**:
  1. **Fast-Fail Code Quality Gate**: Enforces ESLint, Prettier, Prisma client generation, and strict TypeScript compilation across all workspaces.
  2. **Multi-Language Testing**: Executes Turborepo tests across all workspaces with test suites, Go concurrency race checks (`-race`), and Python tests.
  3. **Build Validation**: Builds Next.js frontends and compiled services to ensure zero bundle errors.
  4. **Base Node Image Build**: Builds and caches `docker/base-node/Dockerfile` to GHCR before compiling services.
  5. **Container Build Matrix**: Builds and pushes all Docker images tagged with the commit SHA and `staging`.
  6. **Automated Migration Execution**: Automatically applies backward-compatible database migrations to staging databases via `db:deploy` and Drizzle migrations (including `commission-service` and `payout-service`).
  7. **Automated Deployment**: Applies `infrastructure/kubernetes/overlays/staging` via Kustomize with immutable commit SHA image tags.
  8. **Post-Deployment Verification**: Executes `scripts/verify-staging-traffic.sh` against `https://staging.larekmart.com`, checking routes, headers, and all 25 service `/health` endpoints.
  9. **Automatic Rollback**: If rollout status or smoke tests fail, automatically triggers `kubectl rollout undo` across all affected deployments.

### 2.2 `main` Branch (Production)

- **Triggers**: Pull requests targeting `main`, and merges into `main`.
- **Purpose**: Zero-downtime, verified, auditable production deployment.
- **Automated Workflow**:
  1. **Strict Quality & Test Gates**: All stages (Code Quality, Tests, Builds, Manifests) must pass.
  2. **Base Image & Service Matrix**: Builds and publishes immutable container images (`:${SHA_SHORT}` and `:latest`).
  3. **Container Security Audit**: Trivy scans every image for CRITICAL and HIGH severity vulnerabilities.
  4. **Manual Approval Gate**: Uses GitHub Environment `production` with required reviewers and branch protection rules. Merges to production cannot be triggered without authorized approval.
  5. **Pre-Deployment Migrations**: Executes backward-compatible migrations prior to rolling updates.
  6. **Zero-Downtime Rolling Update**: Applies `infrastructure/kubernetes/overlays/production` using Kubernetes rolling update strategy (`maxSurge: 25%`, `maxUnavailable: 0`).
  7. **Production Health Checks**: Probes all public and service endpoints (`https://larekmart.com`, `https://api.larekmart.com/api/v1/*/health`).
  8. **Automated Rollback Safeguard**: If any rollout fails or times out within 5 minutes, automatically executes `kubectl rollout undo`.

---

## 3. Container Strategy & Security (DHI Standards)

### 3.1 Base Node Build Image Pattern

To optimize CI build speeds and avoid repeating pnpm/turbo installations across 16 Node Dockerfiles, the pipeline introduces a two-step build strategy:

1. `docker-base-node` builds `docker/base-node/Dockerfile` once and pushes it to `${IMAGE_PREFIX}/base-node:${SHA_SHORT}`.
2. The 16 Node Dockerfiles use `ARG BUILD_BASE_IMAGE` parameterization:
   ```dockerfile
   ARG BASE_IMAGE=node:22-alpine
   ARG BUILD_BASE_IMAGE=larekmart-base-node:latest
   FROM ${BUILD_BASE_IMAGE} AS base
   ```
   In CI, `--build-arg BUILD_BASE_IMAGE=${IMAGE_PREFIX}/base-node:${SHA_SHORT}` is injected.

### 3.2 Non-Root User Execution

All container images run as unprivileged users:

- Node.js services: `USER fastifyjs` / `USER nodejs` / `USER honojs` (UID 1001)
- Go services: `USER appuser` (UID 10001)
- Python services: `USER appuser` (UID 1001)

### 3.3 Zero Secret Embedding

- Application secrets and API keys are **never** baked into container images.
- Build-time variables (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`) are passed exclusively for client asset compilation.
- Runtime secrets are mounted dynamically via Kubernetes Secrets or External Secrets Operator (ESO).

---

## 4. Environment & Secrets Management Matrix

The pipeline requires the following secrets configured in GitHub Repository Settings:

| Secret Name                         | Scope          | Description                                                |
| ----------------------------------- | -------------- | ---------------------------------------------------------- |
| `GITHUB_TOKEN`                      | Automatic      | Provided by GitHub Actions for GHCR authentication         |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Global / Build | Frontend Clerk auth key                                    |
| `STAGING_KUBECONFIG`                | Staging        | Kubeconfig for Staging Kubernetes Cluster                  |
| `PRODUCTION_KUBECONFIG`             | Production     | Kubeconfig for Production Kubernetes Cluster               |
| `STAGING_PRODUCT_DATABASE_URL`      | Staging        | PostgreSQL connection string for staging `product_db`      |
| `STAGING_INVENTORY_DATABASE_URL`    | Staging        | PostgreSQL connection string for staging `inventory_db`    |
| `STAGING_CATALOG_DATABASE_URL`      | Staging        | PostgreSQL connection string for staging `catalog_db`      |
| `STAGING_SHIPPING_DATABASE_URL`     | Staging        | PostgreSQL connection string for staging `shipping_db`     |
| `STAGING_USER_DATABASE_URL`         | Staging        | PostgreSQL connection string for staging `user_db`         |
| `STAGING_MEDIA_DATABASE_URL`        | Staging        | PostgreSQL connection string for staging `media_db`        |
| `PRODUCTION_PRODUCT_DATABASE_URL`   | Production     | PostgreSQL connection string for production `product_db`   |
| `PRODUCTION_INVENTORY_DATABASE_URL` | Production     | PostgreSQL connection string for production `inventory_db` |
| `PRODUCTION_CATALOG_DATABASE_URL`   | Production     | PostgreSQL connection string for production `catalog_db`   |
| `PRODUCTION_SHIPPING_DATABASE_URL`  | Production     | PostgreSQL connection string for production `shipping_db`  |
| `PRODUCTION_USER_DATABASE_URL`      | Production     | PostgreSQL connection string for production `user_db`      |
| `PRODUCTION_MEDIA_DATABASE_URL`     | Production     | PostgreSQL connection string for production `media_db`     |

---

## 5. Database Migration & Deployment Safety

### 5.1 Backward-Compatible Migration Policy

- **Expand / Contract Pattern**: Database migrations executed in CI/CD must be backward-compatible with the currently running application code.
- **Never Drop Columns Directly**: When deprecating fields, first deploy code that stops writing to them, then deploy code that stops reading them, and finally drop them in a separate release.
- **Non-Destructive Execution**: Production and staging deployments run `prisma migrate deploy` (never `prisma migrate dev` or `prisma db push`) and `drizzle-orm` migrations.

### 5.2 Standalone Migration Workflow (`migrate.yml`)

For ad-hoc migration execution or maintenance windows:

```bash
gh workflow run migrate.yml -f environment=staging -f action=status
gh workflow run migrate.yml -f environment=staging -f action=deploy
```

---

## 6. Disaster Recovery & Rollback Runbook

### Automatic Rollback

If a deployment fails during the 5-minute rollout stabilization window or if post-deployment health checks fail, the pipeline immediately runs:

```bash
kubectl rollout undo deployment/<service> -n larekmart
```

### Manual Rollback Procedure

If an issue is detected after pipeline completion:

1. Inspect deployment history:
   ```bash
   kubectl rollout history deployment/product-service -n larekmart
   ```
2. Revert to the previous known-healthy revision:
   ```bash
   kubectl rollout undo deployment/product-service -n larekmart
   ```
3. Verify pod health and readiness:
   ```bash
   kubectl get pods -n larekmart -l app.kubernetes.io/name=product-service
   ```

---

## 6. MLOps Continuous Training (CT) & DevSecOps Pipelines

- **MLOps CT Workflow (`.github/workflows/mlops-ct-pipeline.yml`)**: Runs Ruff linting, Pytest ML suites, hyperparameter tuning (`tune_isolation_forest`), dataset validation, model evaluation quality gates (`separation_margin >= 0.02`, `NDCG@K`), SHA-256 artifact manifests, and blocking Trivy scans (`exit-code: 1`).
- **DevSecOps Security Pipeline (`.github/workflows/devsecops-pipeline.yml`)**: Runs Gitleaks secret scanning, Semgrep SAST, Trivy IaC scanning, DAST (`pnpm test:dast`), CycloneDX SBOM generation, and Cosign signing.
- **Performance Regression Gate (`.github/workflows/performance-gate.yml`)**: Nightly (`0 3 * * *`) and manual `workflow_dispatch` gate that runs `infrastructure/load-tests/staged-benchmark.sh` for the chosen `smoke|baseline|target|sustained` stage with optional fault injection. It fails closed when required `PERF_*` repository secrets are missing, rejects non-`live` evidence, fails when the durable inventory invariant has any violations, and uploads the evidence artifact.
- **Terraform CI/CD (`.github/workflows/terraform.yml`)**: Runs `terraform fmt -check -recursive`, `terraform init -backend=false`, `terraform validate`, and a blocking Trivy IaC scan (`CRITICAL,HIGH`) on changes under `infrastructure/terraform/**`.
- **CI Hardening & Supply-Chain Controls**:
  - Every `uses:` reference across `.github/workflows/*.yml` is pinned to a full 40-character commit SHA with a trailing version comment.
  - Security gates are blocking: Semgrep runs a tag+digest-pinned image (`semgrep/semgrep:1.190.0@sha256:…`), the Trivy filesystem scan fails on `CRITICAL,HIGH` (`exit-code: 1`, `ignore-unfixed: true`), `license-checker` fails on violations, Snyk and the SBOM upload steps no longer set `continue-on-error`, and CycloneDX SBOM generation is required to succeed.
  - SonarQube static analysis (`.github/workflows/security.yml` → `sonarqube-scan`) runs on non-PR events when `SONAR_TOKEN` and `SONAR_HOST_URL` repository secrets are configured; scanner scope is defined in `sonar-project.properties`.
  - Automated rollback (`deploy-staging` / `deploy-production` failure step) rolls back the full deployment list — including `api-gateway` and the feature services — and fails the job with `::error::` annotations if any `kubectl rollout undo` fails instead of swallowing errors with `|| true`.
  - The kubeconfig secret is exposed as a job-level `KUBECONFIG_DATA` environment variable so the `if: env.KUBECONFIG_DATA != ''` step conditions evaluate correctly.
- **Local Verification Gates**: Run `pnpm audit:devsecops` and `pnpm audit:mlops` prior to opening pull requests.

---

## 7. CI Governance & Branch Protection

Branch protection is codified in [`infrastructure/ci/branch-protection.json`](../infrastructure/ci/branch-protection.json)
and applied to `main` and `staging` with `scripts/apply-branch-protection.sh`
(`--dry-run` supported). The configuration requires:

- All 6 reusable quality-gate contexts from `reusable-quality-gates.yml` plus
  `Playwright E2E Tests` from `ci.yml`.
- Two approvals, Code Owner review (`CODEOWNERS` enforces ownership of
  `.github/workflows/`, `infrastructure/`, `scripts/`, `docker/`, security
  files, and checkout-critical services), stale review dismissal, and last
  push approval.
- Linear history, conversation resolution, admin enforcement, and no force
  pushes or branch deletions.

Quality gates are blocking: `reusable-quality-gates.yml` and `ci.yml` must not
use `continue-on-error: true` or `|| true` on required jobs. The
`validate-infra` job runs `node scripts/verify-ci-governance.mjs`, which fails
if any required context drifts from the workflow job names or a verification
step is removed. The same job runs `node scripts/verify-agent-standards.mjs`,
which fails if the mandatory DevOps/SQA/AI standards in `AGENTS.md` /
`docs/DEVOPS-SQA-STANDARDS.md` / `docs/AI-ENGINEERING-STANDARDS.md`, the
canonical skills, the root rule mirrors, or the synced skill mirrors drift.

---

## 8. Progressive Delivery & Automated Rollback

See [`docs/PROGRESSIVE-DELIVERY.md`](./PROGRESSIVE-DELIVERY.md) for the full
canary and rollback specification. Summary:

- `infrastructure/kubernetes/delivery` contains Argo Rollouts
  `AnalysisTemplate`s (`success-rate`, `latency-p99`, `checkout-availability`)
  and the `Rollout/larekmart-api-gateway` canary (10% → 25% → 50% → 75% → 100%)
  routed through NGINX against the dedicated `larekmart-api-ingress`.
- Failed analysis runs or `progressDeadlineAbort` automatically shift 100% of
  traffic back to the stable ReplicaSet.
- Manual rollback is handled by `scripts/rollback-deployment.sh`, which aborts
  and undoes Argo Rollouts revisions or falls back to `kubectl rollout undo`
  for plain Deployments.
- CI validates the bundle with `node scripts/verify-progressive-delivery.mjs`
  and shell-checks the rollback script.
