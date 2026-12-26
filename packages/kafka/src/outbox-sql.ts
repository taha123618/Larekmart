import {
  buildOutboxEvent,
  type ClaimOutboxBatchParams,
  type OutboxEventEnvelope,
  type OutboxEventInput,
  type OutboxEventRecord,
  type OutboxStore,
} from "./outbox";

const DEFAULT_MAX_ATTEMPTS = 10;

export interface OutboxSqlResult<Row = Record<string, unknown>> {
  rows?: Row[];
  rowCount?: number | null;
  affectedRows?: number;
}

/**
 * Minimal query contract shared by every SQL outbox adapter. Services wrap
 * their existing driver (pg Pool, Prisma raw client, mysql2 Pool) so the
 * outbox layer stays dependency-free inside `@repo/kafka`.
 */
export interface OutboxSqlExecutor {
  query<Row = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<OutboxSqlResult<Row>>;
  /** Optional transaction scope required by dialects without CTE claims (MySQL). */
  transaction?<T>(fn: (tx: OutboxSqlExecutor) => Promise<T>): Promise<T>;
}

export const POSTGRES_OUTBOX_DDL = `
CREATE TABLE IF NOT EXISTS outbox_events (
  id VARCHAR(64) PRIMARY KEY,
  topic VARCHAR(255) NOT NULL,
  payload JSONB NOT NULL,
  headers JSONB,
  partition_key VARCHAR(255),
  status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 10,
  locked_by VARCHAR(128),
  locked_until TIMESTAMP WITH TIME ZONE,
  last_error TEXT,
  published_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS outbox_events_status_created_at_idx ON outbox_events (status, created_at);
CREATE INDEX IF NOT EXISTS outbox_events_status_locked_until_idx ON outbox_events (status, locked_until);
`.trim();

export const MYSQL_OUTBOX_DDL = `
CREATE TABLE IF NOT EXISTS outbox_events (
  id VARCHAR(64) PRIMARY KEY,
  topic VARCHAR(255) NOT NULL,
  payload JSON NOT NULL,
  headers JSON NULL,
  partition_key VARCHAR(255) NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 10,
  locked_by VARCHAR(128) NULL,
  locked_until DATETIME(3) NULL,
  last_error TEXT NULL,
  published_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX outbox_events_status_created_at_idx (status, created_at),
  INDEX outbox_events_status_locked_until_idx (status, locked_until)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
`.trim();

// ── Driver adapters ─────────────────────────────────────────────────────────

export interface PgQueryable {
  query(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows?: unknown[]; rowCount?: number | null }>;
}

/** Adapts a pg Pool / PoolClient (or a test double) to the SQL executor contract. */
export function createPgOutboxExecutor(
  queryable: PgQueryable,
): OutboxSqlExecutor {
  return {
    async query<Row = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<OutboxSqlResult<Row>> {
      const result = await queryable.query(
        sql,
        params ? [...params] : undefined,
      );
      return {
        rows: (result.rows ?? []) as Row[],
        rowCount: result.rowCount ?? 0,
      };
    },
  };
}

export interface PrismaRawClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
}

/**
 * Adapts a PrismaClient (or interactive transaction client) to the SQL
 * executor contract. Statements starting with SELECT/WITH (including
 * `WITH ... UPDATE ... RETURNING` claims) go through `$queryRawUnsafe`; all
 * other mutations use `$executeRawUnsafe` for an accurate affected row count.
 */
export function createPrismaOutboxExecutor(
  prisma: PrismaRawClient,
): OutboxSqlExecutor {
  return {
    async query<Row = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = [],
    ): Promise<OutboxSqlResult<Row>> {
      if (/^\s*(?:select|with)\b/i.test(sql)) {
        const rows = await prisma.$queryRawUnsafe<unknown>(sql, ...params);
        const list = Array.isArray(rows) ? rows : [];
        return { rows: list as Row[], rowCount: list.length };
      }
      const count = await prisma.$executeRawUnsafe(sql, ...params);
      return { rowCount: count };
    },
  };
}

type MysqlRawResult = [unknown, unknown];

export interface MysqlConnectionLike {
  query(sql: string, params?: unknown[]): Promise<MysqlRawResult | [unknown]>;
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
}

export interface MysqlPoolLike {
  query(sql: string, params?: unknown[]): Promise<MysqlRawResult | [unknown]>;
  getConnection(): Promise<MysqlConnectionLike>;
}

