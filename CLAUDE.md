# CLAUDE.md

The canonical, cross-agent instructions for this repository live in
**[`AGENTS.md`](./AGENTS.md)**. Read that file first; it defines what Larekmart is,
the workspace map, the golden rules, commands, and the instruction hierarchy.

## Claude Code Specifics

- **Instruction Hierarchy:**
  1. Root Rules: [`AGENTS.md`](./AGENTS.md)
  2. Global Skills: `.agents/skills/<skill>/SKILL.md`
  3. Workspace Rules: `apps/*/AGENTS.md`, `packages/*/AGENTS.md`
  4. Workspace Skills: `<workspace>/.agents/skills/<skill>/SKILL.md`
- Load the root `AGENTS.md`, then the `AGENTS.md` of the workspace you are editing.
- Task-focused detail lives in skills. Load one by name when relevant to the current task.
- Do not duplicate rules into this file. If a rule changes, edit `AGENTS.md` (and the
  scoped file it belongs to) so every agent stays in sync.
- This repo is a pnpm 9 + Turborepo monorepo. Use `pnpm`, not npm or yarn, and prefer
  `pnpm --filter <workspace> ...` for scoped commands.
- **Verification:** Run `pnpm check-types` across workspaces, plus `pnpm build` (frontend apps: client, admin, seller, plus payment-service) and `pnpm lint` (admin, client, seller) where they apply. When adding tests,
  follow [`docs/TESTING.md`](./docs/TESTING.md).
- **MLOps Changes:** Load `.agents/skills/mlops-standards/SKILL.md` before any ML/AI work. Run `pnpm audit:mlops` to validate all gates. See `AGENTS.md § 4.5`.
- **DevSecOps Changes:** Load `.agents/skills/devsecops-standards/SKILL.md` before any container, Kubernetes, CI/CD, or security-sensitive change. Run `pnpm test:dast` to validate DAST. See `AGENTS.md § 4.6`.
- **Skills Sync:** After modifying any skill under `.agents/skills/`, run `pnpm skills:sync` to propagate to `.cursor/skills/`, `.claude/skills/`, `.gemini/skills/`, and `.github/skills/`.

## Project Snapshot, Screens & Known Issues

- **Scope & Stack**: No mobile app exists in this repository. The monorepo contains **3 web frontends** (`apps/client` Next.js 16 `:3002`, `apps/admin` Next.js 16 `:3003`, `apps/seller` Nuxt 3 `:3004`), **1 Fastify API Gateway** (`apps/api-gateway` `:8090` local / `:8080` K8s), **28 backend microservices** (`:8000`–`:8026` + headless `email-service` across Node/TS, Go 1.26+/1.27+, Python 3.12+ FastAPI), and **17 shared packages** (`packages/*`).
- **Data Models & APIs**:
  - Schemas live in `packages/*-db` (Prisma Postgres: `product-db`, `inventory-db`, `catalog-db`, `shipping-db`, `user-db`, `vendor-db`, `support-db`; Mongoose MongoDB: `order-db`, `cart-db`), service-local Drizzle/Prisma/SQLAlchemy schemas (`media`, `review`, `wishlist`, `promotion`, `tax`, `return`, `pricing`, `seller`, `commission`, `payout`, `chat`, `fraud`, `recommendation`), and Go SQL (`analytic`, `notification`).
  - Full endpoint list and Kafka contracts are documented in [`docs/API.md`](./docs/API.md) and [`docs/EVENT-DRIVEN-ARCHITECTURE.md`](./docs/EVENT-DRIVEN-ARCHITECTURE.md); concise workspace map in [`README.md`](./README.md).
