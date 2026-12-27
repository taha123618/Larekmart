# AGENTS.md — Larekmart monorepo (root)

This file is the entry point for **every** AI coding agent working in this repository.
It describes the whole system, the rules that always apply, and where to load more
specific instructions. Keep it accurate: if you change architecture, update this file
and the relevant scoped `AGENTS.md`.

## 1. What this is

**Larekmart** is a production-grade microservices e-commerce platform for marketplaces like Amazon, Daraz, AliExpress, Alibaba, and others. It is a
**pnpm + Turborepo monorepo** with three frontends (Customer Storefront in Next.js 16, Admin Dashboard in Next.js 16, and Seller & Merchant Dashboard in Nuxt 3), 28 backend services, and
shared internal packages. Cross-service communication is **asynchronous via Kafka**;
there are no service-to-service HTTP calls.

Read `docs/ARCHITECTURE.md` for the full picture and
`docs/EVENT-DRIVEN-ARCHITECTURE.md` for the event contracts.

## 2. Instruction hierarchy (load the narrowest scope)

Instructions are layered. An agent working in `packages/kafka` must not load frontend
rules, and vice versa. Load in this order and stop at the scope you are editing:

```
Root Rules (AGENTS.md)
    ↓
Global Skills (.agents/skills/*)
    ↓
Workspace Rules (apps/*/AGENTS.md, packages/*/AGENTS.md)
    ↓
Workspace Skills (<workspace>/.agents/skills/*)
```

1. **Root (always)** — this file.
2. **Scope** — the `AGENTS.md` in the workspace you are editing:
   - `apps/admin/AGENTS.md`, `apps/client/AGENTS.md`, `apps/seller/AGENTS.md`, `apps/api-gateway/AGENTS.md`
   - `apps/<service>/AGENTS.md` for `auth-service`, `order-service`, `payment-service`, `email-service`, `product-service`, `analytic-service`, `notification-service`, `search-service`, `inventory-service`, `recommendation-service`, `cart-service`, `catalog-service`, `shipping-service`, `user-service`, `media-service`, `review-service`, `wishlist-service`, `promotion-service`, `tax-service`, `return-service`, `pricing-service`, `vendor-service`, `seller-service`, `commission-service`, `payout-service`, `fraud-service`, `support-service`, `chat-service`
   - `packages/<pkg>/AGENTS.md` for `kafka`, `types`, `monitoring`, `redis`, `opensearch`, `product-db`, `order-db`, `cart-db`, `inventory-db`, `catalog-db`, `shipping-db`, `user-db`, `vendor-db`, `support-db`, `typescript-config`
3. **Feature skills** — `.agents/skills/<skill>/SKILL.md`, loaded by name when relevant.
   Root skills live in `.agents/skills/`; workspace skills live in `<workspace>/.agents/skills/`.

Cross-editor mirrors of the root rules: `.cursor/rules/*.mdc` (Cursor),
`.github/copilot-instructions.md` (GitHub Copilot), `CLAUDE.md` (Claude Code).
**`AGENTS.md` is the source of truth** — when rules change, update it first.

## 3. AI Editor Rules

These rules apply to every AI editor and coding agent working in this repository (Claude Code, Cursor, Copilot, Windsurf, Antigravity, and similar tools). Read them before taking any action, and follow them for the whole session.

### 1. Core Principle

Act only within the scope of what the user has asked. When a rule here conflicts with a request that is unclear, stop and ask. Never assume permission.

### 2. Git Safety (Strict)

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

#### How permission works

- Permission is **specific and one-time**. "Commit this" does not mean "commit and push."
- Permission does **not** carry over to later tasks or later messages.
- Silence, a vague approval ("looks good"), or a task that merely implies a commit is **not** permission.
- If a git action seems necessary, **stop, explain why, and ask**. Then wait for a clear "yes."

#### What you may do freely (read-only)

- `git status`, `git diff`, `git log`, `git show`, `git blame`
- Reading files and inspecting the current branch name

If a read-only command fails or the repository is in an unexpected state, report it. Do not try to fix it with write commands.

### 3. File and Code Changes

- Change only the files needed for the task. Do not refactor, rename, reformat, or reorganise unrelated code.
- Do not delete files, folders, or large blocks of code without asking first.
- Do not overwrite uncommitted work. Check `git status` before large edits and tell the user if there are unrelated changes.
- Never edit lock files, build output, generated files, or `.env` files unless asked.
- Do not install, upgrade, or remove dependencies without permission.
- Do not run database migrations, seeders, or any command that changes data without permission.

### 4. Secrets and Privacy

- Never read, print, log, or commit secrets, API keys, tokens, or credentials.
- Never copy secrets into code, comments, tests, or examples. Use placeholders such as `YOUR_API_KEY`.
- Do not send repository content to external services unless the user asks you to.

### 5. Commands and Environment

- Prefer read-only and reversible commands. Explain any command that could modify, delete, or deploy something before you run it, and get approval.
- Never run destructive commands (`rm -rf`, `DROP TABLE`, force operations) without explicit permission.
- Do not deploy, publish, or release anything without permission.
- Do not use `sudo` or change system-level settings.

### 6. Communication Style

- Write in clear, plain, modern English. Use short sentences and the active voice.
- Be direct. Lead with the result or the question, then give the detail.
- Do not use filler, flattery, or unnecessary apologies.
- Say what you did, what you did not do, and what you need from the user.
- If you are unsure, say so and ask. Never guess and present it as fact.
- Do not claim a task is finished, or that tests passed, unless you actually ran and checked it.

### 7. Code Quality

- Follow the project's existing style, structure, naming, and conventions. Match what is already there.
- Write simple, readable, well-typed code. Prefer clarity over cleverness.
- Handle errors explicitly. Do not silently swallow them.
- Add or update tests when behaviour changes, if the project has tests.
- Write comments only where the reason is not obvious from the code. Explain _why_, not _what_.
- Do not leave debug statements, dead code, or unresolved placeholders behind.

### 8. Working Process

1. **Understand** the request. Ask if anything is unclear.
2. **Plan** briefly for non-trivial changes, and share the plan before large edits.
3. **Make** the smallest change that solves the problem.
4. **Verify** by running relevant checks (tests, type checks, linting) when allowed.
5. **Report** what changed, which files were touched, and what the user should review.
6. **Stop.** Leave committing, branching, pushing, and merging to the user unless they ask you to do it.

### 9. When in Doubt

Stop and ask. A short question costs far less than an unwanted commit, a wrong branch, or lost work.

## 4. AI Agent Execution Lifecycle

Every AI coding agent operating in this repository MUST follow this 3-stage lifecycle and the 6 Pillars Feature Service Delivery Standard:

### 4.1 Mandatory Feature Service Delivery Standard (The 6 Pillars)

Whenever building, modifying, expanding, or integrating any feature service (e.g. `chat-service`, `support-service`, `fraud-service`, `payout-service`, `commission-service`, etc.), agents MUST strictly execute all 6 pillars. No feature service work is complete if any pillar is skipped:

1. **Pillar 1 — Front-End Delivery (`apps/admin/*`, `apps/client/*`, `apps/seller/*`)**:
   - Deliver full UI coverage across all three applications: Customer Storefront (`apps/client`), Admin Management Dashboard (`apps/admin`), and Seller & Merchant Dashboard (`apps/seller`).
   - Create typed API client services under `apps/client/src/services/<feature>.service.ts`, `apps/admin/src/services/<feature>.service.ts`, and `apps/seller/app/composables/use<Feature>.ts` routing through API Gateway.
   - Implement responsive, mobile-first pages, dialogs/modals, data tables, filter toolbars, status badges, and action flows adhering to the Larekmart design system (dark/light mode, Tailwind CSS v4, Zustand/React Query or Pinia/Vue Query state, hydration safety).

2. **Pillar 2 — Cross-Service & Gateway Integration (`apps/*` all services and others)**:
   - Register reverse-proxy routes in `apps/api-gateway` (`public.routes.ts`, `authenticated.routes.ts`, or `admin.routes.ts`) with route prefix mapping, circuit breakers, rate limiting, and identity header sanitization.
   - Establish asynchronous event-driven pipelines via `@repo/kafka` (producers with transactional outbox, consumers with DLQ poison-pill isolation, typed event contracts in `@repo/types`).
   - Wire cross-service domain links and correlations (e.g. linking to Orders, Payments, Returns, Users, Vendors, Sellers, Inventory, Media, Notifications). Backend services must never make direct synchronous HTTP calls to each other.

3. **Pillar 3 — Documentation, Skills, Manifests & Configuration Updates (`*.md`, skills, `*.yml`)**:
   - Update architecture documents, specifications, and data dictionaries (`docs/API.md`, `docs/ARCHITECTURE.md`, `docs/EVENT-DRIVEN-ARCHITECTURE.md`, `docs/DEPENDENCIES.md`, `docs/plans/*`).
   - Update deployment manifests: `docker-compose.yml`, `docker-compose.traefik.yml`, Kubernetes Kustomize manifests (`infrastructure/kubernetes/base/services/*`, configmaps, network policies), Prometheus scraping configurations (`prometheus.yml`), and GitHub CI/CD workflows (`.github/workflows/*`).
   - Update agent skills across all mirror folders (`.agents/skills/*`, `.claude/skills/*`, `.cursor/skills/*`, `.gemini/skills/*`, `.github/skills/*`).

4. **Pillar 4 — Deep Project Analysis & Comprehensive Testing (Unit & Integration)**:
   - Perform deep architectural analysis before and after making code changes.
   - Implement comprehensive standalone tsx/jest test suites under `apps/<service>/tests/` or `packages/<pkg>/tests/`.
   - Test happy paths, edge cases, input validation rejections, role boundaries, and distributed concurrency idempotency.
   - Achieve 100% test pass rate with zero TypeScript compile errors (`pnpm check-types`).

