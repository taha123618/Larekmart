import type {
  ClaimOutboxBatchParams,
  OutboxEventRecord,
  OutboxStore,
} from "@repo/kafka";

/**
 * Minimal raw-SQL surface required from the Prisma client. Kept structural so
 * the store can be unit-tested with a stubbed client.
 */
export interface OutboxSqlClient {
  $queryRaw<T = unknown>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T>;
  $executeRaw(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<number>;
}

interface OutboxEventRow {
  id: string;
  topic: string;
  payload: unknown;
  headers: Record<string, string> | null;
  partitionKey: string | null;
  status: string;
  attempts: number;
  maxAttempts: number;
  lockedBy: string | null;
  lockedUntil: Date | string | null;
  lastError: string | null;
  publishedAt: Date | string | null;
  createdAt: Date | string;
}

function mapRow(row: OutboxEventRow): OutboxEventRecord {
  return {
    id: row.id,
    topic: row.topic,
    payload: row.payload,
    headers: row.headers,
    partitionKey: row.partitionKey,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    lockedBy: row.lockedBy,
    lockedUntil: row.lockedUntil,
    lastError: row.lastError,
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
  };
}

/**
 * Prisma-backed OutboxStore using `FOR UPDATE SKIP LOCKED` leases so
 * concurrent vendor-service replicas never publish the same row twice.
 * `lockedUntil` doubles as the next-attempt timestamp for retried rows.
 */
export function createVendorOutboxStore(prisma: OutboxSqlClient): OutboxStore {
  return {
    async claimBatch(params: ClaimOutboxBatchParams) {
      const rows = await prisma.$queryRaw<OutboxEventRow[]>`
        WITH due AS (
          SELECT "id"
          FROM "outbox_events"
          WHERE "status" IN ('PENDING', 'PROCESSING')
            AND ("lockedUntil" IS NULL OR "lockedUntil" <= NOW())
          ORDER BY "createdAt" ASC
          LIMIT ${params.batchSize}::int
          FOR UPDATE SKIP LOCKED
        )
        UPDATE "outbox_events" o
        SET "status" = 'PROCESSING',
            "lockedBy" = ${params.workerId},
            "lockedUntil" = NOW() + (${params.leaseMs}::int * INTERVAL '1 millisecond'),
            "attempts" = o."attempts" + 1,
            "updatedAt" = NOW()
        FROM due
        WHERE o."id" = due."id"
        RETURNING o."id",
                  o."topic",
                  o."payload",
                  o."headers",
                  o."partitionKey",
                  o."status",
                  o."attempts",
                  o."maxAttempts",
                  o."lockedBy",
                  o."lockedUntil",
                  o."lastError",
                  o."publishedAt",
                  o."createdAt"
      `;
      return rows.map(mapRow);
    },

    async markPublished({ id, workerId }) {
      const affected = await prisma.$executeRaw`
        UPDATE "outbox_events"
        SET "status" = 'PUBLISHED',
            "publishedAt" = NOW(),
            "lockedBy" = NULL,
            "lockedUntil" = NULL,
            "updatedAt" = NOW()
        WHERE "id" = ${id}
          AND "status" = 'PROCESSING'
          AND "lockedBy" = ${workerId}
      `;
      return affected > 0;
    },

    async markFailed({ id, workerId, error, retryDelayMs }) {
      await prisma.$executeRaw`
        UPDATE "outbox_events"
        SET "status" = CASE
              WHEN "attempts" >= "maxAttempts" THEN 'FAILED'
              ELSE 'PENDING'
            END,
            "lastError" = ${error},
            "lockedBy" = NULL,
            "lockedUntil" = CASE
              WHEN "attempts" >= "maxAttempts" THEN NULL
              ELSE NOW() + (${retryDelayMs}::int * INTERVAL '1 millisecond')
            END,
            "updatedAt" = NOW()
        WHERE "id" = ${id}
          AND "status" = 'PROCESSING'
          AND "lockedBy" = ${workerId}
      `;
    },

    async countPending(): Promise<number> {
      const rows = await prisma.$queryRaw<Array<{ count: number | string }>>`
        SELECT COUNT(*)::int AS "count"
        FROM "outbox_events"
        WHERE "status" IN ('PENDING', 'PROCESSING')
      `;
      return Number(rows[0]?.count ?? 0);
    },
  };
}
