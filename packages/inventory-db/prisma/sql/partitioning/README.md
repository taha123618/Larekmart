# Operational Table Partitioning

This directory contains out-of-band DDL that reshapes high-volume inventory
tables for retention and archival without full-table scans or deletes.

## Files

- `001_partition_inventory_tables.sql` — converts `inventory_movements` and
  `outbox_events` to monthly RANGE partitions and `inventory_reservations` to
  16 HASH partitions on `inventoryItemId`.

## Why out-of-band instead of Prisma Migrate

PostgreSQL requires every UNIQUE/PRIMARY KEY on a partitioned table to include
the partition key.

- `inventory_reservations` is HASH-partitioned on `inventoryItemId`, which is
  already part of its composite PK and idempotency UNIQUE index, so application
  uniqueness semantics do not change.
- `inventory_movements` and `outbox_events` are append-only and use composite
  PKs `(id, createdAt)` / `(id, created_at)`. The Prisma client continues to
  issue `WHERE id = ...` queries; each partition carries an `id` index.
- Keeping the partitioned DDL out of the Prisma migrations folder prevents
  `prisma migrate dev` from diffing the physical layout against the logical
  schema. Apply this SQL once per environment from a maintenance job after
  `prisma migrate deploy` has created the base tables.

## Applying

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f packages/inventory-db/prisma/sql/partitioning/001_partition_inventory_tables.sql
```

The script is idempotent: each `DO` block skips tables that are already
partitioned.

## Maintaining partitions

Create upcoming monthly partitions and drop expired ones:

```sql
SELECT larekmart_ensure_monthly_partitions('inventory_movements', 3);
SELECT larekmart_ensure_monthly_partitions('outbox_events', 3);
SELECT larekmart_drop_partitions_before('inventory_movements', now() - interval '12 months');
SELECT larekmart_drop_partitions_before('outbox_events', now() - interval '30 days');
```

A Kubernetes CronJob (`infrastructure/kubernetes/base/data/partition-maintenance-cronjob.yaml`)
runs this daily against the primary database.

## Reservation archival

Terminal reservations (`RELEASED`, `CONFIRMED`, `EXPIRED` older than the
retention horizon) are moved to `inventory_reservations_archive` in bounded
batches using the `(status, expiresAt)` index:

```sql
SELECT inventory_archive_terminal_reservations(5000, interval '30 days');
```

The same CronJob runs this statement daily after partition maintenance.

## Order-service outbox

The order service outbox is a MongoDB collection (`outbox_events`). It already
ships a partial TTL index on `publishedAt` (7-day expiry for `PUBLISHED`
documents) in `packages/order-db/src/outbox-model.ts`; verify it exists with
`scripts/verify-mongodb-sharding.sh`.