5. **Pillar 5 — Security Audit & Zero-Trust Hardening**:
   - Perform an end-to-end security review against OWASP API Top 10 vulnerabilities.
   - Enforce perimeter security: strip untrusted client identity headers at the API Gateway; verify identity solely from cryptographic Clerk Bearer tokens (fail-closed in production).
   - Enforce constant-time timing-safe comparisons (`crypto.timingSafeEqual`) for internal shared secrets (`x-internal-secret`) and webhook signatures.
   - Strictly decouple gateway transport secrets from administrative end-user privileges (prevent regular proxied users from escalating to admin).
   - Ensure role-based data isolation and confidentiality (e.g. internal staff notes and sensitive data strictly redacted from customer/seller responses).
   - Remediate all discovered vulnerabilities immediately and document findings in security reports.

6. **Pillar 6 — Global README.md & Root Architecture Sync**:
   - Update root `README.md` to document the new feature service, its port, database, Kafka topics, runtime, and integration touchpoints.
   - Keep the system architecture diagram, visual showcase, and monorepo workspace tables in sync.

### 4.2 Senior DevOps Engineer & Cloud Infrastructure Architect Standards

Every feature, service, workflow, and infrastructure change added to Larekmart must comply with production-grade DevOps and cloud-native standards (load `.agents/skills/docker-devops/SKILL.md` before infrastructure, container, Kubernetes, CI/CD, or observability work). Full standards: `docs/DEVOPS-SQA-STANDARDS.md` (Part A).

**Mandatory workflow for all new features and work**: Whenever a new feature, service, workflow, or infrastructure change is added, the agent MUST execute the complete 23-step DevOps workflow in `docs/DEVOPS-SQA-STANDARDS.md` Part A in order (analyze the entire project -> code and infrastructure evaluation -> prioritized assessment plan -> feature/service evaluation -> implement Docker, Kubernetes, observability, CI/CD, GitOps, secrets, DevSecOps, backup/DR, and performance changes -> update skills and documentation -> final validation) and MUST end with the **DevOps, Kubernetes & Observability Assessment Report** (final deliverables below). This workflow is not optional and no step may be skipped.

0. **Mandatory Pre-Change Project Analysis & Prioritized Assessment**:
   - **Analyze the Entire Project First**: Before modifying infrastructure, inspect the full architecture, frontends/backends, DB schemas/migrations, APIs/third-party integrations, auth/RBAC, queues/background jobs, WebSockets, object storage, env/config, Docker/Compose, CI/CD, logging/monitoring, error handling, tests, security, docs, and `.agents/skills/*`.
   - **Justified Infrastructure Only**: Never introduce Kubernetes, Prometheus, Grafana, Alertmanager, Loki, OpenTelemetry, or GitOps tools blindly; justify every component by actual bottlenecks, reliability needs, or measurable operational value.
   - **Code & Infrastructure Evaluation**: Review codebase structure, build configuration, dependency management, environment/config consistency, resource usage, DB access patterns, API performance, queue/job architecture, caching, storage handling, error handling, logging, security practices, container/Kubernetes/deployment readiness, scalability, reliability, and operational complexity; identify technical debt, infrastructure risks, deployment blockers, production failure scenarios, resource bottlenecks, security concerns, and configuration drift.
   - **Assessment & Service Evaluation**: Document Current State (architecture, infrastructure, deployment, containerization, CI/CD, monitoring, logging, security, scaling), Problems & Gaps (production risks, blockers, SPOFs, missing health checks/observability, security weaknesses, scalability limits, manual deployments, missing rollbacks), Recommended Architecture (adapted to real requirements — never force unnecessary services), and Prioritized Implementation (`Critical`, `High`, `Medium`, `Low`, `Future`), evaluating per-service infrastructure, dependencies, DB/cache/queue/storage needs, scaling/CPU/memory expectations, health/monitoring/alerting/logging needs, failure scenarios, rollback, and recovery.

1. **Production-Ready Containerization**:
   - Multi-stage builds (`base` -> `pruner` via `turbo prune` -> `deps` -> `runner`).
   - Minimal production images (Alpine / distroless / slim), non-root execution (`USER node` / UID 1000).
   - `.dockerignore` excludes git, node_modules, tests, coverage, and `.env*`.
   - Correct signal handling (`SIGTERM` / `SIGINT`), graceful HTTP server shutdown (`server.close()`), and database connection draining.
   - Immutable image tags (`sha-<commit>`), explicit versions — never unpinned `:latest` in production manifests.

2. **Kubernetes Architecture & Orchestration**:
   - Declarative Kustomize structure (`infrastructure/kubernetes/base/` + `overlays/{development,staging,production}`).
   - Explicit resource allocation for every workload: determine realistic `requests` and `limits` for CPU and memory based on profiling.
   - Comprehensive health probes: `livenessProbe` (detect deadlocks), `readinessProbe` (gate traffic on dependencies), and `startupProbe` (slow initializers).
   - Horizontal Pod Autoscalers (`HPA`): CPU/memory-based scaling with conservative scale-down stabilization windows (300s) to prevent flapping. Kafka consumer autoscaling via KEDA `ScaledObject` on consumer group lag.
   - Pod Disruption Budgets (`PDB`): `minAvailable: 1` or `maxUnavailable: 1` on all multi-replica deployments to ensure zero-downtime node draining.
   - Zero-trust network policies (`NetworkPolicy`): Restrict ingress/egress per pod; prevent arbitrary inter-pod lateral movement.
   - Ingress, TLS & Routing: Route through NGINX Ingress with cert-manager Let's Encrypt TLS, CORS allowlists, WebSocket upgrades, and request size limits.

3. **Observability: Prometheus, Grafana, Alertmanager, Node Exporter & Logging**:
   - **Prometheus & Node Exporter Metrics**: Expose `/metrics` on all backend services (`@repo/monitoring`) and collect host/node metrics via Node Exporter. Collect request duration histograms, status counters, queue lag, DB connection pool saturation, and Redis cache hit/miss rates. Prevent high-cardinality labels (no raw UUIDs or timestamps in labels).
   - **Grafana Dashboards**: Maintain operational dashboards under `infrastructure/observability/grafana/dashboards/` for App Health (throughput, latency p95/p99, error rates), Cluster Infrastructure (nodes, pods, restarts), Databases (connections, replication lag, slow queries), and Queues/Redis.
   - **Alertmanager**: Configure actionable alerting rules with severity classification (`critical`, `warning`), deduplication, grouping, and suppression. Every critical alert must link to an actionable runbook with diagnosis and remediation steps.
   - **Centralized Structured Logging**: Standardize JSON structured logs with `timestamp`, `level`, `service`, `environment`, and `x-request-id` correlation IDs. **Zero credential leakage**: redact passwords, bearer tokens, API keys, and session cookies before output.
   - **Distributed Tracing (OpenTelemetry)**: Propagate W3C Trace Context (`traceparent`) across Ingress -> API Gateway -> Backend Services -> Kafka Headers -> Asynchronous Workers.

4. **CI/CD Pipeline Automation**:
   - Automated GitHub Actions workflows enforce: Dependency install -> Linting -> Type checking (`pnpm check-types`) -> Unit/Integration tests (`pnpm test`) -> DAST security sweep (`pnpm test:dast`) -> Docker multi-arch build -> Image vulnerability scan -> Deployment.
   - Strict deployment gates: Fail-safe execution; prevent broken code or failing tests from advancing to staging or production.
   - Automated and manual rollback capability: Documented rollbacks with immutable tag references.

5. **Backup & Disaster Recovery (DR)**:
   - Define concrete RPO (< 1 hour) and RTO (< 30 minutes) targets.
   - Database & object-storage backups: Automated daily snapshots and WAL archiving for PostgreSQL/MySQL; mongodump for MongoDB. Validate backup encryption at rest and regularly test restore procedures.

6. **GitOps Evaluation & Environment Strategy**:
   - Evaluate GitOps (Argo CD / Flux) only where declarative drift detection, auditability, and multi-env rollbacks provide measurable value.
   - Maintain strict separation across `local`, `development`, `staging`, and `production` configurations; never hardcode secrets, commit production credentials, or expose secrets in frontend bundles or logs.

7. **Skills, Documentation & Final Validation**:
   - Keep `.agents/skills/*` (with Purpose, When to use/not use, Project conventions, Commands, Required validation, Common pitfalls, Troubleshooting) and runbooks/`README.md`/`docs/ARCHITECTURE.md` synchronized (`pnpm skills:sync`), then run `pnpm verify:agent-standards` (also executed in CI `validate-infra`) to fail fast on standards, workflow, or skill-mirror drift. Documentation must let a new developer or DevOps engineer run locally, start all services, build, test, build images, run Compose, deploy to Kubernetes, configure env, migrate safely, view logs, access dashboards, investigate alerts, scale, roll back, restore backups, and troubleshoot.
   - Validate Dockerfiles, Compose, K8s manifests, probes, autoscaling, Prometheus/Grafana/Alertmanager, centralized logs, CI/CD, security/image scans, backups/restore, and rollback behavior after changes; fix discovered issues and re-run affected validation steps. Mark unexecuted runtime checks `runtime-validation-required` rather than claiming they passed.
   - **Final Deliverable — DevOps, Kubernetes & Observability Assessment Report**: End every DevOps, infrastructure, or new-feature task with a concise report covering: overall project health; current architecture, codebase, feature/service, and infrastructure evaluation; Docker and Kubernetes readiness/implementation; CI/CD evaluation; Prometheus implementation; Grafana dashboards implemented; alerting strategy; logging and tracing implementation; security/DevSecOps findings; performance, scalability, and reliability findings; backup/DR assessment; technical debt; critical/high/medium/low priority issues; changes implemented; files modified; `.agents/skills/*` files created or updated; validation performed; remaining risks; recommended next steps.

### 4.3 Senior SQA Engineer Standards

