# Online Schema Change Runbook

Apply schema changes to large PostgreSQL tables without a long exclusive lock or a
deploy-time outage. Use the **expand → migrate → contract** pattern and an online
rebuild tool when a table rewrite is unavoidable.

## When to use

- Adding or backfilling a column on a table with millions of rows.
- Adding an index on a large production table (must be `CONCURRENTLY`).
- Changing a column type or tightening a constraint that requires a table rewrite.
- Any migration that would hold a lock longer than the target request timeout.

Do **not** use this for small, additive migrations that a normal Prisma migration
completes in milliseconds; those follow the standard `packages/*-db` migration flow.

## Tooling

| Operation                       | Tool                                               | Notes                                                                  |
| ------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------- |
| Add index                       | `CREATE INDEX CONCURRENTLY`                        | Never use a blocking `CREATE INDEX` on a live table.                   |
| Rebuild bloated table/heap      | `pg_repack`                                        | Requires the `pg_repack` extension and a brief metadata lock only.     |
| MySQL large-table column change | `gh-ost` (preferred) or `pt-online-schema-change`  | Runs against a shadow table with throttling and cut-over control.      |
| Backfill                        | Batched `UPDATE ... WHERE id > :last LIMIT :batch` | Throttle by rows/sec and replica lag; never single-statement backfill. |

## Procedure

1. **Measure** — record row count, table and index size, and current replication lag.
2. **Expand (backward-compatible)** — add nullable columns / new tables / new indexes
   with `CONCURRENTLY`. Deploy application code that writes both old and new shapes.
3. **Backfill in batches** — run the backfill job in bounded batches, pausing when
   replica lag exceeds the alert threshold or lock waits appear.
4. **Verify** — compare row counts and spot-check invariants (for example the
   `inventory_items` quantity breakdown check) before continuing.
5. **Switch reads** — deploy code that reads the new shape behind a feature flag.
6. **Contract** — after a bake period, drop the old column/index in a separate
   migration once no code path references it.

## Guardrails

- Set `lock_timeout` (for example `5s`) and `statement_timeout` on the migration
  session so a blocked DDL fails fast instead of queuing behind long queries.
- Run during low-traffic windows and watch p99 latency, replication lag, and PgBouncer
  client wait metrics.
- Take or confirm a recent backup (`scripts/backup-restore-drill.sh` validates the
  restore path) before any rewrite.
- Never run a destructive `DROP` or type change in the same release as the expand step.
- For partitioned tables (`packages/inventory-db/prisma/sql/partitioning`), create
  partitions ahead of time with the maintenance helpers instead of altering history.

## Rollback

- Expand steps are additive and safe to leave in place; roll back the application
  deploy if reads degrade.
- Backfills can be stopped at any time; the expand step remains valid.
- Do not attempt to roll back a contract step on the primary; restore from backup or
  re-add the column if an unexpected consumer still depends on it.

## Verification

```bash
# Check for long-running locks and waits after a change
psql "$DATABASE_URL" -c "SELECT pid, state, wait_event_type, wait_event, query FROM pg_stat_activity WHERE state <> 'idle';"

# Confirm replica lag is within the SLO gate
psql "$DATABASE_URL" -c "SELECT client_addr, state, sent_lsn, replay_lsn FROM pg_stat_replication;"
```

Record the migration window, tooling used, and observed lock duration in the relevant
change ticket. Reference this runbook from `docs/DEPLOYMENT.md` when scheduling.
