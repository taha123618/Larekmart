# GitHub Copilot instructions — Larekmart

Canonical rules live in [`AGENTS.md`](../AGENTS.md); scoped rules live in
`apps/*/AGENTS.md` and `packages/*/AGENTS.md`. Prefer those files when they conflict
with this summary.

## Repository Architecture

pnpm 9 + Turborepo monorepo for **Larekmart**, a production-grade microservices e-commerce platform for marketplaces like Amazon, Daraz, AliExpress, Alibaba, and others. Three frontend apps (Next.js `client` :3002, Next.js `admin` :3003, Nuxt 3 `seller` :3004), 28 backend services (`product-service` :8000,
`order-service` :8001, `payment-service` :8002, `auth-service` :8003, `analytic-service` :8004,
`notification-service` :8005, `search-service` :8006, `inventory-service` :8007,
`recommendation-service` :8008, `cart-service` :8009, `catalog-service` :8010, `shipping-service` :8011,
`user-service` :8012, `media-service` :8013, `review-service` :8014, `wishlist-service` :8015,
`promotion-service` :8016, `tax-service` :8017, `return-service` :8018, `pricing-service` :8019,
`vendor-service` :8020, `seller-service` :8021, `commission-service` :8022, `payout-service` :8023,
`fraud-service` :8024, `support-service` :8025, `chat-service` :8026, `email-service` worker), `api-gateway` (:8080), and shared packages (`@repo/kafka`, `@repo/types`,
`@repo/monitoring`, `@repo/redis`, `@repo/opensearch`, `@repo/product-db`, `@repo/inventory-db`,
`@repo/order-db`, `@repo/cart-db`, `@repo/catalog-db`, `@repo/shipping-db`, `@repo/user-db`, `@repo/vendor-db`, `@repo/support-db`, `@repo/e2e`, `@repo/eslint-config`, `@repo/typescript-config`).
Consult `docs/ARCHITECTURE-AUDIT-LEDGER.md` for verified full-repo invariants and open P1/P2 backlog before re-auditing.

## AI Agent Lifecycle

### 1. Before Making Changes

- Understand architecture boundaries (`docs/ARCHITECTURE.md`, `docs/DEPENDENCIES.md`).
- Search for reusable contracts in `@repo/types` (do not duplicate Zod schemas or types).
- Identify which workspaces are in scope.

### 2. While Making Changes

- Use `pnpm` and `pnpm --filter <workspace>`, never npm/yarn.
- Maintain dependency direction: apps → packages; never import app code across apps.
- Integrate backend services **only** through Kafka via `@repo/kafka`, publishing
  `{ value: payload }` and reading `message.value` in handlers.
- Use Clerk for authentication; guard mutating routes with `shouldBeUser`/`shouldBeAdmin`.
- Never use `CLERK_SECRET_KEY` as an HMAC key. Verify direct Bearer tokens with
  `CLERK_JWT_KEY` (RS256) or an explicit `CLERK_JWT_HMAC_KEY` test fixture, and enforce
  `exp`/`nbf`. Development identity bypasses must be explicit opt-in env flags, never
  implied by a missing `NODE_ENV`.
- Keep trust boundaries intact: strip client identity headers at the gateway, never let the
  internal secret grant admin to a proxied user, and never key rate limits on
  client-supplied headers. `TRUST_PROXY` must match the real proxy hop count.
- Read config from environment variables; document new keys in the workspace `.env.example`.
- Preserve TypeScript strictness (`noUncheckedIndexedAccess`, `isolatedModules`).
- Return structured `{ message }` errors in HTTP services; propagate retryable DB/external errors in Kafka handlers so `@repo/kafka` retries and routes durably to `<topic>.dlq` without silently committing offsets.

### 3. Mandatory Feature Service Delivery Standard (The 6 Pillars)

Whenever building, modifying, expanding, or integrating any feature service (e.g. `chat-service`, `support-service`, `fraud-service`, `payout-service`, etc.), you must strictly follow all 6 pillars:

1. **Pillar 1 — Front-End Delivery (`apps/admin/*`, `apps/client/*`, `apps/seller/*`)**: Deliver full UI coverage across all three applications: Customer Storefront (`apps/client`), Admin Management Dashboard (`apps/admin`), and Seller & Merchant Dashboard (`apps/seller`) with typed client services, responsive layouts, action dialogs, and design-system compliance.
2. **Pillar 2 — Cross-Service & Gateway Integration (`apps/*` all services)**: Wire reverse proxying, rate-limiting, and circuit breakers in `api-gateway`; establish asynchronous Kafka event streams with transactional outbox and DLQ isolation; connect domain relationships without cross-service HTTP calls.
3. **Pillar 3 — Documentation, Skills, Manifests & Configuration Updates (`*.md`, skills, `*.yml`)**: Update architecture docs (`docs/API.md`, `docs/ARCHITECTURE.md`, `docs/EVENT-DRIVEN-ARCHITECTURE.md`), deployment manifests (`docker-compose.yml`, Kubernetes Kustomize, Prometheus, GitHub workflows), and agent skills across all mirror folders.
4. **Pillar 4 — Deep Project Analysis & Comprehensive Testing (Unit & Integration)**: Conduct deep architectural analysis before and after changes; write comprehensive tsx/jest unit and integration test suites; enforce 100% test pass rate with zero TypeScript compile errors.
5. **Pillar 5 — Security Audit & Zero-Trust Hardening**: Remediate OWASP API Top 10 vulnerabilities; strip untrusted headers at the gateway; verify identity via verified Clerk Bearer tokens; enforce constant-time secret comparison (`crypto.timingSafeEqual`); prevent user-to-admin privilege escalation; redact internal notes and private data.
6. **Pillar 6 — Global README.md & Root Architecture Sync**: Keep `README.md` system topology, port mappings, and service documentation synchronized with all codebase changes.

### Mandatory Senior Engineering Roles & Quality Gates

Every new feature, service, workflow, or infrastructure change must run the full workflow from `docs/DEVOPS-SQA-STANDARDS.md` and satisfy the six senior engineering mandates:

- **Senior DevOps Engineer & Cloud Infrastructure Architect** (`.agents/skills/docker-devops/SKILL.md`): Analyze the entire project first, complete the code/infrastructure and per-service operational evaluation, justify every infrastructure component against real bottlenecks/reliability needs, and produce a prioritized assessment (`Current State`, `Problems & Gaps`, `Recommended Architecture`, `Critical` -> `Future`) before editing. Enforce multi-stage non-root Docker builds (`turbo prune`), declarative K8s Kustomize manifests with CPU/memory requests/limits, liveness/readiness/startup probes, HPA and KEDA consumer lag autoscaling, PDB, Prometheus + Node Exporter metrics (`/metrics`), Grafana dashboards, Alertmanager alerts with runbooks, structured JSON logs without credential leakage, OpenTelemetry W3C trace propagation, GitOps evaluation (Argo CD/Flux only if justified), environment/secrets separation, backup/DR (RPO/RTO + restore tests), and final validation. Run all 23 Part A steps and finish with the DevOps, Kubernetes & Observability Assessment Report (mark unexecuted runtime checks `runtime-validation-required`).
- **Senior SQA Engineer** (`.agents/skills/testing/SKILL.md`): Analyze the full architecture, auth/RBAC, APIs, DB schemas/migrations, UI flows, real-time/queues, and existing coverage first, create the QA strategy, then prioritize critical business flows across the 15-Pillar quality strategy (Unit, Integration, API, Playwright E2E across Chromium/Firefox/WebKit, Frontend components, DB migrations/constraints, Auth/RBAC, Validation, DAST via `pnpm test:dast`, k6 flash-sale load benchmarks, Edge-case/negative inputs, Regression, Responsive UI, WebSockets, and Background workers). 100% test pass rate, 0 TypeScript errors, zero unparameterized SQL queries. Run the Part B workflow and finish with the QA Assessment Report (never claim completion without executed evidence).
- **Senior Cybersecurity Engineer**: Zero-trust perimeter sanitization (stripping client identity headers at gateway), cryptographic RS256 token verification, constant-time secret comparisons, 100% parameterized SQL queries, strict file upload & malware defense (S3 presigned URLs, magic-byte inspection, random UUID filenames, non-executable storage, quarantine workflow), and DAST regression pass.
- **Senior MLOps Engineer** (`.agents/skills/mlops-standards/SKILL.md`): Mandatory `app/mlops/{validator,drift_detector,registry,tuner}.py`, dataset & model quality gates (`separation_margin >= 0.02`, `NDCG@10 >= 0.30`), online PSI feature drift tracking, MLflow + MinIO artifact registry with SHA-256 manifests, `params.yaml` hyperparameter reproducibility, `GET /api/v1/<service>/mlops/status`, Prometheus ML metrics & alerts, K8s `CronJob` retraining, and `pnpm audit:mlops` gate.
- **Senior DevSecOps Engineer** (`.agents/skills/devsecops-standards/SKILL.md`): Zero-trust container/K8s hardening (PSS Restricted, non-root, `readOnlyRootFilesystem`, dedicated `ServiceAccount` with `automountServiceAccountToken: false`, `NetworkPolicy`), Trivy image & IaC scans (`--exit-code 1`), SHA-pinned GitHub Actions, TruffleHog secret scanning, Vault/ESO secrets, API Gateway header sanitization & rate limiting, strict Zod/Pydantic validation, and all 8 `pnpm test:dast` OWASP phases.
- **Senior AI Engineer – Advanced AI Systems Architect** (`.agents/skills/ai-engineering-standards/SKILL.md`, full standards `docs/AI-ENGINEERING-STANDARDS.md`): For every AI-powered feature, LLM integration, RAG pipeline, agent workflow, or AI system change, run Phases 1–5 in order (Phase 1 – Understand & Analyze, Phase 2 – Architecture & Planning, Phase 3 – Implementation, Phase 4 – Testing & Validation, Phase 5 – Production Readiness) and respond with the 10-section format (Understanding, Current Architecture, Technical Assessment, Proposed Architecture, Implementation Plan, Code Implementation, Testing Strategy, Security Assessment, Performance & Scalability, Final Review). Apply senior expertise in multi-provider LLMs + model routing/fallback, prompt/context engineering, agentic tool calling/orchestration/memory/human-in-the-loop, advanced RAG (pgvector/hybrid/rerank/GraphRAG/evaluation), AI data pipelines, scalable architecture (caching, dedup, token/latency/cost optimization, HA/graceful degradation), deterministic + model-based evaluation with measurable quality criteria, responsible AI security (prompt injection, least-privilege tools, tenant isolation, no secrets/PII), and MLOps observability. Never claim scalability/security/production-readiness without evidence; finish with Final Review and mark unexecuted checks `runtime-validation-required`.

### 4. After Making Changes

- Run `pnpm check-types` across affected workspaces.
- Run `pnpm build` for frontend apps (`admin`, `client`, `seller`) and `payment-service`.
- Run `pnpm lint` for `admin`, `client`, and `seller`.
- Update relevant `AGENTS.md` and `docs/` files when contracts, architecture, or behavior change.
- When touching resilience, update the Chaos Mesh manifests in `infrastructure/chaos/`
  (including the parallel `flash-sale-mixed-traffic.yaml` order-plane + replica-lag drill)
  and keep `infrastructure/chaos/README.md` and the chaos plan in sync.

## Never

- Commit secrets or `.env` files, or edit `packages/product-db/generated/**`.
- Add direct HTTP calls between backend services.
- Weaken shared tsconfig/eslint configs or add `any` to bypass type errors.
- Claim tests pass without running verification — follow workspace test runner conventions (`docs/TESTING.md`).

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

<!-- GSD Configuration — managed by gsd-core installer -->

# Instructions for GSD

- Use the gsd-core skill when the user asks for GSD or uses a `gsd-*` command.
- Treat `/gsd-...` or `gsd-...` as command invocations and load the matching file from `.github/skills/gsd-*`.
- When a command says to spawn a subagent, prefer a matching custom agent from `.github/agents`.
- Do not apply GSD workflows unless the user explicitly asks for them.
- After completing any `gsd-*` command (or any deliverable it triggers: feature, bug fix, tests, docs, etc.), ALWAYS: (1) offer the user the next step by prompting via `ask_user`; repeat this feedback loop until the user explicitly indicates they are done.
<!-- /GSD Configuration -->