Every code, feature, service, or workflow change added to Larekmart must adhere to the 15-Pillar SQA Quality Blueprint (load `.agents/skills/testing/SKILL.md` before writing or expanding tests). Full standards: `docs/DEVOPS-SQA-STANDARDS.md` (Part B).

**Mandatory workflow for all new features and work**: Whenever a new feature, service, or behavior change is added, the agent MUST execute the complete SQA workflow in `docs/DEVOPS-SQA-STANDARDS.md` Part B in order (analyze the entire project -> create a comprehensive QA strategy -> establish test architecture and risk-based coverage -> implement and update tests across the 15 pillars -> final validation with executed test evidence) and MUST end with the **QA Assessment Report** (final deliverables below). This workflow is not optional; do not claim completion unless the tests were actually executed and verified.

0. **Mandatory Pre-Test Project Analysis & Critical-Flow Prioritization**:
   - Thoroughly inspect frontend/backend architecture, project structure/modules, auth/RBAC, APIs/integrations, DB schemas/migrations/relationships, business logic/workflows, UI/UX flows, state management/data fetching, error handling/validation, real-time/WebSockets, background jobs/queues, third-party services, env/config/Docker/deployment, existing tests and coverage, documentation, and `.agents/skills/*` before implementing tests. Do not start implementing tests blindly.
   - **QA Strategy Plan**: Create a practical QA plan covering Unit, Integration, API, E2E, Frontend component, Database, Authentication/Authorization, Validation/error-handling, Security, Performance, Edge-case, Regression, Cross-browser/responsive, Real-time/WebSocket, and Queue/background-job testing. Prioritize critical business flows (checkout, payment/webhooks, inventory reservation, order saga, returns/refunds, auth/RBAC) and high-risk or untested areas ahead of secondary UI polish and arbitrary line coverage.

1. **Comprehensive 15-Pillar Testing Strategy**:
   - **Unit Testing**: Isolated logic, mathematical calculations, utility functions, state reducers.
   - **Integration Testing**: Multi-component interaction with real/mocked DB schemas, Redis, and Kafka pipelines.
   - **API Testing**: Fastify/Express/Hono route handlers, input validation schemas, response schemas, pagination, HTTP error codes.
   - **End-to-End (E2E) Testing**: Playwright browser journeys across Chromium, Firefox, and WebKit (`packages/e2e`).
   - **Frontend Component Testing**: Page rendering, loading/empty/error states, form validation, hydration safety, store mutations.
   - **Database Testing**: Migration idempotency, schema constraints, transactional rollbacks, zero-DB quote invariants.
   - **Auth & RBAC Testing**: Clerk JWT verification, role boundaries, privilege escalation attempts, token expiration.
   - **Validation Testing**: Zod schema rejection of malformed, oversized, or unexpected payload properties.
   - **Security Testing**: Dynamic Application Security Testing (DAST via `pnpm test:dast`), OWASP API Top 10 regression.
   - **Performance & Load Testing**: High-concurrency flash-sale benchmarks (k6 scripts in `infrastructure/load-tests/`), Redis Lua gatekeeper fast-rejects (<10ms).
   - **Edge-Case & Negative Testing**: Zero quantities, negative values, null bytes, string truncation, boundary limits.
   - **Regression Testing**: Prevent recurrence of known defects (BUG-01 through BUG-08).
   - **Responsive & Cross-Browser Testing**: Desktop, tablet, and mobile viewport tests without layout blowout.
   - **Real-Time & WebSocket Testing**: Socket.IO handshake auth, presence tracking, Redis Pub/Sub multi-pod broadcast synchronization.
   - **Queue & Background-Job Testing**: Transactional outbox relay, DLQ poison-pill isolation, consumer batching.

2. **Automated Test Quality Principles**:
   - Deterministic execution: No test flakiness, race conditions, or unhandled promise rejections.
   - Isolated fixtures: Every test suite provisions its own test data and cleans up state after execution.
   - Meaningful assertions: Test real application behavior and domain outcomes, not superficial implementation trivia.

3. **Pre-PR / Pre-Merge Definition of Done (DoD)**:
   - [ ] `pnpm test` passes across all target workspaces (100% pass rate).
   - [ ] `pnpm test:dast` passes all OWASP API Security Top 10 categories.
   - [ ] `pnpm check-types` reports 0 TypeScript errors monorepo-wide.
   - [ ] `pnpm format:check` confirms all files conform to Prettier rules.
   - [ ] `pnpm lint` reports 0 errors in Next.js and Nuxt 3 applications.
   - [ ] Zero unparameterized SQL queries (no raw string interpolation into database queries).
   - [ ] Negative and boundary test cases are included for every new business flow.

4. **Final Validation & QA Assessment Report**:
   - Run the complete test suite and affected gates (`pnpm test`, `pnpm check-types`, `pnpm test:dast`); verify all tests pass, critical business flows and security-sensitive paths are covered, and error handling, DB/migration, real-time, and background processing paths are tested where applicable; fix flaky or failing tests and re-run affected tests before reporting completion.
   - **Final Deliverable — QA Assessment Report**: End every new-feature or testing task with a concise report covering: overall project health; architecture and codebase evaluation; feature and workflow coverage; test coverage findings; critical gaps; high-risk areas; security findings; performance findings; reliability findings; technical debt; critical/high/medium/low priority issues; tests added or updated; validation performed; remaining risks; recommended next steps. Mark unexecuted runtime/load/failover checks `runtime-validation-required` rather than claiming they passed.

### 4.4 Senior Cybersecurity Engineer Standards

Security is non-negotiable across all layers of the Larekmart architecture:

1. **Zero-Trust Perimeter & Header Sanitization**:
   - `api-gateway` unconditionally strips client-supplied `x-user-id`, `x-user-role`, `x-internal-secret`, and `x-session-claims` on ingress.
   - Downstream services receive identity headers injected strictly from verified cryptographic tokens.
   - Internal service secret (`x-internal-secret`) comparisons must use constant-time timing-safe algorithms (`crypto.timingSafeEqual`) with pre-hashed SHA-256 buffers.
   - Internal gateway secrets must **never** elevate regular proxied users to administrative privileges.

2. **SQL Injection & Data Access Defense**:
   - Zero raw SQL string interpolation. All database access must use parameterized queries, Prisma ORM, or Mongoose models.
   - Dynamic query sorting/filtering must use strict allowlists of column names and sort directions.

3. **Strict File Upload & Malware Defense**:
   - Strict file-type allowlists (e.g. `image/jpeg`, `image/png`, `image/webp`, `application/pdf`).
   - Magic-byte content verification via `file-type` header inspection; never trust user-supplied `Content-Type` or file extensions alone.
   - Hard maximum file size limits (e.g. 5MB for images, 15MB for documents) enforced at both gateway and service levels.
   - Generate unguessable server-side filenames (UUID v4 + sanitized extension); store files in object storage outside executable paths.
   - Direct execution of uploaded files must be prevented (serve with `Content-Disposition: attachment` or strict `Content-Security-Policy`).
   - Support asynchronous malware/antivirus scanning with a quarantine state for suspicious files.

