import assert from "node:assert/strict";
import { COMMISSION_TOPICS } from "@repo/types";
import { enqueueCommissionOutboxEvent } from "../src/outbox/commission-outbox.js";
import { createCommissionOutboxStore } from "../src/outbox/outbox.store.js";

console.log("Starting commission-service outbox contract tests...");

// 1. Enqueue helper writes canonical outbox rows (topic, payload, key, headers)
{
  const captured: Array<Record<string, unknown>> = [];
  const fakeClient = {
    insert: () => ({
      values: async (row: Record<string, unknown>) => {
        captured.push(row);
        return [];
      },
    }),
  } as any;

  const calculated = await enqueueCommissionOutboxEvent(fakeClient, {
    topic: COMMISSION_TOPICS.CALCULATED,
    payload: {
      calculationId: "calc_evt_01",
      orderId: "ord_evt_01",
      sellerId: "seller_evt_01",
      currency: "PKR",
      subtotal: 1000,
      totalCommission: 80,
      netSellerPayout: 920,
      lineItems: [],
    },
  });
  assert.equal(captured[0]?.topic, "commission.calculated");
  assert.equal(captured[0]?.partitionKey, "ord_evt_01");
  const calculatedHeaders = captured[0]?.headers as Record<string, string>;
  assert.equal(calculatedHeaders["x-event-id"], calculated.id);
  assert.equal(calculatedHeaders["x-outbox-mechanism"], "polling");

  const accrued = await enqueueCommissionOutboxEvent(fakeClient, {
    topic: COMMISSION_TOPICS.ACCRUED,
    payload: {
      calculationId: "calc_evt_02",
      orderId: "ord_evt_02",
      sellerId: "seller_evt_02",
      currency: "PKR",
      subtotal: 5000,
      totalCommission: 400,
      netSellerPayout: 4600,
    },
  });
  assert.equal(captured[1]?.topic, "commission.accrued");
  assert.equal(captured[1]?.partitionKey, "ord_evt_02");
  assert.ok(accrued.id.startsWith("ob_"));

  const adjusted = await enqueueCommissionOutboxEvent(fakeClient, {
    topic: COMMISSION_TOPICS.ADJUSTED,
    payload: {
      adjustmentId: "adj_evt_01",
      calculationId: "calc_evt_02",
      orderId: "ord_evt_02",
      sellerId: "seller_evt_02",
      adjustmentType: "RETURN_REFUND",
      amountAdjusted: 40,
      remainingCommission: 360,
      reason: "return",
    },
  });
  assert.equal(captured[2]?.topic, "commission.adjusted");
  assert.equal(
    (captured[2]?.payload as Record<string, unknown>).amountAdjusted,
    40,
  );
  assert.equal(adjusted.partitionKey, "ord_evt_02");

  await enqueueCommissionOutboxEvent(fakeClient, {
    topic: COMMISSION_TOPICS.REVERSED,
    payload: {
      calculationId: "calc_evt_02",
      orderId: "ord_evt_02",
      sellerId: "seller_evt_02",
      totalReversedAmount: 400,
      reason: "order_cancelled",
    },
  });
  assert.equal(captured[3]?.topic, "commission.reversed");
  assert.equal(captured[3]?.partitionKey, "ord_evt_02");
  console.log("  ✓ commission.* outbox envelopes carry topic/key/headers");
}

// 2. PostgreSQL store uses FOR UPDATE SKIP LOCKED leases and maps rows
{
  const queries: Array<{ text: string; values: unknown[] }> = [];
  const row = {
    id: "ob_row_1",
    topic: "commission.accrued",
    payload: { orderId: "ord_row_1" },
    headers: { "x-event-id": "ob_row_1" },
    partition_key: "ord_row_1",
    status: "PROCESSING",
    attempts: 1,
    max_attempts: 10,
    locked_by: "worker-a",
    locked_until: new Date(Date.now() + 30_000),
    last_error: null,
    published_at: null,
    created_at: new Date(),
  };
  const stubPool = {
    query: async (text: string, values?: unknown[]) => {
      queries.push({ text, values: values ?? [] });
      if (text.includes("RETURNING")) {
        return { rows: [row], rowCount: 1 };
      }
      if (text.includes("SELECT COUNT(*)")) {
        return { rows: [{ count: 3 }], rowCount: 1 };
      }
      if (text.includes("SET status = 'PUBLISHED'")) {
        return {
          rows: [],
          rowCount:
            values?.[0] === "ob_row_1" && values?.[1] === "worker-a" ? 1 : 0,
        };
      }
      return { rows: [], rowCount: 1 };
    },
  } as any;

  const store = createCommissionOutboxStore(stubPool);
  const batch = await store.claimBatch({
    batchSize: 10,
    leaseMs: 5000,
    workerId: "worker-a",
  });
  assert.equal(batch.length, 1);
  assert.equal(batch[0]?.partitionKey, "ord_row_1");
  assert.equal(batch[0]?.attempts, 1);
  assert.match(queries[0]?.text ?? "", /FOR UPDATE SKIP LOCKED/);
  assert.deepEqual(queries[0]?.values, [10, "worker-a", 5000]);

  assert.equal(
    await store.markPublished({ id: "ob_row_1", workerId: "worker-a" }),
    true,
  );
  assert.equal(
    await store.markPublished({ id: "ob_row_1", workerId: "worker-other" }),
    false,
  );

  await store.markFailed({
    id: "ob_row_1",
    workerId: "worker-a",
    error: "broker unavailable",
    retryDelayMs: 1234,
  });
  assert.equal(queries[queries.length - 1]?.values?.[3], 1234);

  assert.equal(await store.countPending?.(), 3);
  const countQuery = queries[queries.length - 1]?.text ?? "";
  assert.match(countQuery, /status IN \('PENDING', 'PROCESSING'\)/);
  console.log(
    "  ✓ PostgreSQL outbox store lease/claim/retry contract verified",
  );
}

console.log("ALL COMMISSION OUTBOX TESTS PASSED");
process.exit(0);
