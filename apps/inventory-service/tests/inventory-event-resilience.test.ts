import assert from "node:assert";
import {
  confirmInventoryReservation,
  confirmReservationsByReference,
  releaseReservationsByReference,
  prisma,
  ReservationAlreadyConfirmedError,
  InventoryReservationStatus,
  InventoryItemStatus,
} from "@repo/inventory-db";
import {
  handlePaymentSuccessfulEvent,
  isLegacyStripeFallbackAllowed,
} from "../src/workers/inventory-event.consumer.js";
import {
  processInventoryOutboxBatch,
  type InventoryOutboxRecord,
  type InventoryOutboxStore,
} from "../src/outbox/inventory-outbox.js";

function makeMockReservation(id: string, referenceId: string) {
  return {
    id,
    inventoryItemId: "item_1",
    userId: "usr_1",
    quantity: 2,
    status: InventoryReservationStatus.RESERVED,
    referenceType: "STRIPE_CHECKOUT",
    referenceId,
    expiresAt: new Date(Date.now() + 60_000),
    inventoryItem: {
      id: "item_1",
      productId: 101,
      variantId: "red-m",
      warehouseId: "wh_1",
      quantity: 10,
      availableQuantity: 8,
      reservedQuantity: 2,
      soldQuantity: 0,
      reorderPoint: 1,
      status: InventoryItemStatus.ACTIVE,
      version: 1,
    },
  };
}