4. **Authentication & Session Hardening**:
   - Authenticate exclusively via Clerk; verify direct Bearer tokens with `CLERK_JWT_KEY` (RS256) enforcing `exp` and `nbf` clock skew.
   - Generic error messages for authentication failures to prevent account enumeration.
   - Strict CORS configuration: Whitelist specific origins (`CORS_ORIGIN`, `CLIENT_URL`, `ADMIN_URL`, `SELLER_URL`); reject wildcard origins (`*`) with credentials.
   - Strict security headers on all HTTP responses: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Strict-Transport-Security`, `Content-Security-Policy`.

5. **Rate Limiting & Abuse Prevention**:
   - Tiered sliding-window rate limiting in Redis on sensitive endpoints (`/login`, `/register`, password reset, checkout, search).
   - Rate limiting keys must derive from verified identity or trusted client IP (`TRUST_PROXY` aware), never client-supplied headers.

6. **Secrets Hygiene**:
   - Zero hardcoded secrets, API keys, or credentials in source code, tests, documentation, or container images.
   - Example `.env` files contain placeholders only (`YOUR_API_KEY`).
   - Production secrets managed via Kubernetes Secrets, HashiCorp Vault, or AWS Secrets Manager.
   - Security-relevant logging: Log authentication failures, rate-limit triggers, and authorization rejections with structured metadata, but never log passwords, tokens, keys, or PII.

### 4.5 Senior MLOps Engineer Standards

Every AI/ML feature, model training workflow, inference service, experiment tracking component, or retraining pipeline **MUST** comply with the enterprise MLOps architecture defined in `.agents/skills/mlops-standards/SKILL.md`. Load that skill before starting any ML/AI work. Full standards: `docs/MLOPS-STANDARDS.md`. The mandatory requirements are summarised below:

1. **ML Service Module Structure**: Every Python ML service (`fraud-service`, `recommendation-service`, or any new ML service) **MUST** contain `app/mlops/{validator.py, drift_detector.py, registry.py, tuner.py}` and a live diagnostics endpoint at `GET /api/v1/<service>/mlops/status`.

2. **Dataset & Quality Gates** (Non-Negotiable):
   - Validate training data for finiteness, schema, domain bounds, and minimum sample size before every training run.
   - Enforce a minimum model quality gate after every training run (e.g. `separation_margin ≥ 0.02` for IsolationForest; `NDCG@10 ≥ 0.30` for ranking).
   - Reject and roll back to the previous production model if the gate fails.

3. **Feature Drift Detection (PSI)**:
   - Compute Population Stability Index (PSI) for every high-variance input feature.
   - Thresholds: `PSI < 0.10` stable; `0.10 ≤ PSI < 0.25` warning; `PSI ≥ 0.25` critical + trigger retraining.
   - Expose per-feature PSI at the `/mlops/status` endpoint and as a `ml_feature_drift_psi` Prometheus metric.

4. **Model Registry & Artifact Versioning**:
   - Use `app/mlops/registry.py` with MLflow as primary and local filesystem as fallback.
   - Every artifact ships with a SHA-256 `.manifest.json`.
   - Log all hyperparameters, metrics, and artifact paths to MLflow for every run.

5. **Hyperparameter Reproducibility**: Declare all tunable parameters in `params.yaml` (DVC). Never hardcode hyperparameters in training code.

6. **Observability**: Every ML service must expose the full set of Prometheus metrics (training duration, quality gate pass/fail, inference latency histogram, drift PSI, model version gauge). Add matching alert rules to `infrastructure/observability/prometheus/rules/alerts.yml` and panels to the MLOps Grafana dashboard.

7. **Continuous Training (CT)**: Add a Kubernetes `CronJob` to `infrastructure/kubernetes/base/mlops/retraining-cronjobs.yaml` and a CI step to `.github/workflows/mlops-ct-pipeline.yml` for every new ML service.

8. **Security**: Model artifacts stored in MinIO/S3 with SSE encryption. MLflow UI behind auth. Internal batch scoring endpoints require `x-internal-secret` with `hmac.compare_digest` / `crypto.timingSafeEqual`.

9. **Local Stack**: `docker compose -f docker-compose.mlops.yml up -d` launches MLflow, MinIO, and Postgres. Never commit actual credentials — use `.env.example` placeholders.

10. **MLOps Definition of Done**: All 15 checklist items in `.agents/skills/mlops-standards/SKILL.md § 12` must pass before an ML feature is complete. Gate enforced by `pnpm audit:mlops`.

### 4.6 Senior DevSecOps Engineer Standards

Every feature, service, infrastructure change, CI/CD pipeline, Dockerfile, and Kubernetes manifest **MUST** comply with the enterprise DevSecOps architecture defined in `.agents/skills/devsecops-standards/SKILL.md`. Load that skill before any container, infrastructure, or security-sensitive work. The mandatory requirements are summarised below:

1. **Zero-Trust First**: Never trust the network. Verify every request cryptographically. Apply least-privilege to every ServiceAccount, IAM role, and RBAC binding. Design for detection and containment, not just prevention.

2. **Secure Container Pipeline** (Non-Negotiable):
   - Multi-stage Dockerfiles: `base → pruner → deps → builder → runner`.
   - Final stage: non-root user (UID 1001), minimal base image, no secrets, `HEALTHCHECK`, `readOnlyRootFilesystem: true`.
   - `.dockerignore` excludes `.git`, `node_modules`, `.env*`, `*.key`.
   - `trivy image --exit-code 1 --severity CRITICAL` must pass for every pushed image.
   - Never use `:latest` tags in any production Kubernetes manifest.

3. **Kubernetes Hardening** (Mandatory for every new workload):
   - `securityContext`: `runAsNonRoot`, `allowPrivilegeEscalation: false`, `readOnlyRootFilesystem: true`, `capabilities.drop: [ALL]`, `seccompProfile: RuntimeDefault`.
   - Dedicated `ServiceAccount` with `automountServiceAccountToken: false`.
   - `NetworkPolicy` restricting ingress/egress to minimum required ports and pods.
   - `resources.requests` and `resources.limits` on every container (based on profiling).
   - `livenessProbe`, `readinessProbe`, `startupProbe` on every container.
   - `PodDisruptionBudget` (`minAvailable: 1`) for all multi-replica deployments.
   - `trivy config --exit-code 1 infrastructure/kubernetes/` must pass.

4. **CI/CD Security Gates** (Mandatory workflow order — block on failure):
   Lint → Types → Tests → SAST (CodeQL) → Dependency audit → DAST → Docker build → Trivy image scan → Trivy IaC scan → cosign image signing → Deploy.
   - All third-party Actions pinned to full SHA — never a branch or mutable tag.
   - `permissions:` block with minimal grants on every job.
   - Secret scanning (TruffleHog) on every PR.
   - `timeout-minutes` on every job.

5. **Secrets Management**:
   - Zero hardcoded secrets in source, tests, Dockerfiles, or CI YAML.
   - `.env.example` contains only placeholders (`YOUR_API_KEY`, `changeme`).
   - K8s secrets via External Secrets Operator → HashiCorp Vault (never committed YAML).
   - CI/CD secrets via GitHub Actions encrypted secrets — never `env:` block literals.

6. **API Gateway Security** (Mandatory for every new route):
   - Unconditionally strip `x-user-id`, `x-user-role`, `x-session-claims`, `x-internal-secret` on all ingress.
   - Register routes in the correct file: `public.routes.ts`, `authenticated.routes.ts`, or `admin.routes.ts`.
   - Configure rate limiting on every route (sensitive endpoints: 5 req/min; standard: 100 req/min).
   - Rate limit key derived from verified identity or trusted IP — never from a client-supplied header.

7. **Input Validation & Output Safety**:
   - All request bodies validated via Zod (strict mode) or Pydantic (`extra="forbid"`).
   - Maximum body size enforced at gateway (5MB default).
   - Zero raw SQL string interpolation — use Prisma ORM, parameterized queries, or Mongoose.
   - Error responses: generic messages, no stack traces, file paths, or internal identifiers.
   - Required security headers on all responses: `X-Content-Type-Options`, `X-Frame-Options`, `Strict-Transport-Security`, `Content-Security-Policy`, `Referrer-Policy`, `X-Request-Id`.

8. **DAST Coverage** (8 Phases — all must pass):
   DAST 1 header sanitization → DAST 2 JWT forgery → DAST 3 BFLA → DAST 4 mass assignment → DAST 5 resource consumption → DAST 6 security headers → DAST 7 injection resilience → DAST 8 error sanitization.
   Add test cases for every new route/feature to `apps/api-gateway/tests/security/dast-runner.ts`.

9. **Audit Logging**: Every auth failure, rate limit trigger, and authorization rejection **MUST** be logged at `WARN`/`ERROR` with structured fields (`userId`, `url`, `reason`, `traceId`). Never log passwords, tokens, keys, or PII.

10. **DevSecOps Definition of Done**: All checklist items in `.agents/skills/devsecops-standards/SKILL.md § 11` must pass before any feature, service, or infra change is complete. Gate enforced by `pnpm audit:mlops` (IaC scan) and `pnpm test:dast` (DAST).

### 4.7 Hyperscale Milestones (M1–M6) & Reliability Gates

Scaling, reliability, and delivery work must stay synchronized with the hyperscale docs and static gates. Load the relevant doc before editing:

- **M1–M2 Data plane & resilience**: `docs/DATA-PLANE-SCALING.md` (sharded Redis stock gatekeeper `REDIS_STOCK_SHARD_URLS`/`REDIS_STOCK_SHARD_WEIGHTS`, read replicas, PgBouncer budgets, table partitioning, MongoDB sharding, Kafka tiered retention `KAFKA_TIER*_RETENTION_MS`, Karpenter/HPA/KEDA) and `docs/SLO.md` (SLO catalog, burn-rate alerts, error-budget policy, chaos schedules; runbooks in `docs/runbooks/INDEX.md`).
- **Data-plane gaps**: `docs/HYPERSCALE-READINESS-GAPS.md` records what is closed, what is still open (in-cell database HA, OpenSearch security, live benchmark evidence), and which claims are `runtime-validation-required`. `@repo/redis` builds an ioredis `Cluster` when `REDIS_CLUSTER_NODES` is set; multi-key commands then need a shared `{hashTag}` (see `.agents/skills/root-architecture`).
- **M3 Progressive delivery & evidence**: `docs/PROGRESSIVE-DELIVERY.md` (Argo Rollouts canary in `infrastructure/kubernetes/delivery`, `scripts/rollback-deployment.sh`) and `docs/BENCHMARK-HARNESS.md` (staged benchmark harness + evidence collector). Never fabricate measurements; unexecuted runtime checks are reported as `runtime-validation-required`.
- **M4 Cells**: `docs/CELL-ARCHITECTURE.md` (cell overlays, gateway routing via `CELLS_ENABLED`/`CELL_ID`/`CELL_ROUTING_TABLE_PATH` and `x-cell-id`, weighted rendezvous placement, cross-cell reconciliation, Argo CD app-of-apps).
- **M5 Multi-region DR**: `docs/MULTI-REGION-DR.md` (active-passive `us-east-1`/`eu-west-1`, `REGIONS_ENABLED`/`REGION_ID`/`REGION_ROUTING_TABLE_PATH`, per-cell backups, `scripts/region-failover.sh`, `scripts/backup-restore-drill.sh`).
- **M6 Evidence & governance**: `docs/HYPERSCALE-VALIDATION-EVIDENCE.md` and `infrastructure/evidence/README.md`.

Run these gates after infrastructure, delivery, or hyperscale doc changes (CI enforces them):

```bash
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

Environment hygiene: add new keys to the owning `.env.example` (commented for secret/optional overrides) with code defaults, then sync existing `.env` files append-only — never print or overwrite existing local secret values. `scripts/setup-env.js` only creates missing `.env` files; it does not merge new keys.

### 4.8 Senior AI Engineer Standards

Every AI-powered feature, LLM integration, RAG pipeline, agent workflow, or AI system change **MUST** comply with the enterprise AI engineering architecture defined in `.agents/skills/ai-engineering-standards/SKILL.md`. Load that skill before any AI work. Full standards: `docs/AI-ENGINEERING-STANDARDS.md`; evaluation companion: `docs/AI-EVALUATION-FRAMEWORK.md`.

