process.env.NODE_ENV = "test";
import assert from "node:assert/strict";
import { createOutboxRelay, type OutboxEventRecord } from "@repo/kafka";
import type { Prisma } from "@repo/vendor-db";
import { enqueueVendorOutboxEvent } from "../src/outbox/vendor-outbox.enqueue.js";
import {
  createVendorOutboxStore,
  type OutboxSqlClient,
} from "../src/outbox/vendor-outbox.store.js";

async function runVendorOutboxTests() {
  console.log("==================================================");
  console.log("   VENDOR TRANSACTIONAL OUTBOX CONTRACT SUITE     ");
  console.log("==================================================\n");

  // ────────────────────────────────────────────────────────────
  // Test 1: Enqueue builds canonical envelope inside the tx client
  // ────────────────────────────────────────────────────────────
  console.log("[Test 1] Transactional enqueue envelope & partition key");

  const insertedRows: Array<Record<string, unknown>> = [];
  const tx = {
    outboxEvent: {
      create: async (args: { data: Record<string, unknown> }) => {
        insertedRows.push(args.data);
        return args.data;
      },
    },
  } as unknown as Pick<Prisma.TransactionClient, "outboxEvent">;

  const envelope = await enqueueVendorOutboxEvent(tx, {
    topic: "vendor.escrow.credited",
    eventId: "escrow_ledger-1",
    payload: {
      eventId: "escrow_ledger-1",
      eventType: "vendor.escrow.credited",
      vendorId: "vendor-1",
      orderId: "order-42",
      netAmount: 9000,
    },
  });

  assert.equal(insertedRows.length, 1, "Expected exactly one outbox row");
  const row = insertedRows[0]!;
  assert.equal(row.id, "escrow_ledger-1");
  assert.equal(row.topic, "vendor.escrow.credited");
  // orderId precedes vendorId in derivePartitionKey, keeping escrow events
  // for one order on a single partition.
  assert.equal(row.partitionKey, "order-42");
  assert.deepEqual(row.payload, envelope.payload);

  const headers = row.headers as Record<string, string>;
  assert.equal(headers["x-event-id"], "escrow_ledger-1");
  assert.equal(headers["x-outbox-mechanism"], "polling");

  // Vendor lifecycle events fall back to vendorId as partition key
  await enqueueVendorOutboxEvent(tx, {
    topic: "vendor.verified",
    payload: { vendorId: "vendor-7", verifiedAt: "2026-12-26T00:00:00.000Z" },
  });
  assert.equal(insertedRows.length, 2);
  assert.equal(insertedRows[1]!.partitionKey, "vendor-7");
  assert.ok(
    String(insertedRows[1]!.id).startsWith("ob_"),
    "Generated outbox id must carry the ob_ prefix",
  );
  console.log(
    "  ✓ Envelope persisted with derived partition key & trace headers",
  );

  // ────────────────────────────────────────────────────────────
  // Test 2: Prisma store claims rows with SKIP LOCKED leases
  // ────────────────────────────────────────────────────────────
  console.log("\n[Test 2] Prisma store claimBatch lease semantics");

  const rawCalls: Array<{ sql: string; values: unknown[] }> = [];
  const execCalls: Array<{ sql: string; values: unknown[] }> = [];
  const lockedUntil = new Date("2026-12-26T00:00:30.000Z");

  const rawRow: OutboxEventRecord = {
    id: "ob_claim_1",
    topic: "vendor.registered",
    payload: { vendorId: "vendor-9" },
    headers: { "x-event-id": "ob_claim_1" },
    partitionKey: "vendor-9",
    status: "PROCESSING",
    attempts: 1,
    maxAttempts: 10,
    lockedBy: "worker-a",
    lockedUntil,
    lastError: null,
    publishedAt: null,
    createdAt: new Date("2026-12-26T00:00:00.000Z"),
  };

  let executeAffected = 1;
  const sqlClient = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join(" ? ");
      rawCalls.push({ sql, values });
      if (sql.includes("COUNT(*)")) {
        return [{ count: 2 }];
      }
      return [rawRow];
    },
    $executeRaw: async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      execCalls.push({ sql: strings.join(" ? "), values });
      return executeAffected;
    },
  } as unknown as OutboxSqlClient;

  const store = createVendorOutboxStore(sqlClient);

  const claimed = await store.claimBatch({
    batchSize: 25,
    leaseMs: 30_000,
    workerId: "worker-a",
  });

  const claimSql = rawCalls[0]?.sql ?? "";
  assert.match(
    claimSql,
    /FOR UPDATE SKIP LOCKED/,
    "claimBatch must serialize concurrent replicas with SKIP LOCKED",
  );
  assert.match(claimSql, /"attempts" = o\."attempts" \+ 1/);
  assert.deepEqual(rawCalls[0]?.values, [25, "worker-a", 30_000]);
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0]?.id, "ob_claim_1");
  assert.equal(claimed[0]?.lockedBy, "worker-a");
  assert.equal(claimed[0]?.partitionKey, "vendor-9");
  console.log("  ✓ claimBatch leases rows atomically and maps them to records");

  const pendingCount = await store.countPending?.();
  assert.equal(pendingCount, 2);
  const countSql = rawCalls[rawCalls.length - 1]?.sql ?? "";
  assert.match(countSql, /COUNT\(\*\)::int/);
  assert.match(countSql, /"status" IN \('PENDING', 'PROCESSING'\)/);
  console.log(
    "  ✓ countPending reports unpublished backlog for Prometheus gauge",
  );

  // ────────────────────────────────────────────────────────────
  // Test 3: markPublished / markFailed honor the lease owner
  // ────────────────────────────────────────────────────────────
  console.log("\n[Test 3] Lease-guarded state transitions");

  const published = await store.markPublished({
    id: "ob_claim_1",
    workerId: "worker-a",
  });
  assert.equal(published, true);
  const publishSql = execCalls[0]?.sql ?? "";
  assert.match(publishSql, /"status" = 'PUBLISHED'/);
  assert.match(publishSql, /"lockedBy" =\s+\?/);
  assert.deepEqual(execCalls[0]?.values, ["ob_claim_1", "worker-a"]);

  executeAffected = 0;
  const lostLease = await store.markPublished({
    id: "ob_claim_1",
    workerId: "worker-b",
  });
  assert.equal(
    lostLease,
    false,
    "markPublished must return false when the lease was superseded",
  );

  await store.markFailed({
    id: "ob_claim_1",
    workerId: "worker-a",
    error: "broker unavailable",
    retryDelayMs: 7500,
  });
  const failSql = execCalls[execCalls.length - 1]?.sql ?? "";
  assert.match(failSql, /WHEN "attempts" >= "maxAttempts" THEN 'FAILED'/);
  assert.deepEqual(execCalls[execCalls.length - 1]?.values, [
    "broker unavailable",
    7500,
    "ob_claim_1",
    "worker-a",
  ]);
  console.log("  ✓ markPublished/markFailed enforce worker lease ownership");

  // ────────────────────────────────────────────────────────────
  // Test 4: Relay publishes claimed rows and marks them PUBLISHED
  // ────────────────────────────────────────────────────────────
  console.log("\n[Test 4] Relay drains claimed outbox rows to Kafka");

  const sent: Array<{
    topic: string;
    message: unknown;
    options?: unknown;
  }> = [];
  const publishedIds: string[] = [];

  const relay = createOutboxRelay({
    serviceName: "vendor-service",
    workerId: "worker-test",
    store: {
      claimBatch: async () => [rawRow],
      markPublished: async ({ id }) => {
        publishedIds.push(id);
        return true;
      },
      markFailed: async () => {
        throw new Error("markFailed should not be called on success");
      },
    } as Parameters<typeof createOutboxRelay>[0]["store"],
    producer: {
      send: async (topic: string, message: unknown, options?: unknown) => {
        sent.push({ topic, message, options });
      },
    } as Parameters<typeof createOutboxRelay>[0]["producer"],
    batchSize: 1,
    maxBatchesPerSweep: 1,
  });

  const count = await relay.sweepOnce();
  assert.equal(count, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.topic, "vendor.registered");
  assert.deepEqual(sent[0]?.message, {
    value: { vendorId: "vendor-9" },
  });
  const sendOptions = sent[0]?.options as {
    key?: string;
    headers?: Record<string, string>;
  };
  assert.equal(sendOptions.key, "vendor-9");
  assert.equal(sendOptions.headers?.["x-outbox-service"], "vendor-service");
  assert.equal(sendOptions.headers?.["x-outbox-mechanism"], "polling");
  assert.deepEqual(publishedIds, ["ob_claim_1"]);
  console.log("  ✓ Relay publishes with partition key and marks row PUBLISHED");

  console.log("\n==================================================");
  console.log("  ALL VENDOR OUTBOX TESTS PASSED                   ");
  console.log("==================================================\n");
}

runVendorOutboxTests().catch((err) => {
  console.error("Vendor outbox test execution failed:", err);
  process.exit(1);
});