function normalizeMysqlResult(
  raw: MysqlRawResult | [unknown],
): OutboxSqlResult {
  const payload = raw[0];
  if (Array.isArray(payload)) {
    return {
      rows: payload as Record<string, unknown>[],
      rowCount: payload.length,
    };
  }
  const affected =
    payload && typeof payload === "object" && "affectedRows" in payload
      ? Number((payload as { affectedRows?: number }).affectedRows ?? 0)
      : 0;
  return { rowCount: affected, affectedRows: affected };
}

/** Adapts a mysql2/promise Pool to the SQL executor contract (with transactions). */
export function createMysqlOutboxExecutor(
  pool: MysqlPoolLike,
): OutboxSqlExecutor {
  const wrap = (
    connection: MysqlConnectionLike | MysqlPoolLike,
  ): OutboxSqlExecutor => ({
    async query<Row = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<OutboxSqlResult<Row>> {
      const raw = params
        ? await connection.query(sql, [...params])
        : await connection.query(sql);
      return normalizeMysqlResult(raw) as OutboxSqlResult<Row>;
    },
  });

  return {
    ...wrap(pool),
    async transaction<T>(
      fn: (tx: OutboxSqlExecutor) => Promise<T>,
    ): Promise<T> {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const result = await fn(wrap(connection));
        await connection.commit();
        return result;
      } catch (err) {
        await connection.rollback().catch(() => {});
        throw err;
      } finally {
        connection.release();
      }
    },
  };
}

// ── PostgreSQL store ────────────────────────────────────────────────────────