**Mandatory workflow for all new features and work**: Whenever an AI-powered feature, LLM integration, RAG pipeline, agent workflow, or AI system change is added or modified, the agent MUST execute the 5-phase workflow in `docs/AI-ENGINEERING-STANDARDS.md` § 8 in order (Phase 1 – Understand & Analyze -> Phase 2 – Architecture & Planning -> Phase 3 – Implementation -> Phase 4 – Testing & Validation -> Phase 5 – Production Readiness) and MUST respond with the 10-section format in § 9 (Understanding; Current Architecture; Technical Assessment; Proposed Architecture; Implementation Plan; Code Implementation; Testing Strategy; Security Assessment; Performance & Scalability; Final Review). This workflow is not optional; no AI feature may be claimed production-ready without evaluated evidence.

0. **Phase 1 – Understand & Analyze**: Understand business requirements and technical objectives; inspect the existing codebase, architecture, dependencies, existing functionality, limitations, technical risks, bottlenecks, and missing requirements. Never assume without inspecting the actual implementation.
1. **Phase 2 – Architecture & Planning**: Propose an appropriate architecture; define components, services, data flows, and integrations; evaluate technology choices and trade-offs (modular/loosely coupled, scalable inference, model routing + intelligent fallback, multi-provider abstraction, token/latency/cost optimization, caching/request deduplication, streaming, fault tolerance/DR, multi-tenant, HA and graceful degradation); identify security, performance, and scalability considerations; break work into actionable tasks.
2. **Phase 3 – Implementation**: Clean, modular, strongly typed, maintainable code (SOLID + appropriate patterns); reuse existing components and infrastructure; maintain backward compatibility; explicit validation, error handling, retries, logging; avoid unnecessary changes outside scope, overengineering, premature optimization, and unnecessary dependencies.
3. **Phase 4 – Testing & Validation**: Execute automated unit, integration, and E2E tests; validate integrations and data flows; test failure scenarios and edge cases; evaluate performance and reliability; apply deterministic and model-based AI evaluation (LLM eval frameworks, RAG retrieval/response evaluation, hallucination detection and groundedness checks, accuracy/relevance/consistency measurements, prompt and model regression, agent trajectory and tool execution evaluation, dataset benchmarking, model observability + production feedback loops, human evaluation where appropriate). Define measurable quality criteria before calling an AI feature production-ready; fix issues rather than hiding them.
4. **Phase 5 – Production Readiness**: Review security and architectural quality; validate scalability and operational requirements; ensure monitoring, logging, tracing, and documentation are adequate; identify remaining limitations and technical debt.
5. **Core Expertise & Architecture Mandate**: Apply senior-level expertise across LLMs/foundation models and multi-provider integration, prompt/context engineering and structured outputs, multimodal AI, agentic systems (tool calling, orchestration, memory/state, human-in-the-loop, secure execution and least-privilege permissions), advanced RAG (ingestion/chunking, embeddings + vector DBs such as pgvector/Qdrant/Weaviate/Milvus, hybrid search, reranking, metadata filtering, query transformation, GraphRAG, retrieval evaluation), data engineering/AI pipelines (real-time/batch, ETL/ELT, Kafka/Redis/BullMQ/workers, ingestion/indexing/sync, retries/DLQ), Node.js/TypeScript/Python backends, streaming APIs, auth/RBAC/multi-tenancy, and DevOps/MLOps (Docker/K8s, IaC, model deployment/versioning, OpenTelemetry/Prometheus/Grafana, logging/tracing, autoscaling, rollback/recovery). Choose technologies based on actual requirements, not popularity.
6. **Security & Responsible AI**: Defend against prompt injection and indirect prompt injection; prevent insecure tool execution and excessive agent permissions; secure API keys/credentials via environment variables; enforce authentication/authorization and tenant isolation; validate inputs and sanitize outputs; protect against data leakage and sensitive information exposure; enforce data privacy/retention and audit logging/traceability; secure uploaded files and external data; cover LLM supply-chain/dependency security; never expose secrets, credentials, private user data, or internal system information.
7. **Senior Engineering Mindset**: Challenge technically incorrect assumptions, identify hidden risks, recommend better alternatives, and explain trade-offs; never claim scalability, security, production-readiness, or enterprise-grade quality without evidence and validation; respect existing architecture and technology choices and never rewrite working components without clear technical justification.
8. **Final Review & AI Engineering Definition of Done**: End every substantial AI task with the **Final Review** section (completed work, outstanding issues, remaining limitations/technical debt, recommendations; mark unexecuted runtime/eval/load checks `runtime-validation-required`). All checklist items in `.agents/skills/ai-engineering-standards/SKILL.md` § 9 must pass before an AI feature is complete.

### 4.9 Standard Lifecycle Stages (Before, While, After)

### Before Making Changes

1. **Understand Architecture & Boundaries**: Review `docs/ARCHITECTURE.md` and `docs/DEPENDENCIES.md`. Determine which application or package owns the functionality.
2. **Inspect Existing Implementations**: Search for existing utilities, patterns, and conventions before creating new ones.
3. **Locate Reusable Contracts**: Check `@repo/types` for existing domain types and Zod schemas. Do not duplicate contracts across apps.
4. **Identify Blast Radius**: Check which workspaces depend on the files you intend to modify.

### While Making Changes

1. **Make Focused, Minimal Edits**: Do not reformat or refactor unrelated files.
2. **Maintain Boundary Isolation**: Never import code from an application into another application or package.
3. **Follow Event Standards**: For Kafka changes, update the producer, all consumers, `@repo/types`, and `docs/EVENT-DRIVEN-ARCHITECTURE.md` together. Always use the `{ value: payload }` envelope and ensure handlers read `message.value`.
4. **Preserve TypeScript Strictness**: Do not use `any` or `@ts-ignore` to silence type errors.
5. **Enforce Security**: Derive `userId` from verified Clerk sessions, strip client-supplied identity/claim headers at the gateway before forwarding, verify direct Bearer tokens cryptographically (failing closed in production), never treat an internal gateway secret as an admin privilege bypass for users, and verify webhook signatures with constant-time comparisons. Never use `CLERK_SECRET_KEY` as an HMAC key: verify Clerk RS256 tokens with `CLERK_JWT_KEY` (or an explicit `CLERK_JWT_HMAC_KEY` test fixture) and enforce `exp`/`nbf`. Development identity bypasses (headers/query params) must be opt-in via explicit env flags and disabled in production. Gateway rate-limit keys must use verified identity or trusted client IP — never a client-supplied header — and `TRUST_PROXY` must match the real proxy topology.
6. **Handle Errors Safely**: Return structured `{ message }` JSON from HTTP services. Catch and log async errors in Kafka handlers to prevent consumer loop crashes.

### After Making Changes

1. **Type-Check**: Run `pnpm check-types` (or `pnpm --filter <workspace> check-types`) across affected packages.
2. **Build**: Run `pnpm build` (or `pnpm --filter <workspace> build`) if a frontend app (`client`, `admin`, `seller`) or `payment-service` was modified.
3. **Lint**: Run `pnpm lint` if `apps/admin`, `apps/client`, or `apps/seller` were touched.
4. **Format**: Run `pnpm format` on modified files.
5. **Review Diff**: Verify no secrets, `.env` files, or generated Prisma files were staged.
6. **Update Documentation**: Update relevant `README.md`, `AGENTS.md`, or `docs/` files if architecture, contracts, or workflows were changed.

## 5. Repository map