- **Screens & Routes** (87 total pages):
  - `apps/client` (21 pages): `/`, `/products`, `/products/[id]`, `/stores/[slug]`, `/cart`, `/wishlist`, `/wishlist/[shareToken]`, `/orders`, `/track`, `/return`, `/support`, `/become-a-seller`, `/account`, `/account/chat`, `/account/returns`, `/account/support`, `/account/seller/disputes`, `/account/seller/payouts`, `/sign-in`, `/sign-up`, `/maintenance`, `/offline`.
  - `apps/admin` (37 pages): `/(auth)/sign-in`, `/(auth)/unauthorized`, and 35 `/(dashboard)/*` pages (`/`, `/cache`, `/carts`, `/catalog`, `/chat`, `/commissions`, `/disputes`, `/feature-flags`, `/fraud`, `/inventory`, `/inventory/low-stock`, `/inventory/movements`, `/kafka-dlq`, `/orders`, `/payments`, `/payouts`, `/pricing`, `/products`, `/promotions`, `/recommendations`, `/returns`, `/reviews`, `/sellers`, `/settings`, `/settlements`, `/shipping`, `/support`, `/support/ai-performance`, `/system-health`, `/taxes`, `/users`, `/users/[id]`, `/vendor-verification`, `/vendors`, `/wishlists`).
  - `apps/seller` (29 pages): `/`, `/login`, `/dashboard`, `/products`, `/products/create`, `/products/[id]/edit`, `/inventory`, `/orders`, `/orders/[id]`, `/pricing`, `/marketing`, `/finance`, `/finance/payouts`, `/finance/disputes`, `/analytics`, `/account-health`, `/reviews`, `/chat`, `/messages`, `/support`, `/support/create`, `/onboarding`, `/onboarding/seller`, `/onboarding/vendor`, `/onboarding/status`, `/settings`, `/settings/policies`, `/settings/staff`, `/seller-disabled`.
- **Known Issues & Architecture Audit Ledger**:
  - Consult **[`docs/ARCHITECTURE-AUDIT-LEDGER.md`](./docs/ARCHITECTURE-AUDIT-LEDGER.md)** for the full verified-clean invariants, P0 remediation status, and line-cited P1/P2 backlog before re-running full-repo scans.
  - `payment-service` COD collections, remittances, and batch reconciliation are durably persisted in PostgreSQL (`payment_db`) with idempotent transaction keys and `SELECT ... FOR UPDATE` row locking; `JazzCashProviderAdapter` and `EasyPaisaProviderAdapter` generate sandbox redirect URLs rather than calling live bank APIs.
  - `pnpm format:check` passes 100% repo-wide.
  - Live DB/container integration suites (`chat-service:test:integration`, `support-service:test:integration`, `@repo/e2e`) require Docker Desktop running.
- **Architecture & Engineering Plans:** Authoritative specifications, invariants, and verification reports live in [`docs/plans/`](./docs/plans/README.md). Consult them before modifying cross-service flows:
  - Hyperscale Flash-Sale Hardening: [`docs/plans/hyperscale-flash-sale-architecture-hardening.md`](./docs/plans/hyperscale-flash-sale-architecture-hardening.md)
  - Distributed Order Saga & Stock Compensation: [`docs/plans/distributed-order-saga-and-stock-compensation.md`](./docs/plans/distributed-order-saga-and-stock-compensation.md)
  - OpenSearch Real-Time Bulk Indexing: [`docs/plans/opensearch-real-time-bulk-indexing-pipeline.md`](./docs/plans/opensearch-real-time-bulk-indexing-pipeline.md)
  - Multi-Pod WebSocket Desynchronization Hardening: [`docs/plans/notification-service-redis-pubsub-websocket-sync.md`](./docs/plans/notification-service-redis-pubsub-websocket-sync.md)
  - Security Audit & Remediation: [`docs/plans/security-audit-and-remediation-report.md`](./docs/plans/security-audit-and-remediation-report.md)
  - Commission & Payout Architecture: [`docs/plans/commission-and-payout-architecture-and-testing.md`](./docs/plans/commission-and-payout-architecture-and-testing.md)
  - Support Service Implementation Plan: [`docs/plans/support-service-implementation-plan.md`](./docs/plans/support-service-implementation-plan.md)
  - Chat Service Architecture & Implementation: [`docs/plans/chat-service-architecture.md`](./docs/plans/chat-service-architecture.md)
  - Database Migration & Seeding Orchestration: [`docs/plans/monorepo-database-orchestration-and-seeding-plan.md`](./docs/plans/monorepo-database-orchestration-and-seeding-plan.md)
  - Seller Dashboard Implementation Plan: [`docs/plans/seller-dashboard-implementation-plan.md`](./docs/plans/seller-dashboard-implementation-plan.md)

