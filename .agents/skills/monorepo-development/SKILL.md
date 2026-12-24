---
name: monorepo-development
description: Use when working with the pnpm/Turborepo toolchain — installing or adding dependencies, creating a workspace, adding a Turbo task, using filters, or debugging build/type-check ordering.
---

# Monorepo development

Tooling: **pnpm 9 workspaces** + **Turborepo 2**. Node ≥ 18.

## Ground rules

- Always use `pnpm`. Installing with npm/yarn corrupts the workspace linking.
- Install from the root. Add a dependency to a specific workspace with a filter.
- Workspaces are declared in `pnpm-workspace.yaml` (`apps/*`, `packages/*`) and mirrored
  in the root `package.json` `workspaces` field.
- Internal packages are referenced as `workspace:*`.

## Common operations

```bash
pnpm install                                  # install everything
pnpm add <dep> --filter <workspace>           # add a runtime dependency
pnpm add -D <dep> --filter <workspace>        # add a dev dependency
pnpm --filter <workspace> <script>            # run one workspace's script
pnpm --filter <workspace>... <script>         # workspace + its dependencies
turbo run <task> --filter=<workspace>         # run a task through Turbo
```

## Task graph (`turbo.json`)

- `build` — `dependsOn: ["^build"]`, outputs `.next/**`, env `DATABASE_URL`.
- `check-types` / `lint` — `dependsOn` upstream tasks so packages are checked first.
- `dev` — `persistent`, `cache: false`; don't run it as part of another task.
- `db:generate` / `db:migrate` / `db:deploy` — uncached DB tasks (only `@repo/product-db`
  defines them today).

When you add a new script that should participate in cross-workspace ordering, add a
task entry to `turbo.json` rather than relying on manual ordering.

## Adding a workspace

1. Create the directory under `apps/` or `packages/`.
2. Add a `package.json` with a scoped name (`@repo/<name>` for packages) and the scripts
   it supports (`dev`, `build`, `check-types`, `lint`).
3. Extend a shared tsconfig (`@repo/typescript-config/base.json` or `nextjs.json`).
4. If it needs linting, reuse `@repo/eslint-config`.
5. Add its `AGENTS.md` and `README.md`, and register it in the root `AGENTS.md` table.
6. `pnpm install` to link it.

## Adding an internal dependency

Use `workspace:*` (e.g. `"@repo/types": "workspace:*"`). Beware direction: packages must
not depend on apps. Run `pnpm check-types` from the root afterwards — Turbo will check
dependents in the correct order.

## Environment files & sync

- Every app/package ships `.env.example`; root `.env.example` documents shared infra, M1–M6 toggles, benchmark/evidence settings, and Redis Sentinel (`REDIS_STATE_SENTINELS`, `REDIS_STATE_SENTINEL_NAME`, `REDIS_STATE_SENTINEL_PASSWORD`).
- `node scripts/setup-env.js` creates missing `.env` files from `.env.example` but does **not** merge new keys into existing ones.
- When adding a key, append it to the owning `.env.example` with its code default. Secret/optional overrides stay commented (`# KEY=`) so local `.env` sync does not activate them.
- Syncing existing `.env` files must be append-only: append only keys absent from the file and never print or overwrite existing values. Never read `.env` contents into logs or agent output.
- `node scripts/sync-skills.js` (or `pnpm skills:sync`) mirrors `.agents/skills` into `.cursor/skills`, `.claude/skills`, `.gemini/skills`, and `.github/skills`. Edit only `.agents/skills` and sync.

## Hyperscale verification gates

Run the static verification gates after infrastructure, docs, or CI changes (full list in `docs/HYPERSCALE-VALIDATION-EVIDENCE.md`):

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

These scripts assert required tokens in docs, manifests, and CI workflows. Keep docs additive and in sync; never remove tokens they expect. Runtime measurements (load tests, failover, restore drills) must be recorded honestly — mark `runtime-validation-required` when they were not executed.

## Troubleshooting

- **Types missing for a generated Prisma client:** run
  `pnpm --filter @repo/product-db db:generate`.
- **Script silently skipped by Turbo:** the workspace's `package.json` has no such
  script. Turbo only runs tasks that exist.
- **Stale cache:** `pnpm build --force` (or `turbo run build --force`).
- **Port already in use:** dev servers bind fixed ports — client 3002, admin 3003,
  seller 3004, api-gateway 8080/8090, services 8000–8026.