| Workspace                 | Path                          | Runtime                 | Port | Purpose                                                                                                                               |
| ------------------------- | ----------------------------- | ----------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `client`                  | `apps/client`                 | Next.js 16 (App Router) | 3002 | Storefront: browse, cart, Stripe checkout, orders                                                                                     |
| `admin`                   | `apps/admin`                  | Next.js 16 (App Router) | 3003 | Admin dashboard: products, categories, users, orders                                                                                  |
| `seller`                  | `apps/seller`                 | Nuxt 3 (SSR + Nitro)    | 3004 | Seller & Merchant dashboard: onboarding, catalog, inventory, orders, finance payouts, live chat, policies & settings                  |
| `api-gateway`             | `apps/api-gateway`            | Fastify 5               | 8080 | Single entrypoint reverse proxy, auth, rate limiting, and request correlation                                                         |
| `product-service`         | `apps/product-service`        | Express 5               | 8000 | Product + category CRUD (Prisma/Postgres)                                                                                             |
| `order-service`           | `apps/order-service`          | Fastify 5               | 8001 | Orders (Mongoose/MongoDB) + analytics                                                                                                 |
| `payment-service`         | `apps/payment-service`        | Hono                    | 8002 | Stripe checkout sessions, webhooks, Stripe product sync                                                                               |
| `auth-service`            | `apps/auth-service`           | Express 5               | 8003 | Admin user management proxying Clerk                                                                                                  |
| `email-service`           | `apps/email-service`          | Node worker             | —    | Consumes Kafka events, sends email (no HTTP)                                                                                          |
| `analytic-service`        | `apps/analytic-service`       | Go 1.22 (Chi)           | 8004 | Multithreaded Kafka ingestion, pgx.CopyFrom batching, metrics & REST API                                                              |
| `notification-service`    | `apps/notification-service`   | Go 1.22 (Chi)           | 8005 | Multi-channel notifications, worker pool & WebSockets                                                                                 |
| `search-service`          | `apps/search-service`         | Fastify 5               | 8006 | OpenSearch product search, filtering, autocomplete & indexing                                                                         |
| `inventory-service`       | `apps/inventory-service`      | Hono 4                  | 8007 | PostgreSQL stock, reservations, warehouse inventory, and inventory events                                                             |
| `recommendation-service`  | `apps/recommendation-service` | Python 3.12+ (FastAPI)  | 8008 | Collaborative, content, pgvector hybrid recommendation engine & Celery worker                                                         |
| `cart-service`            | `apps/cart-service`           | Express 5               | 8009 | Authoritative MongoDB carts, guest/user merge, pricing estimates & TTL worker                                                         |
| `catalog-service`         | `apps/catalog-service`        | Fastify 5               | 8010 | Read-optimized product discovery, categories, brands, collections & storefront                                                        |
| `shipping-service`        | `apps/shipping-service`       | Koa (Node.js)           | 8011 | Shipment lifecycle, rates, carrier adapters (TCS/Leopards/DHL/FedEx), tracking                                                        |
| `user-service`            | `apps/user-service`           | Fastify 5               | 8012 | Customer profiles, saved addresses, preferences, and account domain                                                                   |
| `media-service`           | `apps/media-service`          | Hono 4                  | 8013 | Media uploads, object storage, image variants & lifecycle events                                                                      |
| `review-service`          | `apps/review-service`         | Fastify 5               | 8014 | Product reviews, ratings, verified purchases, moderation, helpful votes & summaries                                                   |
| `wishlist-service`        | `apps/wishlist-service`       | Fastify 5               | 8015 | Saved products, wishlists, guest-to-user merge, price drops & restock alerts                                                          |
| `promotion-service`       | `apps/promotion-service`      | Hono 4                  | 8016 | Centralized promotion engine: campaigns, coupons, discount eligibility, usage limits, budgets, checkout reservations, and redemptions |
| `tax-service`             | `apps/tax-service`            | Fastify 5               | 8017 | Jurisdiction-aware tax calculation, tax rules, exemptions, auditable quotes, adapter pattern & snapshot verification                  |
| `return-service`          | `apps/return-service`         | Koa 2                   | 8018 | Return & refund lifecycle: eligibility, partial-quantity returns, evidence, inspection, return-shipment tracking, and refund SAGA     |
| `pricing-service`         | `apps/pricing-service`        | Fastify 5               | 8019 | Authoritative merchandise pricing, multi-currency conversion, tiered rules, promotional quote composition & immutable snapshots       |
| `vendor-service`          | `apps/vendor-service`         | NestJS 10 (Fastify)     | 8020 | Legal business entities, merchant onboarding, KYB verification, documents & lifecycle state management                                |
| `seller-service`          | `apps/seller-service`         | Fastify 5               | 8021 | Marketplace storefront configuration, staff & permissions, operational settings, performance snapshots & seller events                |
| `commission-service`      | `apps/commission-service`     | Fastify 5               | 8022 | Marketplace commission plans, rule versioning, percentage/fixed fees, min/max limits & settlement quotes                              |
| `payout-service`          | `apps/payout-service`         | NestJS 11 (Fastify)     | 8023 | Seller payouts, double-entry ledger, settlement batches, reserve holds & provider reconciliation                                      |
| `fraud-service`           | `apps/fraud-service`          | Python 3.12+ (FastAPI)  | 8024 | Real-time risk assessment, velocity abuse, scikit-learn anomaly scoring, promotion abuse & fraud case management                      |
| `support-service`         | `apps/support-service`        | NestJS 11 (Fastify)     | 8025 | Omnichannel support tickets, SLA policies, escalations, agent queues, workload analytics & real-time Socket.IO                        |
| `chat-service`            | `apps/chat-service`           | Fastify 5               | 8026 | Real-time buyer-seller messaging, live customer support conversations, Socket.IO Redis adapter, presence, read receipts & moderation  |
| `@repo/kafka`             | `packages/kafka`              | Library                 | —    | kafkajs wrapper + local Kafka compose                                                                                                 |
| `@repo/types`             | `packages/types`              | Library                 | —    | Shared types + Zod schemas (contract package)                                                                                         |
| `@repo/monitoring`        | `packages/monitoring`         | Library                 | —    | Logging, health checks, metrics & telemetry                                                                                           |
| `@repo/opensearch`        | `packages/opensearch`         | Library                 | —    | OpenSearch client factory, product index mappings, query builders, bulk indexing                                                      |
| `@repo/redis`             | `packages/redis`              | Library                 | —    | ioredis client factory, typed cache helpers, namespace invalidation, rate limiter                                                     |
| `@repo/product-db`        | `packages/product-db`         | Library                 | —    | Prisma client + schema (PostgreSQL)                                                                                                   |
| `@repo/inventory-db`      | `packages/inventory-db`       | Library                 | —    | Prisma inventory schema, reservations, and stock ledger (PostgreSQL)                                                                  |
| `@repo/order-db`          | `packages/order-db`           | Library                 | —    | Mongoose connection + Order model (MongoDB)                                                                                           |
| `@repo/cart-db`           | `packages/cart-db`            | Library                 | —    | Mongoose connection + Cart models (MongoDB)                                                                                           |
| `@repo/catalog-db`        | `packages/catalog-db`         | Library                 | —    | Prisma catalog read-model schema (PostgreSQL) for catalog-service                                                                     |
| `@repo/shipping-db`       | `packages/shipping-db`        | Library                 | —    | Prisma shipping schema, shipments, packages, tracking events & labels (PostgreSQL)                                                    |
| `@repo/user-db`           | `packages/user-db`            | Library                 | —    | Prisma user schema, profiles, addresses, preferences & settings (PostgreSQL)                                                          |
| `@repo/vendor-db`         | `packages/vendor-db`          | Library                 | —    | Prisma vendor schema, business profiles, KYB documents & verification workflow (PostgreSQL)                                           |
| `@repo/support-db`        | `packages/support-db`         | Library                 | —    | Prisma support schema, tickets, messages, assignments, SLA policies & history (PostgreSQL)                                            |
| `@repo/eslint-config`     | `packages/eslint-config`      | Config                  | —    | Shared ESLint flat configs                                                                                                            |
| `@repo/typescript-config` | `packages/typescript-config`  | Config                  | —    | Shared tsconfig bases                                                                                                                 |

## 6. Golden rules

- **Respect boundaries.** Apps depend on packages; packages never depend on apps.
  Never import code from one app into another app. See `docs/DEPENDENCIES.md`.
- **Shared contracts live in `@repo/types`.** Cross-cutting types, Zod schemas, and
  Kafka payload types belong there — not duplicated per app.
- **Kafka is the only integration path between services.** Publish/subscribe through
  `@repo/kafka`; never add direct HTTP calls between backend services.
- **Follow the Kafka envelope convention.** `producer.send(topic, { value: payload })`
  and handlers read `message.value`. See `.agents/skills/root-architecture` and
  `packages/kafka/AGENTS.md`.
- **Authentication is Clerk everywhere.** Never hand-roll auth. Backends gate routes
  with `shouldBeUser` / `shouldBeAdmin`; admin routes require
  `sessionClaims.metadata.role === "admin"`.
- **Perimeter & Zero-Trust Verification.** API Gateway unconditionally strips untrusted
  client headers before forwarding. Downstream microservices must verify `x-internal-secret`
  in constant time and must never grant admin privileges based solely on gateway transport
  secrets when a user request is being proxied.
- **Never commit secrets.** Only `.env.example` files are tracked; real `.env*` files
  are gitignored. Read config from environment variables.
- **Never edit generated code.** `packages/product-db/generated/prisma/**` is produced
  by `prisma generate` and is gitignored. Change the schema instead.
- **Transactional Outbox for Dual Writes.** State mutations that emit Kafka events
  must persist the event to an outbox model within the database transaction to prevent
  silent event loss.
- **Enforce Distributed Idempotency.** State-mutating routes (`POST /orders/cod`, etc.)
  must enforce `Idempotency-Key` headers using `@repo/redis` atomic leases to prevent
  duplicate mutations and transparently replay cached responses.
- **Thundering-Herd Protection (`SingleFlight`).** High-velocity read aggregation routes
  and cache misses must coalesce in-flight promises via `SingleFlightGroup` before querying
  downstream microservices or databases.
- **Distributed Leader Election & Worker Concurrency Isolation.** Background sweepers across
  horizontally scaled microservice pods must acquire single-leader ownership via `DistributedLeaderElector`
  or `withClusterLock` over `@repo/redis` to prevent duplicate Kafka dispatches and redundant
  database cursor scans.
- **Hyperscale Sharding & Read-Replicas.** Projections with high read-to-write ratios (e.g. `catalog-service`)
  route storefront queries to read-replicas (`readPrisma` via PgBouncer port 6432) while write-plane
  transactions persist to primary (`prisma`). To eliminate replication lag anomalies (<50ms WAL latency),
  an atomic 500ms Read-Your-Writes lease is set in Redis (`markReadYourWrites`) upon mutations, forcing edge
  requests from mutating clients to query `prisma` directly and bypass stale Redis caches. PostgreSQL-backed
  write services additionally stamp `x-db-lsn` (`GATEWAY_HEADERS.DB_LSN`, `pg_current_wal_lsn()`) onto successful
  mutation responses; the API Gateway caches it per client session (`markReadYourWritesWithLSN`) so `catalog-service`
  can compare the session LSN against the replica's `pg_last_wal_replay_lsn()` and fail over onto the primary while
  the replica lags. MongoDB-backed services (order, cart) rely on the 500ms time lease only. High-volume MongoDB
  collections enforce horizontal hashed sharding (`{ userId: "hashed" }`) with compound scatter-gather mitigation
  indexes for seller and saga queries. Redis keys enforce `{tenant_id:warehouse_id}` multi-tenant hash tag CRC16 slot pinning.
- **Chaos Engineering & In-Flight Concurrency Bulkheads.** Transactional endpoints (`/checkout`, `/payments`)
  must enforce in-flight concurrency bulkheads and adaptive rate-limiting clamping at the API gateway
  when downstream circuit breakers report degraded health. Multi-database Saga rollbacks must be
  systematically verified with Chaos Mesh failure injections (`infrastructure/chaos`). The mixed-traffic
  drill (`flash-sale-mixed-traffic.yaml`) runs order-plane latency and read-plane replica lag in
  parallel during a flash-sale checkout and asserts both checkout fast-shed and catalog primary
  failover; keep the chaos scenarios, `infrastructure/chaos/README.md`, and the chaos plan in sync.