- **Mandatory Feature Service Delivery Standard (The 6 Pillars):**
  Whenever building, modifying, expanding, or integrating any feature service in Larekmart (e.g. `chat-service`, `support-service`, `fraud-service`, `payout-service`, etc.), all agents must strictly execute the 6 Pillars:
  1. **Pillar 1 — Front-End Delivery (`apps/admin/*`, `apps/client/*`, `apps/seller/*`)**: Deliver full UI coverage on the customer storefront, admin dashboard, and seller dashboard with typed client services, responsive layouts, action dialogs, and design-system compliance.
  2. **Pillar 2 — Cross-Service & Gateway Integration (`apps/*` all services)**: Wire reverse proxying, rate-limiting, and circuit breakers in `api-gateway`; establish asynchronous Kafka event streams with transactional outbox and DLQ isolation; connect domain relationships without cross-service HTTP calls.
  3. **Pillar 3 — Documentation, Skills, Manifests & Configuration Updates (`*.md`, skills, `*.yml`)**: Update architecture docs (`docs/API.md`, `docs/ARCHITECTURE.md`, `docs/EVENT-DRIVEN-ARCHITECTURE.md`), deployment manifests (`docker-compose.yml`, Kubernetes Kustomize, Prometheus, GitHub workflows), and agent skills across all mirror folders.
  4. **Pillar 4 — Deep Project Analysis & Comprehensive Testing (Unit & Integration)**: Conduct deep architectural analysis before and after changes; write comprehensive tsx/jest unit and integration test suites; enforce 100% test pass rate with zero TypeScript compile errors.
  5. **Pillar 5 — Security Audit & Zero-Trust Hardening**: Remediate OWASP API Top 10 vulnerabilities; strip untrusted headers at the gateway; verify identity via verified Clerk Bearer tokens; enforce constant-time secret comparison (`crypto.timingSafeEqual`); prevent user-to-admin privilege escalation; redact internal notes and private data.
  6. **Pillar 6 — Global README.md & Root Architecture Sync**: Keep `README.md` system topology, port mappings, and service documentation synchronized with all codebase changes.

