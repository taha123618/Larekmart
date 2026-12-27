# @repo/user-db

Prisma ORM client and database schema for Larekmart's `user-service`.

## Purpose

Manages PostgreSQL persistent storage for customer profiles (`isSeller: boolean`), saved addresses, localization and marketing preferences, and event deduplication tables.

## Usage

\`\`\`ts
import { prisma, disconnectPrisma } from "@repo/user-db";
\`\`\`

Connection pool sizing uses `PRISMA_CONNECTION_LIMIT` (default `10`) and `PRISMA_POOL_TIMEOUT` (default `15`) from `.env.example`, sized against the PgBouncer connection budget ([docs/DATA-PLANE-SCALING.md](../../docs/DATA-PLANE-SCALING.md)).