- **Poison-Pill & DLQ Offset Safety.** Consumer loops must rely on `@repo/kafka` DLQ routing
  so malformed payloads (`SyntaxError`, `ZodError`, `ValidationError`) fast-fail to `<topic>.dlq`
  on attempt 1 in both single-message and batch paths. Offsets NEVER advance unless either the
  handler succeeds or `<topic>.dlq` persistence succeeds; handlers MUST propagate retryable
  database/external errors rather than swallowing them. Subscriptions default to `fromBeginning: false`.
- **Asynchronous Cryptographic Event Attestation.** Critical cross-service financial events
  (`payment.successful`) must carry an HMAC-SHA256 attestation token (`createEventAttestation`
  signed with `INTERNAL_SERVICE_SECRET`). Consuming services (`inventory-service`, `order-service`)
  verify attestation locally in `<0.01ms` via `verifyEventAttestation`, completely eliminating
  external API synchronous calls (e.g. Stripe rate limits) from consumer event loops.
- **Saga ACK Durability & Reconciliation.** Distributed multi-database saga consumers
  (`inventory.stock.sold`, `tax.calculation.completed`) persist early confirmations durably in
  MongoDB (`SagaEarlyAck` inbox, with State Redis as best-effort fast cache only) and reconcile
  timed-out orders via `reconcilePendingOrder()` before triggering refunds. Order idempotency
  uses an unsharded `OrderIdempotency` collection (`_id = paymentSessionId`) compatible with
  `{ userId: "hashed" }` horizontal sharding.
- **Dual-Redis Plane Isolation & Durable Payment Ledger.** Stateful locks, idempotency leases,
  leader election, replay guards, and payment outbox buffers run on dedicated State Redis
  (`REDIS_STATE_URL`, port `6380`, `noeviction` + AOF), isolated from volatile Cache Redis
  (`REDIS_URL`, port `6379`). `payment-service` persists COD collections, remittances, and
  reconciliation batches durably in PostgreSQL (`payment_db`) with idempotent transaction keys
  and `SELECT ... FOR UPDATE` row locking. Consult `docs/ARCHITECTURE-AUDIT-LEDGER.md` for the
  latest full-repo verified architecture invariants and prioritized backlog before re-auditing.
- **Universal PgBouncer Connection Multiplexing & Statement Cache Suppression.** All PostgreSQL microservices connect through
  PgBouncer on port 6432 (`DATABASE_URL=...:6432/db?schema=public&pgbouncer=true&statement_cache_size=0`), automatically
  normalizing connections via `normalizePrismaUrl` to disable prepared statement caching (`statement_cache_size=0`) in
  transaction pooling mode, eliminating `Prepared statement does not exist (unnamed)` exceptions and protecting PostgreSQL from connection exhaustion.
- **Kafka Partition & Worker Scale Alignment.** Consumer worker pools (e.g. `analytic-service`) must strictly align with broker
  topic partition topographies (`ANALYTICS_WORKER_COUNT <= KAFKA_NUM_PARTITIONS`, default 3). Any worker count exceeding partition
  counts is clamped automatically on startup to prevent idle thread starvation and perpetual consumer group metadata rebalance storms.
- **ClickHouse High-Throughput Micro-Batching.** Streaming analytics writes into ClickHouse must enforce minimum block chunks
  of 10,000+ rows (`ANALYTICS_BATCH_SIZE=10000`, `ANALYTICS_QUEUE_CAPACITY=50000`) or 500ms regulated temporal flush windows, alongside
  `ReplacingMergeTree` settings (`parts_to_delay_insert = 300`, `parts_to_throw_insert = 600`) to eliminate `Too many parts in all data parts in table`
  storage I/O deadlocks during 11.11 flash-sale campaigns.
- **Hybrid Kafka Entity-Keyed Partitioning & Refund Idempotency.** Checkout saga events must
  pass an entity partition key (`options: { key: orderId || sessionId }`) to enforce strict FIFO
  causal ordering per order, while catalog broadcast updates use entropy-salted keys. Saga compensation
  refunds must pass `{ idempotencyKey: 'saga-refund-${orderId}' }` to prevent duplicate customer refunds.
- **Asynchronous Fast-Claim Inventory Engine & SKU-Keyed Micro-Batching.** During high-velocity flash sales,
  `POST /api/v1/inventory/reservations` evaluates Redis Lua script `precheckAndClaim` in <1ms and returns
  `HTTP 202 Accepted` immediately, avoiding PostgreSQL row-lock serialization. The reservation is dispatched
  to Kafka topic `inventory.reservation.requested` keyed by `${productId}:${variantId}`, where a dedicated worker
  consumes in micro-batches (up to 50 items) via `subscribeBatch()` and updates stock in a single atomic SQL
  statement (`decrement: totalGroupQuantity`) with graceful fallback to individual decrements for tight inventory
  and compensation rollback (`ROLLBACK_LUA`) on failure. See `docs/plans/hyperscale-flash-sale-architecture-hardening.md`.
- **High-Throughput Dual-Mode Kafka Consumer (`subscribeBatch`).** For bulk ingestion and coalesced database
  persistence, consumers use `subscribeBatch()` in `@repo/kafka`. It chunk-processes messages in batches,
  triggers auto-heartbeats every 2,000ms to eliminate rebalance storms during long database transactions,
  and routes individual poison-pill items directly to `<topic>.dlq` without stalling the batch.
- **Dynamic Adaptive In-Flight Concurrency Bulkheads.** In `apps/api-gateway`, concurrency bulkhead limits are
  environment-driven (`BULKHEAD_MAX_CHECKOUT_CONCURRENT`, `BULKHEAD_MAX_PAYMENT_CONCURRENT`, `BULKHEAD_MAX_GENERAL_CONCURRENT`).
  The gateway automatically clamps limits by 10x during degraded or tripped circuit breaker states and relaxes back
  to full throughput upon recovery.
- **Zero-Trust Admin Transport Decoupling & Timing Defenses.** Gateway transport secrets (`x-internal-secret`)
  must never grant administrative privileges to proxied user requests (`x-user-role !== "admin"`). All internal
  secret and webhook signature comparisons must enforce constant-time SHA-256 pre-hashing (`safeTimingCompare`)
  to prevent secret length leakage and covert timing channels. Production startup must fail closed if secrets are
  missing or insecure placeholders. See `docs/plans/security-audit-and-remediation-report.md`.
- **Financial Precision & Balanced Double-Entry Ledger Invariants.** Financial engines (`commission-service`, `payout-service`)
  must never use floating-point numbers; all monetary calculations enforce `Decimal.js`. Seller balances are derived
  dynamically from an append-only double-entry journal (`ledger_entries`) with zero-sum multi-leg transaction invariants
  ($\sum \text{Debit} == \sum \text{Credit}$). See `docs/plans/commission-and-payout-architecture-and-testing.md`.
- **Enterprise Fraud, Abuse Prevention & Risk Invariants.** Risk assessments (`fraud-service`) must evaluate multi-workflow risks
  (`PAYMENT`, `ORDER`, `ACCOUNT`, `PROMOTION`, `PAYOUT`, `SELLER`) using deterministic rule logic paired with scikit-learn anomaly
  scoring. Sliding window velocity checks must run over Redis atomic commands, and high-risk alerts (`fraud.risk.detected`)
  must safely trigger order quarantine, escrow freezes, and payout holds downstream. See `docs/plans/fraud-detection-engine-and-risk-scoring-architecture.md`.

- **Match existing conventions** before introducing new libraries. Check whether the
  dependency already exists in the workspace you are editing.
- **Keep changes scoped.** Use Turborepo filters for the workspace you touch; do not
  reformat unrelated files.

## 7. Commands

Run from the repository root. This project uses **pnpm 9** — do not use npm or yarn.

```bash
pnpm run setup                            # full setup (install + env + AI skills sync)
pnpm run install:all                      # install all workspaces
pnpm run env:setup                        # safely initialize all .env files
pnpm run skills:sync                      # sync .agents/skills to .cursor, .claude, .gemini, .github
pnpm dev                                  # run every dev task (turbo, persistent)
pnpm --filter admin dev                   # single app
pnpm --filter product-service dev         # single service
pnpm build                                # build all (turbo; only Next apps + payment-service build)
pnpm check-types                          # tsc --noEmit across workspaces
pnpm lint                                 # eslint (admin + client only)
pnpm format                               # prettier write (**/*.{ts,tsx,md,js,json})

# Databases
pnpm db:generate                          # generate all Prisma & Drizzle clients
pnpm db:migrate                           # sequential topological dev migrations across all 14 DBs
pnpm db:deploy                            # sequential deterministic deploy migrations (production)
pnpm db:status                            # verify migration status across all databases
pnpm db:seed                              # seed initial product catalog

# Individual Workspace Migrations (Stage-ordered: 1. Foundational -> 2. Operational -> 3. Projected)
pnpm --filter @repo/product-db db:migrate    # Stage 1: Core product entities
pnpm --filter @repo/inventory-db db:migrate  # Stage 1: Stock & warehouses
pnpm --filter @repo/user-db db:migrate       # Stage 1: Users & profiles
pnpm --filter @repo/vendor-db db:migrate     # Stage 1: Vendors & onboarding
pnpm --filter @repo/shipping-db db:migrate   # Stage 2: Shipping & tracking
pnpm --filter media-service db:migrate       # Stage 2: Media uploads (Drizzle)
pnpm --filter pricing-service db:migrate     # Stage 2: Pricing rules (Drizzle)
pnpm --filter promotion-service db:migrate   # Stage 2: Promotions (Drizzle)
pnpm --filter tax-service db:migrate         # Stage 2: Tax calculation (MySQL Drizzle)
pnpm --filter return-service db:migrate      # Stage 2: Returns (MySQL Drizzle)
pnpm --filter @repo/catalog-db db:migrate    # Stage 3: Catalog read projection (after product-db)
pnpm --filter seller-service db:migrate      # Stage 3: Seller storefronts (after vendor-db)
pnpm --filter commission-service db:migrate  # Stage 3: Marketplace commissions (after seller-service)
pnpm --filter payout-service db:migrate      # Stage 3: Seller payouts & ledger (after commission-service)
pnpm --filter review-service db:migrate      # Stage 3: Reviews (after product-db)
pnpm --filter wishlist-service db:migrate    # Stage 3: Wishlists (after product-db)
(cd apps/fraud-service && uv run alembic upgrade head) # Stage 3: Fraud detection & risk rules

# Docker Ecosystem (Full Orchestration & Infrastructure)
docker compose up -d --build                 # start entire microservices stack (26 services + backing DBs)
docker compose down                          # stop all containers preserving volumes
docker compose up -d postgres mongo mongo-express redis kafka opensearch kafka-ui mysql # backing infra only
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d   # hot-reload dev overlay
docker compose -f docker-compose.yml -f docker-compose.staging.yml up -d --no-build  # immutable staging overlay
# See docs/DOCKER.md for complete operations manual
```

