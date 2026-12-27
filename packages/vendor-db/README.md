# @repo/vendor-db

Shared PostgreSQL database layer and Prisma client for `vendor-service`.

## Scripts

- `pnpm db:generate`: Generate Prisma Client
- `pnpm db:migrate`: Run Prisma migrations in development
- `pnpm db:deploy`: Apply migrations in production
- `pnpm check-types`: Typecheck package

Connection pool sizing uses `PRISMA_CONNECTION_LIMIT` (default `10`) and `PRISMA_POOL_TIMEOUT` (default `15`) from `.env.example`, sized against the PgBouncer connection budget ([docs/DATA-PLANE-SCALING.md](../../docs/DATA-PLANE-SCALING.md)).
