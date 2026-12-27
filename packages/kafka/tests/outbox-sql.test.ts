import assert from "node:assert/strict";
import {
  createMysqlOutboxExecutor,
  createMysqlOutboxStore,
  createPostgresOutboxStore,
  createPrismaOutboxExecutor,
  enqueueMysqlOutboxEvent,
  enqueuePostgresOutboxEvent,
  type MysqlConnectionLike,
  type MysqlPoolLike,
  type OutboxSqlExecutor,
  type OutboxSqlResult,
} from "../src/index";

type RecordedQuery = { sql: string; params?: readonly unknown[] };

function createRecordingExecutor(
  handler: (sql: string, params?: readonly unknown[]) => OutboxSqlResult,
): OutboxSqlExecutor & { queries: RecordedQuery[] } {
  const queries: RecordedQuery[] = [];
  return {
    queries,
    query: (async (
      sql: string,
      params?: readonly unknown[],
    ): Promise<OutboxSqlResult> => {
      queries.push({ sql, params });
      return handler(sql, params);
    }) as OutboxSqlExecutor["query"],
  };
}

function pgRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "ob_1",
    topic: "test.event",
    payload: { orderId: "ord_1" },
    headers: { "x-event-id": "ob_1" },
    partition_key: "ord_1",
    status: "PROCESSING",
    attempts: 1,
    max_attempts: 10,
    locked_by: "worker-1",
    locked_until: new Date(),
    last_error: null,
    published_at: null,
    created_at: new Date(),
    ...overrides,
  };
}