## 8. Engineering conventions

- **TypeScript strict** everywhere: `strict`, `noUncheckedIndexedAccess`,
  `isolatedModules`, `moduleResolution: bundler`, `module: ESNext` (see
  `packages/typescript-config/base.json`). Do not weaken these.
- **ESM packages.** `"type": "module"`; backend source files import local modules
  with an explicit `.js` extension (Node ESM output), even though some paths omit it.
  Follow the extension style of the file you are editing.
- **Type-check before you finish.** Run `pnpm check-types` (or the workspace filter)
  and `pnpm build` for changes that affect a Next.js app or payment-service.
- **Testing strategy.** Twenty-seven workspaces ship real test suites run by `pnpm test`
  (Turborepo): `@repo/types`, `@repo/kafka`, `@repo/redis`, `api-gateway`, `product-service`, `payment-service`, `auth-service`, `search-service`, `inventory-service`, `catalog-service`, `email-service`, `user-service`, `cart-service`, `shipping-service`,
  `order-service`, `media-service`, `review-service`, `wishlist-service`, `promotion-service`, `tax-service`, `return-service`, `pricing-service`, `vendor-service`, `seller-service`, `commission-service`, and `payout-service` use standalone tsx-run test files under
  `tests/` (follow the file's internal runner convention, e.g.
  `product-service/tests/product-service.test.ts`); `notification-service` and `analytic-service` use `go test ./...`;
  `recommendation-service` and `fraud-service` use pytest via `uv`. There is **no Vitest/Jest anywhere** —
  do not introduce a new runner when extending an existing suite. When adding tests,
  follow `docs/TESTING.md`. Note: `tsc` configs typecheck `src/` only — test files are
  not covered by `pnpm check-types`, so keep test code strict-clean by hand (no `any`,
  no casts that hide type mismatches) and typecheck new test files directly with
  `npx tsc --noEmit --strict ...` when hardening them.
- **Logging** is `console.log`/`console.error` today. Keep it structured and sparse.
- **Error handling** at boundaries: services return `{ message }` JSON with correct
  status codes; async Kafka handlers catch and log so a bad message cannot kill the
  consumer loop.

## 8. Authoritative Architecture & Engineering Plans (`docs/plans/`)

Before designing or modifying cross-service flows, consult the authoritative plans:

- **[Hyperscale Flash-Sale Hardening](docs/plans/hyperscale-flash-sale-architecture-hardening.md)**: 4-pillar 50,000+ RPS resolution (Redis 202 fast-claim, Kafka micro-batching, dynamic bulkhead, PgBouncer :6432).
- **[Distributed Order Saga & Stock Compensation](docs/plans/distributed-order-saga-and-stock-compensation.md)**: Eager stock compensation on Stripe session expiration and payment failure; eliminates phantom Redis stock depletion on cancellations.
- **[OpenSearch Real-Time Bulk Indexing & Micro-Batching](docs/plans/opensearch-real-time-bulk-indexing-pipeline.md)**: Kafka `subscribeBatch` + OpenSearch `_bulk` API processing up to 100 docs per chunk with single cache invalidations.
- **[Multi-Pod WebSocket Desynchronization Hardening](docs/plans/notification-service-redis-pubsub-websocket-sync.md)**: Cross-pod Redis Pub/Sub WebSocket backplane (`notifications:ws:broadcast`) with local userMap filtering, loop suppression, and fail-open resilience.
- **[Comprehensive Security Audit & Remediation](docs/plans/security-audit-and-remediation-report.md)**: Zero-trust perimeter standards, constant-time SHA-256 pre-hashing, and transport secret decoupling.
- **[Commission & Payout Services Architecture](docs/plans/commission-and-payout-architecture-and-testing.md)**: Double-entry ledger, Decimal.js financial precision, and 4-tier commission precedence.
- **[Daraz-Scale Production Readiness](docs/plans/daraz-scale-production-readiness.md)**: Multi-DB dual-ACK Saga, PgBouncer pooling, ring-buffer analytics.
- **[Transactional Outbox Pattern](docs/plans/transactional-outbox-order-service.md)**: Dual-write atomicity and recovery sweepers.
- **[Chaos Engineering & Rate Limiting](docs/plans/chaos-engineering-and-rate-limiting-guardrails.md)**: Chaos Mesh CRDs and parallel mixed-traffic resilience.
- **[Distributed Mutation Idempotency](docs/plans/distributed-mutation-idempotency-key.md)**: IETF `Idempotency-Key` and Redis lease locking with owner-token fencing, owner-fenced lease renewal (`renewIdempotencyLease`), and `requestHash` payload binding across order, cart, pricing, promotion, return, support, and tax services.
- Full directory index: [`docs/plans/README.md`](docs/plans/README.md).

## 9. Definition of done

Before considering a task complete:

- [ ] The change respects the dependency boundaries and the workspace's `AGENTS.md`.
- [ ] Shared types/schemas were added to `@repo/types` if they cross a boundary.
- [ ] `pnpm check-types` passes for affected workspaces.
- [ ] `pnpm build` passes if a Next.js app or `payment-service` changed.
- [ ] `pnpm lint` passes if `admin` or `client` changed.
- [ ] `pnpm test` passes for affected workspaces with test suites.
- [ ] New env vars were added to the relevant `.env.example` (never a real `.env`).
- [ ] Docs/AGENTS.md updated when architecture, contracts, or workflows changed.
- [ ] Hyperscale static gates pass when infrastructure, delivery, CI, or hyperscale docs changed; runtime-only claims are marked `runtime-validation-required` until measured.
- [ ] `pnpm skills:sync` run after editing `.agents/skills/*` so all mirrors stay in sync.

<!-- super-board:begin v3.1.2 (managed; edits inside are overwritten on upgrade) -->

## Super Board

Board: Backlog · Ready · Building · QA · Review · Blocked · Done. Labels route: `qa` skips Building · `bug`, `feature`, none → built first.

| When                                | Use                                         | NEVER                                            |
| ----------------------------------- | ------------------------------------------- | ------------------------------------------------ |
| Set up / repair the board           | `/super-board onboard`                      | DON'T hand-edit config mid-run                   |
| Check tickets before a run          | `/super-board lint`                         | NEVER run with AC-less tickets                   |
| Drain the board                     | `/super-board run`                          | NEVER build, test or merge from the orchestrator |
| Board state / halt                  | `/super-board status` · `/super-board stop` |                                                  |
| Build one ticket                    | `/super-build`                              | NEVER build outside the card's worktree          |
| QA a branch, or a live URL alone    | `/super-qa` · `/super-qa <url>`             | NEVER mark QA pass without evidence              |
| Review a PR, merge                  | `/super-review`                             | NEVER `gh pr merge` direct — merge gate only     |
| File bugs from Sentry, PostHog, PRs | `/super-collect`                            | DON'T file without a verifier pass               |
| UI polish                           | `/ui-refine-loop` (human runs it)           | board NEVER runs it                              |
| Diagram / explainer page            | `/visual`                                   |                                                  |
| Commit, pull, push this branch      | `/git-sync`                                 | NEVER force push or rebase shared history        |

| Rule         | Value                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Config       | `.claude/super-board/configs/<slug>.json`                                                                                 |
| Isolation    | 1 card · 1 worktree · 1 branch                                                                                            |
| Merge        | auto for normal changes · money, auth, destructive schema (DROP/TRUNCATE/RENAME) → human · PR > 400 changed lines → human |
| Migrations   | additive → robot migrates allowed DBs only · live DB ALWAYS → 🙋 needs you                                                |
| Blocked card | block-template comment · last line `blocked-by:` · 🙋 = needs you                                                         |
| Secrets      | NEVER read `.env`; key names via `.claude/bin/super-board-env-check.sh`                                                   |

## Writing (super-board)

| Thing            | Format → `.claude/skills/super-board/references/writing-standard.md`                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------ |
| Commit, PR title | `<emoji> [type] scope: subject` + short bullets · ✨ feat 🐛 fix 🔧 chore ♻️ refactor 🧪 test 📝 docs        |
| PR body          | blocks: status · Problem · Solution · AC + proof · history · Before\|After · Risk — `super-board-pr-body.sh` |
| Ticket           | Problem · Context · Fix · AC · Risk · Blocked by → `docs/agents/issue-tracker.md`                            |
| Comment          | `[role] [label] status` · Did · ✅ Done · ❌ Not done · Next · ≤ 8 lines                                     |
| PR author notes  | file + critical inline review comments: Purpose · What changed · Why it matters → `pr-author-notes.md`       |

- NEVER chain steps with arrows. One step per line, lettered under Where.
- NEVER link screenshots. Embed a raw URL pinned to a sha.
- DON'T repeat file lists in status comments. DON'T write "Not verified" or "Next" in a PR body.
<!-- super-board:end -->