type PostgresOutboxRow = {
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

function mapPostgresRow(row: PostgresOutboxRow): OutboxEventRecord {
  return {
    id: row.id,
    topic: row.topic,
    payload:
      typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload,
    headers:
      typeof row.headers === "string"
        ? (JSON.parse(row.headers) as Record<string, string>)
        : row.headers,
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
 * Generic PostgreSQL `OutboxStore` shared by every service that owns an
 * `outbox_events` table created with `POSTGRES_OUTBOX_DDL`. Uses
 * `FOR UPDATE SKIP LOCKED` claims so replicas never double-publish.
 */
export function createPostgresOutboxStore(
  executor: OutboxSqlExecutor,
): OutboxStore {
  return {
    async claimBatch({
      batchSize,
      leaseMs,
      workerId,
    }: ClaimOutboxBatchParams): Promise<OutboxEventRecord[]> {
      const result = await executor.query<PostgresOutboxRow>(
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
      return (result.rows ?? []).map(mapPostgresRow);
    },

    async markPublished({ id, workerId }): Promise<boolean> {
      const result = await executor.query(
        `UPDATE outbox_events
         SET status = 'PUBLISHED',
             published_at = NOW(),
             locked_by = NULL,
             locked_until = NULL,
             updated_at = NOW()
         WHERE id = $1 AND status = 'PROCESSING' AND locked_by = $2`,
        [id, workerId],
      );
      return (result.rowCount ?? result.affectedRows ?? 0) > 0;
    },

    async markFailed({ id, workerId, error, retryDelayMs }): Promise<void> {
      await executor.query(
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
      const result = await executor.query<{ count: number | string }>(
        `SELECT COUNT(*)::int AS count
         FROM outbox_events
         WHERE status IN ('PENDING', 'PROCESSING')`,
      );
      return Number(result.rows?.[0]?.count ?? 0);
    },
  };
}

/** Inserts a polling-outbox row using PostgreSQL `$n` placeholders. */
export async function enqueuePostgresOutboxEvent(
  executor: OutboxSqlExecutor,
  input: OutboxEventInput,
): Promise<OutboxEventEnvelope> {
  const envelope = buildOutboxEvent(input);
  await executor.query(
    `INSERT INTO outbox_events
       (id, topic, payload, headers, partition_key, status, attempts, max_attempts)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, 'PENDING', 0, $6)`,
    [
      envelope.id,
      envelope.topic,
      JSON.stringify(envelope.payload),
      JSON.stringify(envelope.headers),
      envelope.partitionKey,
      DEFAULT_MAX_ATTEMPTS,
    ],
  );
  return envelope;
}

// ── MySQL store ─────────────────────────────────────────────────────────────

type MysqlOutboxRow = {
  id: string;
  topic: string;
  payload: unknown;
  headers: unknown;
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

function mapMysqlRow(row: MysqlOutboxRow): OutboxEventRecord {
  return {
    id: row.id,
    topic: row.topic,
    payload:
      typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload,
    headers:
      typeof row.headers === "string"
        ? (JSON.parse(row.headers) as Record<string, string>)
        : (row.headers as Record<string, string> | null),
    partitionKey: row.partition_key,
    status: row.status,
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    lockedBy: row.locked_by,
    lockedUntil: row.locked_until,
    lastError: row.last_error,
    publishedAt: row.published_at,
    createdAt: row.created_at,
  };
}

/**
 * MySQL 8 `OutboxStore` backed by `MYSQL_OUTBOX_DDL`. Claims run inside a
 * transaction with `FOR UPDATE SKIP LOCKED` because MySQL has no `UPDATE ...
 * FROM ... RETURNING` statement.
 */
export function createMysqlOutboxStore(
  executor: OutboxSqlExecutor,
): OutboxStore {
  return {
    async claimBatch({
      batchSize,
      leaseMs,
      workerId,
    }: ClaimOutboxBatchParams): Promise<OutboxEventRecord[]> {
      const run = async (
        tx: OutboxSqlExecutor,
      ): Promise<OutboxEventRecord[]> => {
        const due = await tx.query<{ id: string }>(
          `SELECT id
           FROM outbox_events
           WHERE status IN ('PENDING', 'PROCESSING')
             AND (locked_until IS NULL OR locked_until <= NOW(3))
           ORDER BY created_at ASC
           LIMIT ?
           FOR UPDATE SKIP LOCKED`,
          [batchSize],
        );
        const ids = (due.rows ?? []).map((row) => row.id);
        if (ids.length === 0) return [];
        const placeholders = ids.map(() => "?").join(", ");
        await tx.query(
          `UPDATE outbox_events
           SET status = 'PROCESSING',
               locked_by = ?,
               locked_until = DATE_ADD(NOW(3), INTERVAL ? MICROSECOND),
               attempts = attempts + 1,
               updated_at = NOW(3)
           WHERE id IN (${placeholders})`,
          [workerId, leaseMs * 1000, ...ids],
        );
        const rows = await tx.query<MysqlOutboxRow>(
          `SELECT id, topic, payload, headers, partition_key, status, attempts,
                  max_attempts, locked_by, locked_until, last_error,
                  published_at, created_at
           FROM outbox_events
           WHERE id IN (${placeholders})
           ORDER BY created_at ASC`,
          ids,
        );
        return (rows.rows ?? []).map(mapMysqlRow);
      };
      return executor.transaction ? executor.transaction(run) : run(executor);
    },

    async markPublished({ id, workerId }): Promise<boolean> {
      const result = await executor.query(
        `UPDATE outbox_events
         SET status = 'PUBLISHED',
             published_at = NOW(3),
             locked_by = NULL,
             locked_until = NULL,
             updated_at = NOW(3)
         WHERE id = ? AND status = 'PROCESSING' AND locked_by = ?`,
        [id, workerId],
      );
      return (result.affectedRows ?? result.rowCount ?? 0) > 0;
    },

    async markFailed({ id, workerId, error, retryDelayMs }): Promise<void> {
      await executor.query(
        `UPDATE outbox_events
         SET status = IF(attempts >= max_attempts, 'FAILED', 'PENDING'),
             last_error = ?,
             locked_by = NULL,
             locked_until = IF(
               attempts >= max_attempts,
               NULL,
               DATE_ADD(NOW(3), INTERVAL ? MICROSECOND)
             ),
             updated_at = NOW(3)
         WHERE id = ? AND status = 'PROCESSING' AND locked_by = ?`,
        [error, retryDelayMs * 1000, id, workerId],
      );
    },

    async countPending(): Promise<number> {
      const result = await executor.query<{ count: number | string }>(
        `SELECT COUNT(*) AS count
         FROM outbox_events
         WHERE status IN ('PENDING', 'PROCESSING')`,
      );
      return Number(result.rows?.[0]?.count ?? 0);
    },
  };
}

/** Inserts a polling-outbox row using MySQL `?` placeholders. */
export async function enqueueMysqlOutboxEvent(
  executor: OutboxSqlExecutor,
  input: OutboxEventInput,
): Promise<OutboxEventEnvelope> {
  const envelope = buildOutboxEvent(input);
  await executor.query(
    `INSERT INTO outbox_events
       (id, topic, payload, headers, partition_key, status, attempts, max_attempts)
     VALUES (?, ?, ?, ?, ?, 'PENDING', 0, ?)`,
    [
      envelope.id,
      envelope.topic,
      JSON.stringify(envelope.payload),
      JSON.stringify(envelope.headers),
      envelope.partitionKey,
      DEFAULT_MAX_ATTEMPTS,
    ],
  );
  return envelope;
}