async function runTests() {
  console.log("==================================================");
  console.log("   SQL Outbox Store Contract Tests                ");
  console.log("==================================================");

  // ── PostgreSQL store ────────────────────────────────────────────────────
  {
    const executor = createRecordingExecutor((sql) => {
      if (sql.includes("WITH due AS")) {
        return { rows: [pgRow()], rowCount: 1 };
      }
      if (sql.includes("status = 'PUBLISHED'")) {
        return { rowCount: 1 };
      }
      if (sql.includes("COUNT(*)")) {
        return { rows: [{ count: 4 }] };
      }
      return { rowCount: 1 };
    });
    const store = createPostgresOutboxStore(executor);

    const claimed = await store.claimBatch({
      batchSize: 10,
      leaseMs: 30_000,
      workerId: "worker-1",
    });
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0]?.partitionKey, "ord_1");
    assert.equal(claimed[0]?.maxAttempts, 10);
    const claimQuery = executor.queries[0]!;
    assert.match(claimQuery.sql, /FOR UPDATE SKIP LOCKED/);
    assert.deepEqual(claimQuery.params, [10, "worker-1", 30_000]);

    const published = await store.markPublished({
      id: "ob_1",
      workerId: "worker-1",
    });
    assert.equal(published, true);

    await store.markFailed({
      id: "ob_1",
      workerId: "worker-1",
      error: "broker unavailable",
      retryDelayMs: 5_000,
    });
    assert.equal(executor.queries.length, 3);

    assert.equal(await store.countPending?.(), 4);
    console.log(
      "  ✓ PostgreSQL store claims, publishes, retries and reports backlog",
    );
  }

  // ── PostgreSQL enqueue envelope ─────────────────────────────────────────
  {
    const executor = createRecordingExecutor(() => ({ rowCount: 1 }));
    const envelope = await enqueuePostgresOutboxEvent(executor, {
      topic: "wishlist.created",
      payload: { wishlistId: "wl_1", userId: "user_1" },
    });
    assert.equal(envelope.partitionKey, "user_1");
    const insert = executor.queries[0]!;
    assert.match(insert.sql, /INSERT INTO outbox_events/);
    assert.equal(insert.params?.[1], "wishlist.created");
    assert.equal(typeof insert.params?.[2], "string");
    assert.equal(JSON.parse(String(insert.params?.[2])).userId, "user_1");
    assert.equal(
      JSON.parse(String(insert.params?.[3]))["x-event-id"],
      envelope.id,
    );
    console.log(
      "  ✓ PostgreSQL enqueue writes envelope payload, headers and partition key",
    );
  }

  // ── Prisma raw executor routing ─────────────────────────────────────────
  {
    const calls: Array<{ kind: "query" | "execute"; sql: string }> = [];
    const executor = createPrismaOutboxExecutor({
      async $queryRawUnsafe<T>(sql: string): Promise<T> {
        calls.push({ kind: "query", sql });
        return [{ id: "ob_1" }] as T;
      },
      async $executeRawUnsafe(sql: string): Promise<number> {
        calls.push({ kind: "execute", sql });
        return 2;
      },
    });

    const selectResult = await executor.query(
      "WITH due AS (SELECT 1) SELECT * FROM due",
    );
    assert.equal(selectResult.rows?.length, 1);
    const updateResult = await executor.query(
      "UPDATE outbox_events SET status = 'PUBLISHED' WHERE id = $1",
      ["ob_1"],
    );
    assert.equal(updateResult.rowCount, 2);
    assert.equal(calls[0]?.kind, "query");
    assert.equal(calls[1]?.kind, "execute");
    console.log(
      "  ✓ Prisma executor routes SELECT/WITH to queryRaw and mutations to executeRaw",
    );
  }

  // ── MySQL store and enqueue ─────────────────────────────────────────────
  {
    const executor = createRecordingExecutor((sql) => {
      if (sql.includes("SELECT id, topic")) {
        return {
          rows: [
            pgRow({ id: "ob_1", payload: JSON.stringify({ orderId: "o1" }) }),
            pgRow({ id: "ob_2", status: "PROCESSING", attempts: 1 }),
          ],
        };
      }
      if (sql.startsWith("SELECT id")) {
        return { rows: [{ id: "ob_1" }, { id: "ob_2" }] };
      }
      if (sql.includes("status = 'PUBLISHED'")) {
        return { affectedRows: 1 };
      }
      if (sql.includes("COUNT(*)")) {
        return { rows: [{ count: 7 }] };
      }
      return { affectedRows: 1 };
    });

    const store = createMysqlOutboxStore(executor);
    const claimed = await store.claimBatch({
      batchSize: 5,
      leaseMs: 30_000,
      workerId: "worker-1",
    });
    assert.equal(claimed.length, 2);
    assert.deepEqual(claimed[0]?.payload, { orderId: "o1" });
    const claimSelect = executor.queries[0]!;
    assert.match(claimSelect.sql, /FOR UPDATE SKIP LOCKED/);
    const claimUpdate = executor.queries[1]!;
    assert.match(
      claimUpdate.sql,
      /DATE_ADD\(NOW\(3\), INTERVAL \? MICROSECOND\)/,
    );
    assert.deepEqual(claimUpdate.params, [
      "worker-1",
      30_000_000,
      "ob_1",
      "ob_2",
    ]);

    assert.equal(
      await store.markPublished({ id: "ob_1", workerId: "worker-1" }),
      true,
    );
    await store.markFailed({
      id: "ob_1",
      workerId: "worker-1",
      error: "timeout",
      retryDelayMs: 5_000,
    });
    const failedQuery = executor.queries.at(-1)!;
    assert.match(failedQuery.sql, /IF\(attempts >= max_attempts/);
    assert.deepEqual(failedQuery.params, [
      "timeout",
      5_000_000,
      "ob_1",
      "worker-1",
    ]);
    assert.equal(await store.countPending?.(), 7);

    const enqueueEnvelope = await enqueueMysqlOutboxEvent(executor, {
      topic: "tax.calculation.completed",
      payload: { calculationId: "calc_1", orderId: "ord_9" },
    });
    assert.equal(enqueueEnvelope.partitionKey, "ord_9");
    const insert = executor.queries.at(-1)!;
    assert.match(insert.sql, /VALUES \(\?, \?, \?, \?, \?, 'PENDING', 0, \?\)/);
    console.log(
      "  ✓ MySQL store claims in a transaction and enqueues with ? placeholders",
    );
  }

  // ── mysql2 pool adapter ─────────────────────────────────────────────────
  {
    const statements: string[] = [];
    const connection: MysqlConnectionLike = {
      async query(sql: string) {
        statements.push(sql);
        if (sql.includes("SELECT id, topic")) {
          return [[pgRow({ id: "ob_1" })], []];
        }
        if (sql.includes("FOR UPDATE SKIP LOCKED")) {
          return [[{ id: "ob_1" }], []];
        }
        return [{ affectedRows: 1 }, []];
      },
      async beginTransaction() {
        statements.push("BEGIN");
      },
      async commit() {
        statements.push("COMMIT");
      },
      async rollback() {
        statements.push("ROLLBACK");
      },
      release() {
        statements.push("RELEASE");
      },
    };
    const pool: MysqlPoolLike = {
      async query() {
        return [{ affectedRows: 1 }, []];
      },
      async getConnection() {
        return connection;
      },
    };
    const executor = createMysqlOutboxExecutor(pool);
    const store = createMysqlOutboxStore(executor);
    const claimed = await store.claimBatch({
      batchSize: 1,
      leaseMs: 1_000,
      workerId: "w",
    });
    assert.equal(claimed.length, 1);
    assert.ok(statements.includes("BEGIN"));
    assert.ok(statements.includes("COMMIT"));
    assert.ok(statements.includes("RELEASE"));
    console.log(
      "  ✓ mysql2 pool adapter wraps claims in BEGIN/COMMIT and releases connections",
    );
  }

  console.log("ALL SQL OUTBOX TESTS PASSED");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
