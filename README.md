<div align="center">

<p align="center">
  <img src="./public/images/larekmart-banner.png" alt="Larekmart — Distributed Microservices E-Commerce Platform" width="100%" />
</p>

# Larekmart

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict%205.x-blue.svg)](packages/typescript-config)
[![Turborepo](https://img.shields.io/badge/Turborepo-v2.x-ef4444.svg)](https://turbo.build)
[![Next.js](<https://img.shields.io/badge/Next.js-16%20(App%20Router)-black.svg>)](https://nextjs.org)
[![Docker](https://img.shields.io/badge/Docker-Orchestration-2496ED.svg)](docs/DOCKER.md)
[![Kubernetes](https://img.shields.io/badge/Kubernetes-Production%20Ready-326CE5.svg)](infrastructure/kubernetes)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

**A multi-vendor e-commerce platform built with a microservices architecture.**

[Overview](#what-is-larekmart) • [Architecture](#how-the-system-works) • [Apps & Services](#applications--services) • [Quick Start](#quick-start) • [Testing](#testing--troubleshooting) • [Status](#development-status) • [Docs](#documentation-index)

</div>

---

## What Is Larekmart?

**Larekmart** is a full-stack marketplace platform (similar to Amazon, Daraz, or AliExpress) where:

- **Customers** browse products, search and filter catalogs, manage carts and wishlists, check out with multiple payment methods (Stripe, JazzCash, EasyPaisa, or Cash on Delivery), track shipments, and request returns or support.
- **Sellers** onboard their storefronts, manage inventory and pricing, fulfill orders, chat with buyers, and track commissions and payouts.
- **Admins** oversee marketplace operations, verify vendors (KYB), reconcile payments and COD settlements, moderate reviews/disputes, and monitor system health.

### Why It Exists & What Problems It Solves

In a traditional monolithic online store, a traffic spike during a flash sale or a failure in email/analytics can slow down or crash checkout. Larekmart separates each business capability into independent services behind a single **API Gateway** and connects them with **Apache Kafka** event streams so failures are isolated and busy services (like catalog search, inventory checks, or order processing) can scale independently.

---

## How the System Works

Every request enters through one **API Gateway** (`:8090` locally / Docker, `:8080` in Kubernetes), which handles authentication (Clerk JWTs), rate limiting, and routing. Backend services **never make direct HTTP calls to one another**—instead, they publish and consume asynchronous events over **Apache Kafka** (for example, `order.created` triggers inventory, email, analytics, and notification workflows).

### System Architecture Diagram

```text
                         ┌───────────────────────┐
                         │        Clerk          │  auth + session claims (role: user|admin|seller)
                         └───────────┬───────────┘
                                     │ Bearer JWT
          ┌──────────────────────────┼──────────────────────────┐
          │                          │                          │
   ┌──────▼───────┐           ┌──────▼───────┐           ┌──────▼───────┐
   │   client     │           │    seller    │           │    admin     │
   │  Next.js 16  │           │    Nuxt 3    │           │  Next.js 16  │
   │   :3002      │           │    :3004     │           │   :3003      │
   └──────┬───────┘           └──────┬───────┘           └──────▼───────┘
          │                          │                          │
          └──────────────────────────┼──────────────────────────┘
                                     │ HTTPS / REST
                                     ▼
                      ┌─────────────────────────────┐
                      │         api-gateway         │  Fastify 5 (:8080 / :8090)
                      │ • Clerk session & headers   │  Reverse proxy, rate limiting,
                      │ • Internal secret signing   │  circuit breaker, retries,
                      │ • Home agg (/api/v1/home)   │  and request correlation
                      └──────────────┬──────────────┘
                                     │ x-user-id, x-user-role, x-internal-secret
      ┌──────────────────────────────┼──────────────────────────────┬──────────────────────────────┐
      │                              │                              │                              │
┌─────▼──────────┐            ┌──────▼───────┐               ┌──────▼───────┐               ┌──────▼───────┐
│ product-service│            │ auth-service │               │notification- │               │payment-service│
│ Express :8000  │            │ Express :8003│               │   service    │               │  Hono :8002  │
│ Prisma/Postgres│            │ Clerk proxy  │               │ Go (Chi)     │               │  Stripe/COD  │
└─────┬──────────┘            └──────┬───────┘               │ :8005        │               └──────┬───────┘
      │ product.*                    │ user.created          └──────▲───────┘                      │ payment.*
      │                              │                              │                              │
      ▼                              ▼                              │                              ▼
┌───────────────┐             ┌──────────────┐                      │                       ┌──────────────┐
│ Kafka cluster │◄────────────┤email-service │◄─────────────────────┼───────────────────────┤order-service │
│  (3 brokers)  │             │ (worker)     │                      │                       │Fastify :8001 │
└───────┬───────┘             └──────────────┘                      │                       │MongoDB       │
        │                                                           │                       └──────────────┘
        │ all domain event streams                                  │
        ▼                                                           │
┌───────────────────────┐                                           │
│   analytic-service    │                                           │
│   Go (Chi) :8004      │                                           │
│ ClickHouse & Postgres │                                           │
└───────────────────────┘                                           │
        ▲                                                           │
        └───────────────────────────────────────────────────────────┘
```

### Real-Time Communications & Omnichannel Support Topology

```text
       ┌──────────────────────────────┐
       │     apps/client (:3002)      │  Customer Storefront (LiveChatDrawer, /account/chat, Order actions)
       │     apps/seller (:3004)      │  Seller Dashboard (/chat, /support, Order fulfillment actions)
       │     apps/admin  (:3003)      │  Admin Moderation & Support Center (/chat, /support)
       └──────────────┬───────────────┘
                      │ HTTPS & WebSockets (WSS)
                      ▼
       ┌──────────────────────────────┐
       │         api-gateway          │  Fastify 5 (:8080 / :8090)
       │  • Strips untrusted headers  │  Reverse proxy & WebSocket pass-through
       │  • Injects verified claims   │  Zero-trust cryptographic secret signing
       └──────┬────────────────┬──────┘
              │                │
              │ /socket.io/*   │ /api/v1/support/*
              │ /api/v1/chat/* │
              ▼                ▼
┌──────────────────────────┐  ┌──────────────────────────┐
│       chat-service       │  │     support-service      │
│ Fastify 5 + Socket.IO    │  │ NestJS 11 + Fastify 5    │
│ Port: 8026               │  │ Port: 8025               │
│ DB: chat_db              │  │ DB: support_db           │
│ (Drizzle ORM / Postgres) │  │ (Prisma / Postgres)      │
└─────────────┬────────────┘  └─────────────┬────────────┘
              │                             │
              ├───────────┬─────────────────┤
              │           │                 │
              ▼           ▼                 ▼
     ┌──────────────┐ ┌───────────────┐ ┌───────────────┐
     │ Redis PubSub │ │ Apache Kafka  │ │ notification- │
     │ chat:v1:*    │ │ (3 Brokers)   │ │ service       │
     │ Socket Clust.│ │ chat.*        │ │ Go Chi :8005  │
     └──────────────┘ └───────────────┘ └───────────────┘
```

1. **Ingress & Auth**: All browser requests hit the **API Gateway** (`:8090` locally / Docker, `:8080` in Kubernetes), which strips untrusted client headers, verifies Clerk JWTs, applies Redis rate limits, and routes traffic to the target microservice.
2. **Synchronous Reads/Writes**: Services own their own databases (PostgreSQL, MongoDB, MySQL, ClickHouse, OpenSearch) and use Redis for caching, distributed locks, and flash-sale stock gating.
3. **Asynchronous Sagas**: When an action spans domains (such as checkout, payment, shipment, or returns), the service writes an outbox record and publishes an event to **Apache Kafka**; downstream services react independently, with retries and Dead-Letter Queues (DLQ) for failed messages.
4. **Real-Time & Observability**: `notification-service`, `chat-service`, and `support-service` push live updates over WebSockets/Socket.IO, while all services export `/health`, `/metrics`, structured logs, and W3C trace headers.

---

## Applications & Services

### Frontends & Gateway (`apps/`)

| Workspace         | Stack                       | Port                | Purpose                                                                     |
| ----------------- | --------------------------- | ------------------- | --------------------------------------------------------------------------- |
| **`client`**      | Next.js 16, React 19, Clerk | `3002`              | Customer storefront: catalog, cart, multi-provider checkout, order tracking |
| **`admin`**       | Next.js 16, React 19, Clerk | `3003`              | Admin operations: KYB review, payments/COD, DLQ, canary health              |
| **`seller`**      | Nuxt 3, Vue 3.5, Pinia      | `3004`              | Seller portal: storefront setup, orders, fulfillment, payouts               |
| **`api-gateway`** | Fastify 5, Redis, Opossum   | `8090` (`8080` K8s) | Single public entry point, JWT checks, rate limits, proxy                   |

### Core Commerce Services (`apps/`)

| Service                 | Stack / DB                   | Port   | Responsibility                                                                                   |
| ----------------------- | ---------------------------- | ------ | ------------------------------------------------------------------------------------------------ |
| **`product-service`**   | Express 5, Postgres          | `8000` | Product & category catalog writes, BloomFilter lookup guard, `product.viewed` emission           |
| **`order-service`**     | Fastify 5, MongoDB           | `8001` | Checkout saga orchestration, outbox events, order history                                        |
| **`payment-service`**   | Hono 4, Stripe SDK, Postgres | `8002` | Stripe checkout/webhooks, refunds, multi-provider & durable PostgreSQL COD/reconciliation ledger |
| **`auth-service`**      | Express 5, Clerk SDK         | `8003` | Admin user management synced with Clerk                                                          |
| **`search-service`**    | Fastify 5, OpenSearch        | `8006` | Full-text product search, autocomplete, faceting                                                 |
| **`inventory-service`** | Hono 4, Postgres, Redis      | `8007` | Stock counters, Redis flash-sale gatekeeper, reservations                                        |
| **`cart-service`**      | Express 5, MongoDB           | `8009` | Guest & user carts, coupons, cart merge                                                          |
| **`catalog-service`**   | Fastify 5, Postgres          | `8010` | Read-optimized storefront catalog & replica projections                                          |
| **`shipping-service`**  | Koa, Postgres                | `8011` | Carrier rates (TCS, Leopards, DHL, FedEx), labels, tracking                                      |
| **`user-service`**      | Fastify 5, Postgres          | `8012` | Customer profiles, saved addresses, preferences                                                  |
| **`media-service`**     | Hono 4, Postgres, S3/MinIO   | `8013` | Presigned uploads, image variants, cleanup workers                                               |
| **`review-service`**    | Fastify 5, Postgres          | `8014` | Verified-purchase reviews, CuckooFilter vote/report dedup, HLL unique reviewers/voters           |
| **`wishlist-service`**  | Fastify 5, Postgres          | `8015` | Multiple wishlists, share tokens, price/restock alerts                                           |
| **`promotion-service`** | Hono 4, Postgres             | `8016` | Campaigns, coupons, CuckooFilter replay protection, HLL unique campaign users                    |
| **`tax-service`**       | Fastify 5, MySQL (`3306`)    | `8017` | Jurisdiction tax rules, quotes, exemptions                                                       |
| **`return-service`**    | Koa 2, MySQL (`3307`)        | `8018` | Return eligibility, inspections, refund saga triggers                                            |
| **`pricing-service`**   | Fastify 5, Postgres          | `8019` | B2B/B2C price lists, tiered pricing, multi-currency FX                                           |

### Marketplace, Finance, AI & Operations Services (`apps/`)

| Service                      | Stack / DB                     | Port   | Responsibility                                                                                          |
| ---------------------------- | ------------------------------ | ------ | ------------------------------------------------------------------------------------------------------- |
| **`email-service`**          | Node.js, Nodemailer            | —      | Headless Kafka worker sending welcome & receipt emails                                                  |
| **`analytic-service`**       | Go 1.27, ClickHouse, Postgres  | `8004` | Event ingestion, OLAP time-series, KPI summaries, HLL unique views                                      |
| **`notification-service`**   | Go 1.27, Postgres, WebSocket   | `8005` | Multi-channel notifications & real-time WebSocket hub                                                   |
| **`recommendation-service`** | Python FastAPI, pgvector       | `8008` | Personalized & Top-K Count-Min Sketch trending recommendations                                          |
| **`vendor-service`**         | NestJS 11, Postgres            | `8020` | Vendor legal entities & KYB document verification                                                       |
| **`seller-service`**         | Fastify 5, Postgres            | `8021` | Storefront branding, policies, seller staff permissions                                                 |
| **`commission-service`**     | Fastify 5, Postgres            | `8022` | Marketplace fee rules & order commission calculations                                                   |
| **`payout-service`**         | NestJS 11, Postgres            | `8023` | Double-entry seller ledger, holds, settlement batches                                                   |
| **`fraud-service`**          | Python FastAPI, scikit-learn   | `8024` | Velocity checks, HLL/CMS/Cuckoo abuse tracking, ML anomaly scoring                                      |
| **`support-service`**        | NestJS 11, Postgres, Socket.IO | `8025` | Omnichannel support tickets, SLAs, escalations, Larek AI assistant (multi-provider LLM + RAG streaming) |
| **`chat-service`**           | Fastify 5, Postgres, Socket.IO | `8026` | Real-time buyer–seller and support messaging                                                            |

### Shared Internal Packages (`packages/`)

- **Messaging & Infra**: `@repo/kafka` (KafkaJS wrapper, dynamic RF=3 + `min.insync.replicas=2`, retries, DLQ, attestation), `@repo/redis` (Dual-Redis State vs Cache isolation, locks, rate limits, scoped RYW leases, O(1) namespace versioning, HyperLogLog, Pub/Sub-synced Bloom & Cuckoo Filters, Count-Min Sketch), `@repo/opensearch`, `@repo/monitoring` (structured logs, bounded Prometheus `/metrics`, `/health`, OpenTelemetry).
- **Contracts & Tooling**: `@repo/types` (shared TypeScript types & Zod schemas), `@repo/typescript-config`, `@repo/eslint-config`, `@repo/e2e` (Playwright tests).
- **Database Packages**: `@repo/product-db`, `@repo/inventory-db`, `@repo/order-db`, `@repo/cart-db`, `@repo/catalog-db`, `@repo/shipping-db`, `@repo/user-db`, `@repo/vendor-db`, `@repo/support-db`.

---

## Project Structure

```text
microservices-ecommerce/
├── apps/                  # 3 frontends, 1 API gateway, 28 backend services
├── packages/              # Shared libraries, Zod contracts, DB clients, E2E suite
├── infrastructure/        # Kubernetes (Kustomize), Helm, Terraform, Ansible, Chaos, Observability
├── scripts/               # Setup, DB migration, skill sync, DevSecOps & MLOps audit scripts
├── docs/                  # Architecture, API specs, event contracts, runbooks, design plans
├── hooks/                 # Safety hooks (block-dangerous.sh, self-check.sh)
├── public/images/         # README banner & storefront screenshots
├── .github/workflows/     # CI/CD, security, MLOps, and deployment pipelines
├── .agents/skills/        # Canonical AI coding skills (synced to .claude, .cursor, .gemini, .github)
├── AGENTS.md              # Root rules and engineering standards (source of truth)
├── package.json           # Root pnpm scripts and workspace configuration
└── turbo.json             # Turborepo task pipeline
```

---

## Quick Start

### 1. Prerequisites

- **Node.js** `>= 18` (Node 22 recommended) and **pnpm** `9.0.0` (`corepack enable` or `npm i -g pnpm@9`)
- **Docker Desktop** (for databases, Kafka, Redis, OpenSearch, or full-stack Compose)
- **Go `1.22+`** and **Python `3.12+` with [`uv`](https://docs.astral.sh/uv/)** (required for `analytic-service`, `notification-service`, `fraud-service`, `recommendation-service`, and `pnpm check-types`)

### 2. Installation & Environment Setup

```bash
# Clone the repository
git clone https://github.com/taha123618/Larekmart.git
cd Larekmart

# Install dependencies, generate .env files from .env.example, and sync AI skills
pnpm setup
```

> Fill in required credentials (such as Clerk and Stripe keys) in the generated `.env` files before running authenticated or payment flows. Never commit `.env` files.

### 3. Run Locally

**Option A — Full stack with Docker Compose:**

```bash
docker compose up -d --build
```

**Hot-reload dev overlay:** `docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d` (bind-mounted sources).
**Immutable staging overlay:** `docker compose -f docker-compose.yml -f docker-compose.staging.yml up -d --no-build`.

**Option B — Backing infrastructure in Docker + apps in local dev mode:**

```bash
# 1. Start databases, Redis (cache + state), Kafka, and OpenSearch in Docker
docker compose up -d postgres postgres-inventory postgres-pricing postgres-payout pgbouncer postgres-analytics clickhouse mongo mysql mysql-returns redis redis-state kafka kafka-broker-2 kafka-broker-3 opensearch kafka-ui

# 2. Generate Prisma clients and apply migrations
pnpm db:generate
pnpm db:deploy

# 3. Start all workspaces in development mode
pnpm dev
```

### 4. Access Applications & Tools

| Interface            | URL                                                         |
| -------------------- | ----------------------------------------------------------- |
| Customer Storefront  | `http://localhost:3002`                                     |
| Admin Dashboard      | `http://localhost:3003`                                     |
| Seller Portal        | `http://localhost:3004`                                     |
| API Gateway          | `http://localhost:8090`                                     |
| Kafka UI (Docker)    | `http://localhost:8080` (when Compose is up)                |
| Grafana (Monitoring) | `http://localhost:3001` (included in root `docker compose`) |
| MLflow Tracking UI   | `http://localhost:5001` (included in root `docker compose`) |

---

## Testing & Troubleshooting

### Common Commands

```bash
pnpm check-types        # TypeScript, Go vet, and Python pytest checks across all 47 tasks
pnpm lint               # ESLint across client, admin, and seller
pnpm test               # Run workspace test suites via Turborepo
pnpm test:dast          # Run 8-phase OWASP API Security Top 10 DAST suite
pnpm audit:devsecops    # Validate K8s PSS, Helm, Terraform, types, and DAST
pnpm audit:mlops        # Validate MLOps K8s/Compose, Trivy IaC, and ML pytest suites
pnpm verify:enterprise-security  # Validate Falco rules, Kyverno RBAC, Terraform DNSSEC/WAF, runbook links
pnpm e2e                # Run Playwright browser tests (@repo/e2e)
pnpm hooks:install      # Enable versioned git hooks under .githooks
bash hooks/self-check.sh # Verify safety hook rules

# Hyperscale static verification gates (M1–M6, see docs/HYPERSCALE-VALIDATION-EVIDENCE.md)
bash scripts/verify-karpenter.sh
node scripts/verify-capacity-budgets.mjs
node scripts/verify-scaling-policies.mjs
node scripts/verify-slo-and-chaos.mjs
node scripts/verify-progressive-delivery.mjs
node scripts/verify-benchmark-harness.mjs
node scripts/verify-cells.mjs
node scripts/verify-multi-region.mjs
node scripts/verify-hyperscale-evidence.mjs
node scripts/verify-ci-governance.mjs
```

### Troubleshooting

- **`ERR_PNPM_BAD_PM_VERSION`**: Root `package.json` pins `"packageManager": "pnpm@9.0.0"`. Use `pnpm@9.0.0` (or `corepack enable`).
- **Prisma client errors**: Run `pnpm db:generate` after installing dependencies or pulling schema changes.
- **Database/Docker integration tests fail**: Ensure Docker Desktop is running (`docker info`) and backing containers are healthy before running DB-dependent suites (such as `chat-service` or `support-service` integration tests on PgBouncer port `6432`).
- **`pnpm check-types` fails on Go or Python**: Ensure `go` and `uv` are installed on your `PATH`.

---

## Technology Stack

- **Monorepo**: pnpm 9 workspaces, Turborepo 2, TypeScript 5.9 (strict)
- **AI Skills**: Canonical skills in `.agents/skills/` synced to `.cursor`, `.claude`, `.gemini`, `.github` via `pnpm skills:sync`
- **Frontends**: Next.js 16 (React 19), Nuxt 3 (Vue 3.5), Tailwind CSS v4, Zustand, Pinia, TanStack Query & Table
- **Backends**: Fastify 5, NestJS 11, Express 5, Hono 4, Koa 2, Go 1.27 (Chi), Python 3.12+ (FastAPI, scikit-learn), Socket.IO
- **Data & Messaging**: PostgreSQL (Prisma, Drizzle, pgvector, PgBouncer), MongoDB (Mongoose), MySQL 8.0, ClickHouse, Redis, OpenSearch, Apache Kafka (KRaft) + Karapace + Debezium CDC
- **Auth & Payments**: Clerk, Stripe, plus JazzCash, EasyPaisa, and COD adapter flows
- **Infra & Observability**: Docker, Kubernetes (Kustomize), Helm, Terraform, Ansible, Argo CD, Prometheus, Grafana, Alertmanager, Loki, Tempo, OpenTelemetry, Trivy
- **Standards**: DevOps & SQA ([docs/DEVOPS-SQA-STANDARDS.md](docs/DEVOPS-SQA-STANDARDS.md)), DevSecOps (`devsecops-standards`), MLOps (`mlops-standards`), AI Engineering ([docs/AI-ENGINEERING-STANDARDS.md](docs/AI-ENGINEERING-STANDARDS.md)), Testing (`testing`), Docker (`docker-devops`)

---

## Development Status

### Implemented & Verified in Repository

- Three frontend applications (`client`, `admin`, `seller`) and unified Fastify `api-gateway` (`:8090` local/Docker, `:8080` K8s) with zero-trust header sanitization and Clerk JWT verification.
- All 28 backend services (`:8000`–`:8026` + `email-service`), shared `@repo/*` packages, Kafka event pipelines, and outbox/DLQ tooling.
- `payment-service` multi-provider adapters (`STRIPE`, `JAZZCASH`, `EASYPAISA`, `COD`) and durable PostgreSQL COD/reconciliation ledger (`payment_db`) with idempotent transaction keys and row-level remittance locking wired across `api-gateway`, `client`, `seller`, and `admin`.
- Kubernetes Kustomize overlays (32 PDBs, 29 HPAs with 300s scale-down stabilization, PgBouncer `:6432`, isolated `redis-state` `:6380`, Strimzi KRaft Kafka in `namespace: kafka`, zero-trust Ingress), hardened Helm chart, Terraform modules, MLOps (`fraud-service`, `recommendation-service`) pipelines, and CI/CD workflows passing type checks, unit/contract suites, DAST, `kubectl kustomize`, `trivy config` (0 HIGH/CRITICAL), and `helm lint`.
- Full-stack P0/P1/P2 architectural hardening verified and tracked in [docs/ARCHITECTURE-AUDIT-LEDGER.md](docs/ARCHITECTURE-AUDIT-LEDGER.md).
- Hyperscale milestones M1–M6 implemented and gate-verified: sharded Redis stock gatekeeper and data-plane scaling ([docs/DATA-PLANE-SCALING.md](docs/DATA-PLANE-SCALING.md)), SLO/error-budget alerting and chaos schedules ([docs/SLO.md](docs/SLO.md)), gated canary + rollback ([docs/PROGRESSIVE-DELIVERY.md](docs/PROGRESSIVE-DELIVERY.md)), staged benchmark harness ([docs/BENCHMARK-HARNESS.md](docs/BENCHMARK-HARNESS.md)), cell architecture ([docs/CELL-ARCHITECTURE.md](docs/CELL-ARCHITECTURE.md)), active-passive multi-region DR ([docs/MULTI-REGION-DR.md](docs/MULTI-REGION-DR.md)), and honest evidence reporting ([docs/HYPERSCALE-VALIDATION-EVIDENCE.md](docs/HYPERSCALE-VALIDATION-EVIDENCE.md)). Runtime-only measurements require a live cluster and are marked `runtime-validation-required` until executed.
- Enterprise AI engineering standards ([docs/AI-ENGINEERING-STANDARDS.md](docs/AI-ENGINEERING-STANDARDS.md)), DevSecOps enterprise security validation (`pnpm verify:enterprise-security`), agent standards and skill-mirror drift gate (`pnpm verify:agent-standards`), and hot-reload dev / immutable staging Docker overlays (`docker-compose.dev.yml`, `docker-compose.staging.yml`) available.

### Environment-Dependent / Sandbox Implementations

- **Mobile-wallet sandbox redirects**: `JazzCashProviderAdapter` and `EasyPaisaProviderAdapter` in `payment-service` currently generate sandbox checkout URLs rather than calling live bank/telco settlement APIs (while the COD collection/remittance and reconciliation ledger is durably persisted in PostgreSQL `payment_db`).
- **Live E2E & DB integration tests**: Full browser E2E (`@repo/e2e`) and Postgres/Kafka integration suites require running backing services via Docker Desktop.

---

## AI-Friendly Navigation & Documentation Index

If you are an AI coding assistant or a developer exploring a specific area, start with the root rules and load only the relevant scope:

- **Detailed Overview & Visual Showcase**: [docs/PROJECT-OVERVIEW-AND-SHOWCASE.md](docs/PROJECT-OVERVIEW-AND-SHOWCASE.md) (Storefront tour, 15 high-concurrency resilience patterns, full monorepo tree, K8s & Chaos Mesh guide)
- **Agent Rules & Skills**: [AGENTS.md](AGENTS.md) (source of truth), [CLAUDE.md](CLAUDE.md), [.github/copilot-instructions.md](.github/copilot-instructions.md), [.cursor/rules/](.cursor/rules), [.agents/skills/](.agents/skills)
- **Architecture, Scalability & Audit Index**: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/SCALABILITY-ROADMAP.md](docs/SCALABILITY-ROADMAP.md), [docs/CODEBASE-CONTEXT-INDEX.md](docs/CODEBASE-CONTEXT-INDEX.md), [docs/ARCHITECTURE-FINDINGS-REPORT.md](docs/ARCHITECTURE-FINDINGS-REPORT.md), [docs/ARCHITECTURE-AUDIT-LEDGER.md](docs/ARCHITECTURE-AUDIT-LEDGER.md), [docs/API.md](docs/API.md), [docs/EVENT-DRIVEN-ARCHITECTURE.md](docs/EVENT-DRIVEN-ARCHITECTURE.md), [docs/DEPENDENCIES.md](docs/DEPENDENCIES.md)
- **Development & Testing**: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), [docs/CONVENTIONS.md](docs/CONVENTIONS.md), [docs/TESTING.md](docs/TESTING.md), [docs/CI-CD.md](docs/CI-CD.md)
- **Containers, Cloud & Operations**: [docs/DOCKER.md](docs/DOCKER.md), [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), [infrastructure/kubernetes/README.md](infrastructure/kubernetes/README.md)
- **Hyperscale & Reliability (M1–M6)**: [docs/DATA-PLANE-SCALING.md](docs/DATA-PLANE-SCALING.md), [docs/SLO.md](docs/SLO.md), [docs/PROGRESSIVE-DELIVERY.md](docs/PROGRESSIVE-DELIVERY.md), [docs/BENCHMARK-HARNESS.md](docs/BENCHMARK-HARNESS.md), [docs/CELL-ARCHITECTURE.md](docs/CELL-ARCHITECTURE.md), [docs/MULTI-REGION-DR.md](docs/MULTI-REGION-DR.md), [docs/HYPERSCALE-VALIDATION-EVIDENCE.md](docs/HYPERSCALE-VALIDATION-EVIDENCE.md), [docs/runbooks/INDEX.md](docs/runbooks/INDEX.md)
- **Security & ML**: [docs/SECURITY.md](docs/SECURITY.md), [docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md](docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md), [docs/MLOPS-ARCHITECTURE-AND-RUNBOOKS.md](docs/MLOPS-ARCHITECTURE-AND-RUNBOOKS.md), [docs/AI-ENGINEERING-STANDARDS.md](docs/AI-ENGINEERING-STANDARDS.md)
- **Engineering Standards**: [docs/DEVOPS-SQA-STANDARDS.md](docs/DEVOPS-SQA-STANDARDS.md), [docs/AI-ENGINEERING-STANDARDS.md](docs/AI-ENGINEERING-STANDARDS.md), [docs/AI-EVALUATION-FRAMEWORK.md](docs/AI-EVALUATION-FRAMEWORK.md)
- **Design Plans**: [docs/plans/README.md](docs/plans/README.md)

---

## Contributing & License

Contributions are welcome—please read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before opening a pull request. Licensed under the [MIT License](LICENSE).