async function runInventoryEventResilienceTests() {
  console.log(
    "=== Inventory Atomic Outbox, Failure-Injection & Attestation Tests ===",
  );

  const origFindMany = prisma.inventoryReservation.findMany;
  const origTransaction = prisma.$transaction;

  try {
    // 1. Transient PostgreSQL error inside confirmReservationsByReference MUST propagate
    (prisma.inventoryReservation as any).findMany = async () => [
      { id: "res_transient_1", userId: "usr_1", referenceId: "cs_transient_1" },
    ];
    (prisma as any).$transaction = async () => {
      const dbErr = new Error(
        "Connection terminated unexpectedly (ECONNRESET)",
      );
      (dbErr as any).code = "P2024";
      throw dbErr;
    };

    await assert.rejects(
      () => confirmReservationsByReference("cs_transient_1", "usr_1"),
      /Connection terminated unexpectedly/,
      "Transient DB error MUST propagate out of confirmReservationsByReference",
    );
    console.log(
      "  ✓ Transient PostgreSQL error propagates out of confirmReservationsByReference",
    );

    // 2. Transient PostgreSQL error inside releaseReservationsByReference MUST also propagate
    await assert.rejects(
      () => releaseReservationsByReference("cs_transient_1", "usr_1"),
      /Connection terminated unexpectedly/,
      "Transient DB error MUST propagate out of releaseReservationsByReference",
    );
    console.log(
      "  ✓ Transient PostgreSQL error propagates out of releaseReservationsByReference",
    );

    // 3. Deterministic terminal domain error (already confirmed) IS skipped safely
    (prisma as any).$transaction = async () => {
      throw new ReservationAlreadyConfirmedError("res_transient_1");
    };
    const skipped = await confirmReservationsByReference(
      "cs_transient_1",
      "usr_1",
    );
    assert.deepStrictEqual(skipped, []);
    console.log(
      "  ✓ Deterministic ReservationAlreadyConfirmedError skipped cleanly",
    );

    // 4. ATOMIC INVARIANT: Outbox write failure inside prisma.$transaction MUST roll back confirmation
    const mockRes = makeMockReservation("res_atomic_1", "cs_atomic_1");
    let txAborted = false;
    (prisma as any).$transaction = async (
      fn: (tx: Record<string, unknown>) => Promise<unknown>,
    ) => {
      const tx = {
        inventoryReservation: {
          findUnique: async () => mockRes,
          updateMany: async () => ({ count: 1 }),
          findUniqueOrThrow: async () => ({
            ...mockRes,
            status: InventoryReservationStatus.CONFIRMED,
          }),
        },
        inventoryItem: {
          update: async () => ({
            ...mockRes.inventoryItem,
            reservedQuantity: 0,
            soldQuantity: 2,
          }),
        },
        inventoryMovement: {
          create: async () => ({ id: "mov_1" }),
        },
        outboxEvent: {
          create: async () => {
            throw new Error("outbox_events disk full / serialization failure");
          },
        },
      };
      try {
        return await fn(tx);
      } catch (err) {
        txAborted = true;
        throw err;
      }
    };

    await assert.rejects(
      () =>
        confirmInventoryReservation("res_atomic_1", "usr_1", {
          referenceId: "cs_atomic_1",
          referenceType: "STRIPE_CHECKOUT",
        }),
      /outbox_events disk full/,
      "Outbox persistence error MUST NOT be swallowed; transaction must abort atomically",
    );
    assert.strictEqual(txAborted, true);
    console.log(
      "  ✓ Outbox write failure aborts confirmation transaction (never sold without durable event)",
    );

    // 5. Atomic confirmation persists stable `eventId: inv_sold:<id>` in same tx + Kafka outage replay
    const outboxRows: InventoryOutboxRecord[] = [];
    (prisma as any).$transaction = async (
      fn: (tx: Record<string, unknown>) => Promise<unknown>,
    ) => {
      const tx = {
        inventoryReservation: {
          findUnique: async () => mockRes,
          updateMany: async () => ({ count: 1 }),
          findUniqueOrThrow: async () => ({
            ...mockRes,
            status: InventoryReservationStatus.CONFIRMED,
          }),
        },
        inventoryItem: {
          update: async () => ({
            ...mockRes.inventoryItem,
            reservedQuantity: 0,
            soldQuantity: 2,
          }),
        },
        inventoryMovement: {
          create: async () => ({ id: "mov_2" }),
        },
        outboxEvent: {
          create: async ({ data }: { data: Record<string, unknown> }) => {
            outboxRows.push({
              id: `row_${outboxRows.length + 1}`,
              aggregatetype: String(data.aggregatetype),
              aggregateid: String(data.aggregateid),
              type: String(data.type),
              payload: data.payload,
              createdAt: new Date(),
            });
          },
        },
      };
      return fn(tx);
    };

    await confirmInventoryReservation("res_atomic_1", "usr_1", {
      referenceId: "cs_atomic_1",
      referenceType: "STRIPE_CHECKOUT",
    });
    assert.strictEqual(outboxRows.length, 1);
    assert.strictEqual(outboxRows[0]!.type, "inventory.stock.sold");
    assert.strictEqual(outboxRows[0]!.aggregateid, "cs_atomic_1");
    assert.strictEqual(
      (outboxRows[0]!.payload as { eventId?: string }).eventId,
      "inv_sold:res_atomic_1",
    );

    // Simulate Kafka outage during first relay sweep, then broker recovery on second sweep
    const store: InventoryOutboxStore = {
      async createEvent() {},
      async findPending() {
        return [...outboxRows];
      },
      async deleteById(id) {
        const idx = outboxRows.findIndex((r) => r.id === id);
        if (idx >= 0) outboxRows.splice(idx, 1);
      },
      async deleteOlderThan() {
        return 0;
      },
    };

    const outageCount = await processInventoryOutboxBatch(50, {
      store,
      cdcMode: false,
      kafkaProducer: {
        send: async () => {
          throw new Error("Kafka broker unreachable");
        },
      },
    });
    assert.strictEqual(outageCount, 0);
    assert.strictEqual(
      outboxRows.length,
      1,
      "Outbox row MUST remain durable during Kafka outage",
    );

    const relayedHeaders: Array<Record<string, string | Buffer> | undefined> =
      [];
    const recoveredCount = await processInventoryOutboxBatch(50, {
      store,
      cdcMode: false,
      kafkaProducer: {
        send: async (_topic, _msg, opts) => {
          relayedHeaders.push(opts?.headers);
        },
      },
    });
    assert.strictEqual(recoveredCount, 1);
    assert.strictEqual(outboxRows.length, 0);
    assert.strictEqual(
      relayedHeaders[0]?.["x-event-id"],
      "inv_sold:res_atomic_1",
    );
    console.log(
      "  ✓ Atomic outbox commit survives Kafka outage & replays with stable x-event-id",
    );

    // 6. Partial confirmation failure-injection: res-1 succeeds, res-2 throws transient DB error
    let callNum = 0;
    (prisma.inventoryReservation as any).findMany = async () => [
      { id: "res_partial_1", userId: "usr_1", referenceId: "cs_partial_1" },
      { id: "res_partial_2", userId: "usr_1", referenceId: "cs_partial_1" },
    ];
    (prisma as any).$transaction = async () => {
      callNum++;
      if (callNum === 1) {
        return {
          ...makeMockReservation("res_partial_1", "cs_partial_1"),
          status: InventoryReservationStatus.CONFIRMED,
        };
      }
      throw new Error("PG deadlock / connection drop on second reservation");
    };
    await assert.rejects(
      () => confirmReservationsByReference("cs_partial_1", "usr_1"),
      /connection drop on second reservation/,
      "Partial confirmation transient error MUST propagate so Kafka retries remaining reservations",
    );
    console.log(
      "  ✓ Partial reservation confirmation transient DB failure propagates for safe retry",
    );

    // 7. Strict attestation policy: default & production NEVER invoke synchronous Stripe HTTP fallback
    assert.strictEqual(
      isLegacyStripeFallbackAllowed({ NODE_ENV: "production" }),
      false,
    );
    assert.strictEqual(
      isLegacyStripeFallbackAllowed({
        NODE_ENV: "production",
        REQUIRE_PAYMENT_ATTESTATION: "true",
        ALLOW_LEGACY_UNATTESTED_STRIPE_FALLBACK: "true",
      }),
      false,
    );
    assert.strictEqual(
      isLegacyStripeFallbackAllowed({
        ALLOW_LEGACY_UNATTESTED_STRIPE_FALLBACK: "true",
      }),
      true,
    );

    let stripeCalled = false;
    const routedTopics: string[] = [];
    const unattestedResult = await handlePaymentSuccessfulEvent(
      {
        sessionId: "cs_unattested_1",
        userId: "usr_1",
        amount: 1000,
        currency: "usd",
      } as any,
      {
        env: { NODE_ENV: "production" },
        verifyStripeSession: async () => {
          stripeCalled = true;
          return { verified: true };
        },
        publishEventDurably: async (topic) => {
          routedTopics.push(topic);
          return "outbox";
        },
      },
    );
    assert.strictEqual(stripeCalled, false);
    assert.strictEqual(unattestedResult.status, "routed_unattested");
    assert.deepStrictEqual(routedTopics, ["payment.successful.unattested"]);
    console.log(
      "  ✓ Unattested payment.successful never calls Stripe in production & routes to payment.successful.unattested",
    );

    // 8. Valid attested event confirms + triggers outbox flush without touching Stripe
    let flushedCalls = 0;
    const attestedResult = await handlePaymentSuccessfulEvent(
      {
        sessionId: "cs_attested_1",
        userId: "usr_1",
        amount: 1000,
        currency: "usd",
        attestation: {
          alg: "HMAC-SHA256",
          sig: "mock",
          ts: Date.now(),
          issuer: "payment-service",
        },
      } as any,
      {
        env: { NODE_ENV: "production" },
        verifyAttestation: () => ({ verified: true }),
        verifyStripeSession: async () => {
          throw new Error("Stripe must NEVER be called for attested events");
        },
        confirmByReference: async () => [
          {
            ...makeMockReservation("res_att_1", "cs_attested_1"),
            status: InventoryReservationStatus.CONFIRMED,
          } as any,
        ],
        invalidateCache: async () => {},
        flushOutboxNow: async () => {
          flushedCalls++;
          return 1;
        },
      },
    );
    assert.strictEqual(attestedResult.status, "confirmed");
    assert.strictEqual(attestedResult.confirmedCount, 1);
    assert.strictEqual(flushedCalls, 1);
    console.log(
      "  ✓ Valid attested event confirms atomically & triggers outbox flush with zero Stripe calls",
    );

    // 9. Duplicate payment.successful after crash/confirmation returns already_confirmed (never NOT_FOUND)
    let emittedFailure = false;
    let dupFlushCalls = 0;
    const dupResult = await handlePaymentSuccessfulEvent(
      {
        sessionId: "cs_attested_1",
        userId: "usr_1",
        attestation: {
          alg: "HMAC-SHA256",
          sig: "mock",
          ts: Date.now(),
          issuer: "payment-service",
        },
      } as any,
      {
        env: { NODE_ENV: "production" },
        verifyAttestation: () => ({ verified: true }),
        confirmByReference: async () => [],
        findConfirmedByReference: async () => [
          {
            ...makeMockReservation("res_att_1", "cs_attested_1"),
            status: InventoryReservationStatus.CONFIRMED,
          } as any,
        ],
        flushOutboxNow: async () => {
          dupFlushCalls++;
          return 0;
        },
        publishEventDurably: async () => {
          emittedFailure = true;
          return "published";
        },
      },
    );
    assert.strictEqual(dupResult.status, "already_confirmed");
    assert.strictEqual(emittedFailure, false);
    assert.strictEqual(dupFlushCalls, 1);
    console.log(
      "  ✓ Duplicate payment.successful after crash triggers outbox flush without emitting NOT_FOUND",
    );
  } finally {
    (prisma.inventoryReservation as any).findMany = origFindMany;
    (prisma as any).$transaction = origTransaction;
  }

  console.log("=== ALL INVENTORY EVENT RESILIENCE TESTS PASSED ===");
}

runInventoryEventResilienceTests()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error("Test failed:", err);
    process.exit(1);
  });
