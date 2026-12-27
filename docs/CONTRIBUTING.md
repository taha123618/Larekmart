# Contributing Guidelines

Guidelines for contributing to the Larekmart monorepo for human engineers and AI coding agents.

## 1. Development Principles

- **Monorepo Discipline**: Use `pnpm` exclusively. Never run `npm` or `yarn`.
- **Architectural Boundaries**: Dependencies point from applications to shared packages (`apps/*` -> `packages/*`). Never import application code into another application or package.
- **Asynchronous Service Communication**: Never introduce direct HTTP calls between backend services; communicate via Kafka topics registered in [`EVENT-DRIVEN-ARCHITECTURE.md`](./EVENT-DRIVEN-ARCHITECTURE.md).
- **Centralized Contracts**: Shared domain types, Kafka payloads, and Zod validation schemas belong in `@repo/types`.

## 2. Daily Workflow

```bash
# 1. Branch from main
git checkout -b feat/your-feature-name

# 2. Start local dependencies
docker compose -f packages/kafka/docker-compose.yml up -d
docker compose -f packages/redis/docker-compose.yml up -d

# 3. Start development servers
pnpm dev

# 4. Scope work to specific workspaces when needed
pnpm --filter client dev
pnpm --filter product-service dev
```

## 3. Pre-Commit Verification Checklist

Before opening a pull request or submitting code changes:

- [ ] **Type Check**: `pnpm check-types` passes across all workspaces (43 packages).
- [ ] **Tests**: `pnpm test` passes for every workspace with a test suite that your
      change touches (test suites exist across all microservices and packages, including `commission-service`, `payout-service`, `@repo/types`, etc.).
- [ ] **Linting**: `pnpm lint` passes for `apps/admin` and `apps/client`.
- [ ] **Formatting**: `pnpm format` has been executed.
- [ ] **No Committed Secrets**: No `.env` files or API keys staged.
- [ ] **Documentation Updated**: Relevant `README.md`, `AGENTS.md`, and `docs/` updated if contracts, architecture, or environment variables changed.

## 4. Commit Message Convention

Follow Conventional Commits:

- `feat(client): add multi-variant color picker`
- `fix(order-service): handle missing customer email in payment webhook`
- `docs(architecture): update Kafka topic contracts`
- `refactor(types): consolidate order schema types`

## Environment & Hyperscale Verification Gates

- Add new environment variables to the owning `.env.example` with safe code defaults; keep secret or optional overrides commented (`# KEY=`). Sync your local `.env` files append-only — never print or overwrite existing local secret values. `scripts/setup-env.js` only creates missing `.env` files and does not merge new keys.
- After changing infrastructure, delivery, or hyperscale docs, run the M1–M6 static verification gates listed in `AGENTS.md § 4.7` (Karpenter, capacity budgets, scaling policies, SLO/chaos, progressive delivery, benchmark harness, cells, multi-region, evidence, CI governance).
- If you change skills under `.agents/skills`, run `pnpm skills:sync` (or `node scripts/sync-skills.js`) so mirrors under `.cursor/skills`, `.claude/skills`, `.gemini/skills`, and `.github/skills` stay in sync.