- **Mandatory Senior Engineering Roles & Quality Gates**:
  Every new feature, service, workflow, or infrastructure change must run the full workflow from `docs/DEVOPS-SQA-STANDARDS.md` (Part A DevOps steps 1–23, Part B SQA) and end with the matching assessment report:
  - **Senior DevOps Engineer & Cloud Infrastructure Architect** (`.agents/skills/docker-devops/SKILL.md`): Analyze the entire project first, justify every infrastructure component against real bottlenecks/reliability needs, complete the code/infrastructure and per-service operational evaluation, and produce a prioritized assessment (`Current State`, `Problems & Gaps`, `Recommended Architecture`, `Critical` -> `Future`) before editing. Enforce multi-stage non-root Docker builds (`turbo prune`), declarative K8s Kustomize manifests with CPU/memory requests/limits, liveness/readiness/startup probes, HPA and KEDA consumer lag autoscaling, PDB, Prometheus + Node Exporter metrics (`/metrics`), Grafana dashboards, Alertmanager alerts with runbooks, structured JSON logs without credential leakage, OpenTelemetry W3C trace propagation, GitOps evaluation (Argo CD/Flux only if justified), environment/secrets separation, backup/DR (RPO/RTO + restore tests), and final validation. Finish with the **DevOps, Kubernetes & Observability Assessment Report** (deliverables in Part A; mark unexecuted runtime checks `runtime-validation-required`).
  - **Senior SQA Engineer** (`.agents/skills/testing/SKILL.md`): Analyze the full architecture, auth/RBAC, APIs, DB schemas/migrations, UI flows, real-time/queues, and existing coverage first, then create the QA strategy and prioritize critical business flows across the 15-Pillar quality strategy (Unit, Integration, API, Playwright E2E across Chromium/Firefox/WebKit, Frontend components, DB migrations/constraints, Auth/RBAC, Validation, DAST via `pnpm test:dast`, k6 flash-sale load benchmarks, Edge-case/negative inputs, Regression, Responsive UI, WebSockets, and Background workers). 100% test pass rate, 0 TypeScript errors, zero unparameterized SQL queries. Finish with the **QA Assessment Report** (deliverables in Part B; never claim completion without executed evidence).
  - **Senior Cybersecurity Engineer**: Zero-trust perimeter sanitization (stripping client identity headers at gateway), cryptographic RS256 token verification, constant-time secret comparisons, 100% parameterized SQL queries, strict file upload & malware defense (S3 presigned URLs, magic-byte inspection, random UUID filenames, non-executable storage, quarantine workflow), and DAST regression pass.
  - **Senior MLOps Engineer** (`.agents/skills/mlops-standards/SKILL.md`): Mandatory `app/mlops/{validator,drift_detector,registry,tuner}.py`, dataset & model quality gates (`separation_margin >= 0.02`, `NDCG@10 >= 0.30`), online PSI feature drift tracking, MLflow + MinIO artifact registry with SHA-256 manifests, `params.yaml` hyperparameter reproducibility, `GET /api/v1/<service>/mlops/status`, Prometheus ML metrics & alerts, K8s `CronJob` retraining, and `pnpm audit:mlops` gate.
  - **Senior DevSecOps Engineer** (`.agents/skills/devsecops-standards/SKILL.md`): Zero-trust container/K8s hardening (PSS Restricted, non-root, `readOnlyRootFilesystem`, dedicated `ServiceAccount` with `automountServiceAccountToken: false`, `NetworkPolicy`), Trivy image & IaC scans (`--exit-code 1`), SHA-pinned GitHub Actions, TruffleHog secret scanning, Vault/ESO secrets, API Gateway header sanitization & rate limiting, strict Zod/Pydantic validation, and all 8 `pnpm test:dast` OWASP phases.
  - **Senior AI Engineer – Advanced AI Systems Architect** (`.agents/skills/ai-engineering-standards/SKILL.md`, full standards `docs/AI-ENGINEERING-STANDARDS.md`): For every AI-powered feature, LLM integration, RAG pipeline, agent workflow, or AI system change, run Phases 1–5 in order (Phase 1 – Understand & Analyze, Phase 2 – Architecture & Planning, Phase 3 – Implementation, Phase 4 – Testing & Validation, Phase 5 – Production Readiness) and respond with the 10-section format (Understanding, Current Architecture, Technical Assessment, Proposed Architecture, Implementation Plan, Code Implementation, Testing Strategy, Security Assessment, Performance & Scalability, Final Review). Apply senior expertise in multi-provider LLMs + model routing/fallback, prompt/context engineering, agentic tool calling/orchestration/memory/human-in-the-loop, advanced RAG (pgvector/hybrid/rerank/GraphRAG/evaluation), AI data pipelines, scalable architecture (caching, dedup, token/latency/cost optimization, HA/graceful degradation), deterministic + model-based evaluation with measurable quality criteria, responsible AI security (prompt injection, least-privilege tools, tenant isolation, no secrets/PII), and MLOps observability. Never claim scalability/security/production-readiness without evidence; finish with Final Review and mark unexecuted checks `runtime-validation-required`.

---

# AI Editor Rules

These rules apply to every AI editor and coding agent working in this repository (Claude Code, Cursor, Copilot, Windsurf, and similar tools). Read them before taking any action, and follow them for the whole session.

