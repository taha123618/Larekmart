import type { Pool } from "pg";
import type {
  ClaimOutboxBatchParams,
  OutboxEventRecord,
  OutboxStore,
} from "@repo/kafka";

type OutboxRow = {
  id: string;
  topic: string;
  payload: unknown;
  headers: Record<string, string> | null;
  partition_key: string | null;
  status: string;
  attempts: number;
  max_attempts: number;
  locked_by: string | null;
  locked_until: Date | string | null;
  last_error: string | null;
  published_at: Date | string | null;
  created_at: Date | string;
};

function mapRow(row: OutboxRow): OutboxEventRecord {
  return {
    id: row.id,
    topic: row.topic,
    payload: row.payload,
    headers: row.headers,
    partitionKey: row.partition_key,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    lockedBy: row.locked_by,
    lockedUntil: row.locked_until,
    lastError: row.last_error,
    publishedAt: row.published_at,
    createdAt: row.created_at,
  };
}

/**
 * PostgreSQL-backed OutboxStore using `FOR UPDATE SKIP LOCKED` leases so
 * multiple service replicas can sweep concurrently without double-publishing.
 *
 * `locked_until` doubles as the next-attempt timestamp:
 * - PROCESSING rows hold a publish lease until `locked_until`.
 * - PENDING rows with a future `locked_until` are backing off after a failure.
 * - PENDING rows with a NULL or past `locked_until` are due for claiming.
 */
export function createCommissionOutboxStore(
  pool: Pick<Pool, "query">,
): OutboxStore {
  return {
    async claimBatch({
      batchSize,
      leaseMs,
      workerId,
    }: ClaimOutboxBatchParams): Promise<OutboxEventRecord[]> {
      const { rows } = await pool.query<OutboxRow>(
        `WITH due AS (
           SELECT id
           FROM outbox_events
           WHERE status IN ('PENDING', 'PROCESSING')
             AND (locked_until IS NULL OR locked_until <= NOW())
           ORDER BY created_at ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED
         )
         UPDATE outbox_events o
         SET status = 'PROCESSING',
             locked_by = $2,
             locked_until = NOW() + ($3::int * INTERVAL '1 millisecond'),
             attempts = o.attempts + 1,
             updated_at = NOW()
         FROM due
         WHERE o.id = due.id
         RETURNING o.id, o.topic, o.payload, o.headers, o.partition_key,
                   o.status, o.attempts, o.max_attempts, o.locked_by,
                   o.locked_until, o.last_error, o.published_at, o.created_at`,
        [batchSize, workerId, leaseMs],
      );
      return rows.map(mapRow);
    },

    async markPublished({
      id,
      workerId,
    }: {
      id: string;
      workerId: string;
    }): Promise<boolean> {
      const result = await pool.query(
        `UPDATE outbox_events
         SET status = 'PUBLISHED',
             published_at = NOW(),
             locked_by = NULL,
             locked_until = NULL,
             updated_at = NOW()
         WHERE id = $1 AND status = 'PROCESSING' AND locked_by = $2`,
        [id, workerId],
      );
      return (result.rowCount ?? 0) > 0;
    },

    async markFailed({
      id,
      workerId,
      error,
      retryDelayMs,
    }: {
      id: string;
      workerId: string;
      error: string;
      retryDelayMs: number;
    }): Promise<void> {
      await pool.query(
        `UPDATE outbox_events
         SET status = CASE
               WHEN attempts >= max_attempts THEN 'FAILED'
               ELSE 'PENDING'
             END,
             last_error = $3,
             locked_by = NULL,
             locked_until = CASE
               WHEN attempts >= max_attempts THEN NULL
               ELSE NOW() + ($4::int * INTERVAL '1 millisecond')
             END,
             updated_at = NOW()
         WHERE id = $1 AND status = 'PROCESSING' AND locked_by = $2`,
        [id, workerId, error, retryDelayMs],
      );
    },

    async countPending(): Promise<number> {
      const result = await pool.query<{ count: number | string }>(
        `SELECT COUNT(*)::int AS count
         FROM outbox_events
         WHERE status IN ('PENDING', 'PROCESSING')`,
      );
      return Number(result.rows[0]?.count ?? 0);
    },
  };
}