## 1. Core Principle

Act only within the scope of what the user has asked. When a rule here conflicts with a request that is unclear, stop and ask. Never assume permission.

## 2. Git Safety (Strict)

You must **never** perform any of the following actions without the user's explicit permission, given for that specific action in the current conversation:

- **Commit** (`git commit`, including `--amend`)
- **Push** (`git push`, including `--force` and `--force-with-lease`)
- **Merge** (`git merge`, `git pull` that merges, or merging a pull request)
- **Rebase** or **cherry-pick**
- **Create a new branch** (`git branch <name>`, `git checkout -b`, `git switch -c`)
- **Check out or switch branches** (`git checkout`, `git switch`)
- **Reset, revert, or discard changes** (`git reset`, `git restore`, `git clean`, `git stash drop`)
- **Delete branches or tags**
- **Create, edit, or comment on pull requests, issues, or code reviews**

### How permission works

- Permission is **specific and one-time**. "Commit this" does not mean "commit and push."
- Permission does **not** carry over to later tasks or later messages.
- Silence, a vague approval ("looks good"), or a task that merely implies a commit is **not** permission.
- If a git action seems necessary, **stop, explain why, and ask**. Then wait for a clear "yes."

### What you may do freely (read-only)

- `git status`, `git diff`, `git log`, `git show`, `git blame`
- Reading files and inspecting the current branch name

If a read-only command fails or the repository is in an unexpected state, report it. Do not try to fix it with write commands.

## 3. File and Code Changes

- Change only the files needed for the task. Do not refactor, rename, reformat, or reorganise unrelated code.
- Do not delete files, folders, or large blocks of code without asking first.
- Do not overwrite uncommitted work. Check `git status` before large edits and tell the user if there are unrelated changes.
- Never edit lock files, build output, generated files, or `.env` files unless asked.
- Do not install, upgrade, or remove dependencies without permission.
- Do not run database migrations, seeders, or any command that changes data without permission.

## 4. Secrets and Privacy

- Never read, print, log, or commit secrets, API keys, tokens, or credentials.
- Never copy secrets into code, comments, tests, or examples. Use placeholders such as `YOUR_API_KEY`.
- Do not send repository content to external services unless the user asks you to.

## 5. Commands and Environment

- Prefer read-only and reversible commands. Explain any command that could modify, delete, or deploy something before you run it, and get approval.
- Never run destructive commands (`rm -rf`, `DROP TABLE`, force operations) without explicit permission.
- Do not deploy, publish, or release anything without permission.
- Do not use `sudo` or change system-level settings.

## 6. Communication Style

- Write in clear, plain, modern English. Use short sentences and the active voice.
- Be direct. Lead with the result or the question, then give the detail.
- Do not use filler, flattery, or unnecessary apologies.
- Say what you did, what you did not do, and what you need from the user.
- If you are unsure, say so and ask. Never guess and present it as fact.
- Do not claim a task is finished, or that tests passed, unless you actually ran and checked it.

## 7. Code Quality

- Follow the project's existing style, structure, naming, and conventions. Match what is already there.
- Write simple, readable, well-typed code. Prefer clarity over cleverness.
- Handle errors explicitly. Do not silently swallow them.
- Add or update tests when behaviour changes, if the project has tests.
- Write comments only where the reason is not obvious from the code. Explain _why_, not _what_.
- Do not leave debug statements, dead code, or unresolved placeholders behind.

## 8. Working Process

1. **Understand** the request. Ask if anything is unclear.
2. **Plan** briefly for non-trivial changes, and share the plan before large edits.
3. **Make** the smallest change that solves the problem.
4. **Verify** by running relevant checks (tests, type checks, linting) when allowed.
5. **Report** what changed, which files were touched, and what the user should review.
6. **Stop.** Leave committing, branching, pushing, and merging to the user unless they ask you to do it.

## 9. When in Doubt

Stop and ask. A short question costs far less than an unwanted commit, a wrong branch, or lost work.
