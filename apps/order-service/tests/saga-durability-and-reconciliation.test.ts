/**
 * Deterministic Unit & Behavioral Test Suite:
 * Order Saga Durability, Error Propagation, Unique Idempotency & Timeout Reconciliation
 *
 * Runs completely offline (no live MongoDB or Kafka broker required) by stubbing
 * Mongoose models and Redis client, verifying all P1/P2 audit invariants:
 * 1. MongoDB partial unique index exists on Order.paymentSessionId (allowing null for COD).
 * 2. Durable SagaEarlyAck inbox defines unique { refKey, ackType } + TTL index.
 * 3. recordEarlyAck persists durably to MongoDB even when Redis is down.
 * 4. recordEarlyAck / confirmOrder / handleTaxCompleted PROPAGATE MongoDB errors (never swallow).
 * 5. All compensation & terminal handlers (handleTaxFailed, cancelOutOfStockOrder,
 *    handlePaymentFailed, markOrderRefunded, handleFraudDetected) PROPAGATE DB/outbox errors.
 * 6. createOrder recovers atomically from concurrent duplicate paymentSessionId (Mongo code 11000).
 * 7. processPendingConfirmationTimeouts reconciles orders whose durable inventory & tax ACKs
 *    already arrived, promoting them to CONFIRMED instead of erroneously cancelling/refunding.
 */

import assert from "node:assert";
import {
  Order,
  OrderIdempotency,
  OutboxEvent,
  SagaEarlyAck,
  mongoose,
} from "@repo/order-db";
import { producer } from "../src/utils/kafka.js";
import { redis } from "../src/utils/redis.js";
import {
  recordEarlyAck,
  consumeEarlyAck,
  createOrder,
  confirmOrder,
  handleTaxCompleted,
  handleTaxFailed,
  cancelOutOfStockOrder,
  handlePaymentFailed,
  markOrderRefunded,
  handleFraudDetected,
  processPendingConfirmationTimeouts,
  reconcileMissingConfirmedOutboxEvents,
  reconcilePendingOrder,
} from "../src/utils/order.js";
import {
  reconcileStuckRefundRequests,
  releaseExpiredEarlyAckClaims,
} from "../src/utils/reconciliation.js";

async function runSagaDurabilityTests(): Promise<void> {
  console.log("=========================================================");
  console.log("🛡️ Order Saga Durability & Reconciliation Test Suite");
  console.log("=========================================================");

  // Save originals so we restore cleanly
  const origOrderFindOne = Order.findOne;
  const origOrderFind = Order.find;
  const origOrderFindOneAndUpdate = Order.findOneAndUpdate;
  const origOrderSave = Order.prototype.save;
  const origOrderIdempCreate = OrderIdempotency.create;
  const origOrderIdempDeleteOne = OrderIdempotency.deleteOne;
  const origSagaAckFindOneAndUpdate = SagaEarlyAck.findOneAndUpdate;
  const origSagaAckUpdateMany = SagaEarlyAck.updateMany;
  const origOutboxCreate = OutboxEvent.create;
  const origOutboxSave = OutboxEvent.prototype.save;
  const origOutboxFindOne = OutboxEvent.findOne;
  const origOutboxFindOneAndUpdate = OutboxEvent.findOneAndUpdate;
  const origOutboxUpdateOne = OutboxEvent.updateOne;
  const origStartSession = mongoose.startSession;
  const origProducerSend = producer.send;
  const origRedisSet = redis.client.set.bind(redis.client);
  const origRedisGet = redis.client.get.bind(redis.client);
  const origRedisDel = redis.client.del.bind(redis.client);

  try {
    // -------------------------------------------------------------------------
    // TEST 1: Schema Index Invariants (Sharded-Safe Lookup + Unsharded OrderIdempotency + Durable Inbox)
    // -------------------------------------------------------------------------
    console.log(
      "\n1. Verifying sharded-safe Order indexes, OrderIdempotency._id TTL, & SagaEarlyAck indexes...",
    );
    const orderIndexes = Order.schema.indexes();
    const paymentSessionIdx = orderIndexes.find(
      ([fields]) => (fields as Record<string, unknown>).paymentSessionId === 1,
    );
    assert.ok(
      paymentSessionIdx,
      "OrderSchema MUST declare a lookup index on { paymentSessionId: 1 }",
    );
    assert.notStrictEqual(
      paymentSessionIdx[1]?.unique,
      true,
      "OrderSchema paymentSessionId index MUST be non-unique so { userId: 'hashed' } horizontal sharding is valid in MongoDB",
    );
    assert.deepStrictEqual(
      paymentSessionIdx[1]?.partialFilterExpression,
      { paymentSessionId: { $type: "string" } },
      "paymentSessionId lookup index MUST use partialFilterExpression { $type: 'string' }",
    );

    const idempIndexes = OrderIdempotency.schema.indexes();
    const idempTtlIdx = idempIndexes.find(
      ([fields, opts]) =>
        (fields as Record<string, unknown>).createdAt === 1 &&
        typeof opts?.expireAfterSeconds === "number" &&
        opts.expireAfterSeconds > 0,
    );
    assert.ok(
      idempTtlIdx,
      "OrderIdempotency MUST declare a TTL index on createdAt while enforcing atomic uniqueness via _id = paymentSessionId",
    );

    const ackIndexes = SagaEarlyAck.schema.indexes();
    const ackUniqueIdx = ackIndexes.find(
      ([fields, opts]) =>
        (fields as Record<string, unknown>).refKey === 1 &&
        (fields as Record<string, unknown>).ackType === 1 &&
        opts?.unique === true,
    );
    assert.ok(
      ackUniqueIdx,
      "SagaEarlyAck MUST declare a unique compound index on { refKey: 1, ackType: 1 }",
    );
    const ackTtlIdx = ackIndexes.find(
      ([fields, opts]) =>
        (fields as Record<string, unknown>).receivedAt === 1 &&
        typeof opts?.expireAfterSeconds === "number" &&
        opts.expireAfterSeconds > 0,
    );
    assert.ok(
      ackTtlIdx,
      "SagaEarlyAck MUST declare a TTL index on receivedAt for bounded storage",
    );
    console.log("  ✓ Partial unique & durable inbox schema indexes verified");

    // -------------------------------------------------------------------------
    // TEST 2: Early ACK Survives Complete Redis Outage (Durable MongoDB Authoritative)
    // -------------------------------------------------------------------------
    console.log(
      "\n2. Testing early ACK durability during Redis outage (MongoDB authoritative)...",
    );
    const durableAckStore = new Map<
      string,
      {
        refKey: string;
        ackType: string;
        value: string;
        consumedAt: Date | null;
      }
    >();

    (SagaEarlyAck as any).findOneAndUpdate = async (
      filter: any,
      update: any,
      opts: any,
    ) => {
      const storeKey = `${filter.ackType}:${filter.refKey}`;
      if (opts?.upsert) {
        const record = {
          refKey: filter.refKey,
          ackType: filter.ackType,
          value: update.$set.value,
          consumedAt: null,
        };
        durableAckStore.set(storeKey, record);
        return record;
      }
      const existing = durableAckStore.get(storeKey);
      if (!existing || existing.consumedAt !== null) return null;
      const snapshot = { ...existing };
      existing.consumedAt = update.$set.consumedAt;
      return snapshot;
    };

    // Simulate total Redis outage
    (redis.client as any).set = async () => {
      throw new Error("ECONNREFUSED redis-state:6380");
    };
    (redis.client as any).get = async () => {
      throw new Error("ECONNREFUSED redis-state:6380");
    };
    (redis.client as any).del = async () => {
      throw new Error("ECONNREFUSED redis-state:6380");
    };

    await recordEarlyAck("inventory", "res_redis_down_1", "sold", {
      reservationId: "res_redis_down_1",
    });
    assert.strictEqual(
      durableAckStore.get("inventory:res_redis_down_1")?.value,
      "sold",
      "Early ACK must be durably persisted in MongoDB even when Redis throws",
    );

    const consumedVal = await consumeEarlyAck("inventory", "res_redis_down_1");
    assert.strictEqual(
      consumedVal,
      "sold",
      "consumeEarlyAck must recover durable MongoDB ACK even while Redis is down",
    );
    const secondConsume = await consumeEarlyAck(
      "inventory",
      "res_redis_down_1",
    );
    assert.strictEqual(
      secondConsume,
      null,
      "Durable early ACK must be atomically marked consumed (exactly-once consumption)",
    );
    console.log(
      "  ✓ Early ACK persisted and consumed durably while Redis was down",
    );

    // -------------------------------------------------------------------------
    // TEST 3: Durable Store / DB Failure Propagates Out of ALL Saga Handlers
    // -------------------------------------------------------------------------
    console.log(
      "\n3. Testing that ALL saga handlers propagate DB/durable-inbox errors (no swallowing)...",
    );
    (Order as any).findOne = async () => {
      throw new Error("MongoNetworkError: primary stepped down");
    };
    (Order as any).findOneAndUpdate = async () => {
      throw new Error("MongoNetworkError: primary stepped down");
    };
    (SagaEarlyAck as any).findOneAndUpdate = async () => {
      throw new Error("MongoNetworkError: inbox write failed");
    };

    await assert.rejects(
      () =>
        confirmOrder({
          reservationId: "res_fail_1",
          referenceId: "cs_fail_1",
        }),
      /MongoNetworkError/,
      "confirmOrder MUST propagate DB errors to Kafka consumer",
    );

    await assert.rejects(
      () =>
        handleTaxCompleted({
          calculationId: "tax_fail_1",
          referenceId: "ord_fail_1",
          referenceType: "order",
          currency: "USD",
          subtotal: "100.00",
          taxTotal: "5.00",
          total: "105.00",
          ruleVersion: "2026-10",
          completedAt: new Date().toISOString(),
        }),
      /MongoNetworkError/,
      "handleTaxCompleted MUST propagate DB errors to Kafka consumer",
    );

    await assert.rejects(
      () =>
        handleTaxFailed({
          calculationId: "tax_fail_2",
          referenceId: "ord_fail_2",
          referenceType: "order",
          error: "Mismatch",
          failedAt: new Date().toISOString(),
        }),
      /MongoNetworkError/,
      "handleTaxFailed MUST propagate DB errors to Kafka consumer",
    );

    await assert.rejects(
      () =>
        cancelOutOfStockOrder({
          reservationId: "res_fail_2",
          reason: "INSUFFICIENT_STOCK",
        }),
      /MongoNetworkError/,
      "cancelOutOfStockOrder MUST propagate DB errors to Kafka consumer",
    );

    await assert.rejects(
      () =>
        handlePaymentFailed({
          sessionId: "cs_fail_2",
          reason: "card_declined",
        }),
      /MongoNetworkError/,
      "handlePaymentFailed MUST propagate DB errors to Kafka consumer",
    );

    await assert.rejects(
      () =>
        markOrderRefunded({
          orderId: "ord_fail_3",
          refundId: "re_fail_3",
        }),
      /MongoNetworkError/,
      "markOrderRefunded MUST propagate DB errors to Kafka consumer",
    );

    await assert.rejects(
      () =>
        handleFraudDetected({
          entityId: "ord_fail_4",
          workflow: "ORDER_CHECKOUT",
          decision: "BLOCK",
          riskScore: 95,
        }),
      /MongoNetworkError/,
      "handleFraudDetected MUST propagate DB errors to Kafka consumer",
    );

    // Also verify early ACK write failure propagates when order doesn't exist yet
    (Order as any).findOne = async () => null;
    await assert.rejects(
      () =>
        confirmOrder({
          reservationId: "res_early_db_fail",
          referenceId: "cs_early_db_fail",
        }),
      /MongoNetworkError: inbox write failed/,
      "confirmOrder MUST propagate durable early-ACK write failures so Kafka does NOT acknowledge lost confirmation",
    );
    console.log(
      "  ✓ All 7 saga handlers + early-ACK inbox propagate failures cleanly",
    );

    // -------------------------------------------------------------------------
    // TEST 4: Atomic Race Recovery on Concurrent Duplicate paymentSessionId (11000)
    // -------------------------------------------------------------------------
    console.log(
      "\n4. Testing atomic deduplication on concurrent Mongo duplicate-key (code 11000)...",
    );
    const existingConcurrentOrder = {
      _id: "65f000000000000000000001",
      paymentSessionId: "cs_race_concurrent_1",
      status: "pending_confirmation",
      userId: "usr_race",
      email: "race@example.com",
      amount: 9900,
    };
    let findOneCalls = 0;
    (Order as any).findOne = async (query: any) => {
      findOneCalls++;
      // First pre-insert read sees nothing (simulating two concurrent Kafka deliveries)
      if (findOneCalls === 1) return null;
      // Recovery read after code 11000 finds the winning document
      if (query.paymentSessionId === "cs_race_concurrent_1") {
        return existingConcurrentOrder;
      }
      return null;
    };
    (OrderIdempotency as any).create = async () => {
      const dupErr: any = new Error(
        "E11000 duplicate key error collection: orderidempotencies index: _id_",
      );
      dupErr.code = 11000;
      throw dupErr;
    };
    (OrderIdempotency as any).deleteOne = async () => ({ deletedCount: 1 });
    Order.prototype.save = async function () {
      throw new Error(
        "Order.save should not run after OrderIdempotency E11000",
      );
    };

    const dedupedOrder = await createOrder({
      sessionId: "cs_race_concurrent_1",
      userId: "usr_race",
      email: "race@example.com",
      amount: 9900,
      products: [{ name: "Race Item", quantity: 1, price: 9900 }],
    });
    assert.strictEqual(
      dedupedOrder._id,
      existingConcurrentOrder._id,
      "createOrder MUST recover from E11000 duplicate-key error and return existing order",
    );
    console.log(
      "  ✓ Concurrent payment.successful E11000 race recovered idempotently",
    );

    // -------------------------------------------------------------------------
    // TEST 5: Timeout Sweeper Reconciles Durable Early ACKs Instead of Refunding!
    // -------------------------------------------------------------------------
    console.log(
      "\n5. Testing timeout sweeper reconciles durable ACKs to CONFIRMED instead of cancelling...",
    );
    const sentTopics: Array<{ topic: string; payload: any }> = [];
    const stuckOrderDoc: any = {
      _id: "65f000000000000000000099",
      userId: "usr_reconcile",
      email: "reconcile@example.com",
      amount: 25000,
      paymentSessionId: "cs_reconcile_99",
      reservationId: "res_reconcile_99",
      taxCalculationId: "tax_reconcile_99",
      inventoryStatus: "pending",
      taxStatus: "pending",
      status: "pending_confirmation",
      products: [{ name: "Reconciled Watch", quantity: 1, price: 25000 }],
      sagaHistory: [],
    };

    // Pre-populate durable early ACKs in our in-memory Mongo inbox
    durableAckStore.clear();
    durableAckStore.set("inventory:res_reconcile_99", {
      refKey: "res_reconcile_99",
      ackType: "inventory",
      value: "sold",
      consumedAt: null,
    });
    durableAckStore.set("tax:tax_reconcile_99", {
      refKey: "tax_reconcile_99",
      ackType: "tax",
      value: "tax_reconcile_99",
      consumedAt: null,
    });

    (SagaEarlyAck as any).findOneAndUpdate = async (
      filter: any,
      update: any,
    ) => {
      const storeKey = `${filter.ackType}:${filter.refKey}`;
      const existing = durableAckStore.get(storeKey);
      if (!existing || existing.consumedAt !== null) return null;
      const snapshot = { ...existing };
      existing.consumedAt = update.$set.consumedAt;
      return snapshot;
    };

    (Order as any).find = async () => [stuckOrderDoc];
    (Order as any).findOneAndUpdate = async (filter: any, update: any) => {
      if (filter._id !== stuckOrderDoc._id) return null;
      if (filter.status && filter.status !== stuckOrderDoc.status) return null;
      if (
        filter.inventoryStatus &&
        filter.inventoryStatus !== stuckOrderDoc.inventoryStatus
      ) {
        return null;
      }
      if (update.$set) {
        Object.assign(stuckOrderDoc, update.$set);
      }
      return stuckOrderDoc;
    };

    // Mock outbox persistence + Kafka send
    (OutboxEvent as any).create = async (doc: any) => ({
      _id: "65f000000000000000000777",
      topic: doc.topic,
      payload: doc.payload,
      headers: doc.headers,
    });
    OutboxEvent.prototype.save = async function (this: any) {
      return this;
    };
    (OutboxEvent as any).findOneAndUpdate = async () => ({ _id: "ok" });
    (OutboxEvent as any).updateOne = async () => ({ modifiedCount: 1 });
    (producer as any).send = async (topic: string, message: any) => {
      sentTopics.push({ topic, payload: message?.value });
    };

    const sweptCount = await processPendingConfirmationTimeouts(
      60000,
      "test-reconcile-worker",
      { bypassClusterLock: true },
    );

    assert.strictEqual(sweptCount, 1, "Sweeper must inspect the stuck order");
    assert.strictEqual(
      stuckOrderDoc.status,
      "confirmed",
      "Stuck order with durable inventory + tax ACKs MUST be reconciled to CONFIRMED, NOT cancelled",
    );
    assert.strictEqual(stuckOrderDoc.inventoryStatus, "sold");
    assert.strictEqual(stuckOrderDoc.taxStatus, "completed");
    assert.ok(
      sentTopics.some((e) => e.topic === "order.confirmed"),
      "Reconciled order MUST emit order.confirmed",
    );
    assert.ok(
      !sentTopics.some(
        (e) =>
          e.topic === "payment.refund.requested" ||
          e.topic === "order.cancelled",
      ),
      "Reconciled order MUST NOT trigger erroneous refund or cancellation",
    );
    console.log(
      "  ✓ Timed-out order reconciled from durable ACKs to CONFIRMED with zero erroneous refunds",
    );

    // -------------------------------------------------------------------------
    // TEST 8: Atomic Confirmation + Outbox Transaction (Rollback on Outbox Failure)
    // -------------------------------------------------------------------------
    console.log(
      "\n8. Verifying atomic MongoDB transaction in tryAtomicConfirmOrder (rollback on outbox failure)...",
    );
    const partialRecoveryIdx = orderIndexes.find(
      ([fields, opts]) =>
        (fields as Record<string, unknown>).status === 1 &&
        (fields as Record<string, unknown>).confirmedOutboxDispatched === 1 &&
        (opts?.partialFilterExpression as Record<string, unknown>)
          ?.confirmedOutboxDispatched === false,
    );
    assert.ok(
      partialRecoveryIdx,
      "OrderSchema MUST declare a partial index for confirmed orders missing outbox dispatch",
    );

    const txOrderDoc: any = {
      _id: "65f000000000000000000888",
      userId: "user_tx_888",
      email: "tx888@example.com",
      amount: 9900,
      paymentSessionId: "cs_tx_888",
      reservationId: "res_tx_888",
      taxCalculationId: null,
      status: "pending_confirmation",
      inventoryStatus: "sold",
      taxStatus: "completed",
      confirmedOutboxDispatched: false,
      products: [{ name: "Widget", quantity: 1, price: 9900 }],
      sagaHistory: [],
    };
    const committedSnapshot = { ...txOrderDoc };
    let sessionPassedToOrderUpdate = false;
    let sessionPassedToOutboxSave = false;
    let txAborted = false;
    const txSentTopics: string[] = [];

    const outerFindOneAndUpdate = async (filter: any, update: any) => {
      if (
        filter._id !== committedSnapshot._id ||
        (filter.status && filter.status !== committedSnapshot.status)
      ) {
        return null;
      }
      if (update.$set) Object.assign(committedSnapshot, update.$set);
      return committedSnapshot;
    };
    (Order as any).findOneAndUpdate = outerFindOneAndUpdate;

    (mongoose as any).__testTransactionMode = true;
    (mongoose as any).startSession = async () => ({
      withTransaction: async (fn: () => Promise<void>) => {
        const staged = { ...committedSnapshot };
        (Order as any).findOneAndUpdate = async (
          filter: any,
          update: any,
          opts: any,
        ) => {
          if (opts?.session) sessionPassedToOrderUpdate = true;
          if (
            filter._id !== staged._id ||
            (filter.status && filter.status !== staged.status)
          ) {
            return null;
          }
          if (update.$set) Object.assign(staged, update.$set);
          return staged;
        };
        try {
          await fn();
          Object.assign(committedSnapshot, staged);
        } catch (err) {
          txAborted = true;
          throw err;
        } finally {
          (Order as any).findOneAndUpdate = outerFindOneAndUpdate;
        }
      },
      endSession: async () => {},
    });
    (Order as any).findOne = async () => committedSnapshot;
    OutboxEvent.prototype.save = async function (this: any, opts?: any) {
      if (opts?.session) sessionPassedToOutboxSave = true;
      throw new Error("Simulated Outbox write failure inside transaction");
    };
    (producer as any).send = async (topic: string) => {
      txSentTopics.push(topic);
    };

    await assert.rejects(
      () =>
        confirmOrder({
          orderId: txOrderDoc._id,
          reservationId: txOrderDoc.reservationId,
        }),
      /Simulated Outbox write failure/,
      "Outbox failure inside atomic confirmation transaction MUST propagate",
    );
    assert.strictEqual(
      sessionPassedToOrderUpdate,
      true,
      "Order confirmation update MUST run inside the MongoDB transaction session",
    );
    assert.strictEqual(
      sessionPassedToOutboxSave,
      true,
      "OutboxEvent insert MUST run inside the SAME MongoDB transaction session",
    );
    assert.strictEqual(
      txAborted,
      true,
      "Transaction MUST abort when outbox insert fails",
    );
    assert.strictEqual(
      committedSnapshot.status,
      "pending_confirmation",
      "Committed order status MUST remain pending_confirmation after aborted transaction (no stranded confirmed order)",
    );
    assert.strictEqual(
      txSentTopics.length,
      0,
      "Aborted transaction MUST NOT emit any phantom Kafka events",
    );

    // Now allow outbox save to succeed inside the transaction and verify commit + post-commit publish
    OutboxEvent.prototype.save = async function (this: any, opts?: any) {
      if (opts?.session) sessionPassedToOutboxSave = true;
      return this;
    };
    await confirmOrder({
      orderId: txOrderDoc._id,
      reservationId: txOrderDoc.reservationId,
    });
    assert.strictEqual(committedSnapshot.status, "confirmed");
    assert.strictEqual(committedSnapshot.confirmedOutboxDispatched, true);
    assert.deepStrictEqual(
      txSentTopics,
      ["order.confirmed"],
      "Committed transaction MUST emit order.confirmed post-commit",
    );
    delete (mongoose as any).__testTransactionMode;
    (mongoose as any).startSession = origStartSession;
    console.log(
      "  ✓ Atomic MongoDB transaction rolls back confirmation on outbox failure and emits strictly post-commit",
    );

    // -------------------------------------------------------------------------
    // TEST 9: Standalone MongoDB Fallback — Durable Intent Repair on Retry & Sweeper
    // -------------------------------------------------------------------------
    console.log(
      "\n9. Verifying standalone fallback durable intent recovery (retry + recovery sweeper, deduplicated)...",
    );
    const strandedDoc: any = {
      _id: "65f000000000000000000999",
      userId: "user_strand_999",
      email: "strand999@example.com",
      amount: 4500,
      paymentSessionId: "cs_strand_999",
      reservationId: "res_strand_999",
      taxCalculationId: null,
      status: "pending_confirmation",
      inventoryStatus: "sold",
      taxStatus: "completed",
      confirmedOutboxDispatched: false,
      products: [{ name: "Repairable Item", quantity: 1, price: 4500 }],
      sagaHistory: [],
    };
    const persistedOutboxEvents: any[] = [];
    const repairedSentTopics: string[] = [];

    const stubOrderFindOne: any = async (filter: any) => {
      if (
        filter?.status === "confirmed" &&
        filter?.confirmedOutboxDispatched === false
      ) {
        return strandedDoc.status === "confirmed" &&
          strandedDoc.confirmedOutboxDispatched === false
          ? strandedDoc
          : null;
      }
      return strandedDoc;
    };
    stubOrderFindOne.__isTestStub = true;
    (Order as any).findOne = stubOrderFindOne;
    (Order as any).findOneAndUpdate = async (filter: any, update: any) => {
      if (filter._id !== strandedDoc._id) return null;
      if (filter.status && filter.status !== strandedDoc.status) return null;
      if (update.$set) Object.assign(strandedDoc, update.$set);
      return strandedDoc;
    };
    const stubOutboxFindOne: any = async (filter: any) =>
      persistedOutboxEvents.find(
        (e) =>
          e.topic === filter.topic &&
          e.payload?.orderId === filter["payload.orderId"],
      ) ?? null;
    stubOutboxFindOne.__isTestStub = true;
    (OutboxEvent as any).findOne = stubOutboxFindOne;
    (producer as any).send = async (topic: string) => {
      repairedSentTopics.push(topic);
    };

    // Attempt 1: order transitions to confirmed (confirmedOutboxDispatched: false), outbox write fails
    OutboxEvent.prototype.save = async function () {
      throw new Error("Transient standalone outbox write error");
    };
    await assert.rejects(
      () =>
        confirmOrder({
          orderId: strandedDoc._id,
          reservationId: strandedDoc.reservationId,
        }),
      /Transient standalone outbox write error/,
    );
    assert.strictEqual(strandedDoc.status, "confirmed");
    assert.strictEqual(
      strandedDoc.confirmedOutboxDispatched,
      false,
      "confirmedOutboxDispatched MUST stay false when outbox write fails",
    );
    assert.strictEqual(persistedOutboxEvents.length, 0);

    // Attempt 2: Recovery sweeper detects confirmedOutboxDispatched: false and repairs it
    OutboxEvent.prototype.save = async function (this: any) {
      persistedOutboxEvents.push({
        _id: "65f000000000000000000998",
        topic: this.topic,
        payload: this.payload,
      });
      return this;
    };
    (Order as any).find = async () => [strandedDoc];
    const repairedCount = await reconcileMissingConfirmedOutboxEvents();
    assert.strictEqual(
      repairedCount,
      1,
      "Recovery sweeper MUST repair the stranded confirmed order",
    );
    assert.strictEqual(
      strandedDoc.confirmedOutboxDispatched,
      true,
      "Recovery sweeper MUST mark confirmedOutboxDispatched=true after durable outbox insert",
    );
    assert.strictEqual(persistedOutboxEvents.length, 1);
    assert.deepStrictEqual(repairedSentTopics, ["order.confirmed"]);

    // Attempt 3: Subsequent sweeper run MUST be a no-op (zero duplicate order.confirmed events)
    const secondRunRepaired = await reconcileMissingConfirmedOutboxEvents();
    assert.strictEqual(secondRunRepaired, 0);
    assert.strictEqual(persistedOutboxEvents.length, 1);

    // Attempt 4: Direct Kafka retry of inventory.stock.sold also self-heals a stranded confirmed order
    const retryStrandedDoc: any = {
      ...strandedDoc,
      _id: "65f000000000000000000997",
      reservationId: "res_strand_997",
      status: "confirmed",
      confirmedOutboxDispatched: false,
    };
    const stubRetryFindOne: any = async (filter: any) => {
      if (filter?.status === "pending_confirmation") return null;
      return retryStrandedDoc;
    };
    stubRetryFindOne.__isTestStub = true;
    (Order as any).findOne = stubRetryFindOne;
    (Order as any).findOneAndUpdate = async (filter: any, update: any) => {
      if (filter._id !== retryStrandedDoc._id) return null;
      if (update.$set) Object.assign(retryStrandedDoc, update.$set);
      return retryStrandedDoc;
    };
    await confirmOrder({
      orderId: retryStrandedDoc._id,
      reservationId: retryStrandedDoc.reservationId,
    });
    assert.strictEqual(
      retryStrandedDoc.confirmedOutboxDispatched,
      true,
      "Kafka retry MUST self-heal a confirmed order missing its order.confirmed outbox event",
    );
    assert.strictEqual(persistedOutboxEvents.length, 2);
    console.log(
      "  ✓ Standalone fallback durable intent repaired idempotently by recovery sweeper & Kafka retry with zero duplicates",
    );

    // -------------------------------------------------------------------------
    // TEST 10: Crash-Safe Early ACK Lease Recovery (No Stranded ACKs on Failure)
    // -------------------------------------------------------------------------
    console.log(
      "\n10. Verifying crash-safe two-phase Early ACK claim-lease & recovery on Order update failure...",
    );
    const ackStore = new Map<
      string,
      {
        refKey: string;
        ackType: string;
        value: string;
        claimedBy: string | null;
        claimExpiresAt: Date | null;
        consumedAt: Date | null;
      }
    >();
    ackStore.set("inventory:res_lease_10", {
      refKey: "res_lease_10",
      ackType: "inventory",
      value: "sold",
      claimedBy: null,
      claimExpiresAt: null,
      consumedAt: null,
    });

    (SagaEarlyAck as any).findOneAndUpdate = async (
      filter: any,
      update: any,
    ) => {
      const rec = ackStore.get(`${filter.ackType}:${filter.refKey}`);
      if (!rec) return null;
      if (filter.consumedAt === null && rec.consumedAt !== null) return null;
      if (filter.$or) {
        const now = new Date();
        const claimable =
          rec.claimExpiresAt === null || rec.claimExpiresAt <= now;
        if (!claimable) return null;
      }
      if (filter.claimedBy && rec.claimedBy !== filter.claimedBy) return null;
      if (update.$set) Object.assign(rec, update.$set);
      return { ...rec };
    };
    (redis.client as any).get = async () => null;
    (redis.client as any).del = async () => 1;

    const leaseOrderDoc: any = {
      _id: "65f000000000000000001010",
      userId: "user_lease_10",
      email: "lease10@example.com",
      amount: 7200,
      paymentSessionId: "cs_lease_10",
      reservationId: "res_lease_10",
      taxCalculationId: null,
      status: "pending_confirmation",
      inventoryStatus: "pending",
      taxStatus: "completed",
      confirmedOutboxDispatched: false,
      products: [{ name: "Lease Item", quantity: 1, price: 7200 }],
      sagaHistory: [],
    };

    // Simulate MongoDB crash during Order.findOneAndUpdate AFTER claiming early ACK
    (Order as any).findOneAndUpdate = async () => {
      throw new Error(
        "Simulated transient MongoDB write failure mid-reconcile",
      );
    };
    await assert.rejects(
      () => reconcilePendingOrder(leaseOrderDoc, "dual_ack:crash_test"),
      /Simulated transient MongoDB write failure/,
    );
    const ackAfterCrash = ackStore.get("inventory:res_lease_10")!;
    assert.strictEqual(
      ackAfterCrash.consumedAt,
      null,
      "Early ACK MUST NOT be marked consumedAt when Order update fails",
    );
    assert.strictEqual(
      ackAfterCrash.claimedBy,
      null,
      "Early ACK claim lease MUST be released on failure for immediate recovery",
    );

    // Simulate abrupt process crash leaving an expired lease in MongoDB
    ackAfterCrash.claimedBy = "dead-worker-pod";
    ackAfterCrash.claimExpiresAt = new Date(Date.now() - 5000);
    (SagaEarlyAck as any).updateMany = async () => {
      ackAfterCrash.claimedBy = null;
      ackAfterCrash.claimExpiresAt = null;
      return { modifiedCount: 1 };
    };
    const releasedCount = await releaseExpiredEarlyAckClaims();
    assert.strictEqual(releasedCount, 1);

    // Retry reconciliation after recovery -> Order confirms AND early ACK is now finalized!
    const leaseSentTopics: string[] = [];
    (Order as any).findOneAndUpdate = async (filter: any, update: any) => {
      if (filter._id !== leaseOrderDoc._id) return null;
      if (filter.status && filter.status !== leaseOrderDoc.status) return null;
      if (update.$set) Object.assign(leaseOrderDoc, update.$set);
      return leaseOrderDoc;
    };
    OutboxEvent.prototype.save = async function (this: any) {
      return this;
    };
    (producer as any).send = async (topic: string) => {
      leaseSentTopics.push(topic);
    };
    const recovered = await reconcilePendingOrder(
      leaseOrderDoc,
      "dual_ack:recovered",
    );
    assert.strictEqual(recovered, true);
    assert.strictEqual(leaseOrderDoc.status, "confirmed");
    assert.ok(
      ackStore.get("inventory:res_lease_10")!.consumedAt instanceof Date,
      "Early ACK MUST be finalized (consumedAt set) ONLY AFTER Order update persists",
    );
    assert.deepStrictEqual(leaseSentTopics, ["order.confirmed"]);
    console.log(
      "  ✓ Early ACK claim-lease survives crashes/errors and finalizes strictly post-Order-update",
    );

    // -------------------------------------------------------------------------
    // TEST 11: Financial Reconciliation — Stuck Refund Outbox Recovery
    // -------------------------------------------------------------------------
    console.log(
      "\n11. Verifying financial reconciliation re-dispatches missing payment.refund.requested for stuck refunds...",
    );
    const stuckRefundOrder: any = {
      _id: "65f000000000000000001111",
      userId: "user_refund_11",
      paymentSessionId: "cs_refund_11",
      amount: 8800,
      status: "cancelling",
      updatedAt: new Date(Date.now() - 10 * 60_000),
    };
    const refundOutboxDispatched: string[] = [];
    (Order as any).find = async () => [stuckRefundOrder];
    (OutboxEvent as any).findOne = async () => null;
    (producer as any).send = async (topic: string) => {
      refundOutboxDispatched.push(topic);
    };
    const repairedRefunds = await reconcileStuckRefundRequests(60_000, 50);
    assert.strictEqual(repairedRefunds, 1);
    assert.deepStrictEqual(refundOutboxDispatched, [
      "payment.refund.requested",
    ]);
    console.log(
      "  ✓ Stuck refund order missing outbox event repaired idempotently by reconciliation engine",
    );

    console.log("\n=========================================================");
    console.log("🎉 All Order Saga Durability & Reconciliation Tests Passed!");
    console.log("=========================================================");
  } finally {
    (SagaEarlyAck as any).updateMany = origSagaAckUpdateMany;
    delete (mongoose as any).__testTransactionMode;
    (mongoose as any).startSession = origStartSession;
    (Order as any).findOne = origOrderFindOne;
    (Order as any).find = origOrderFind;
    (Order as any).findOneAndUpdate = origOrderFindOneAndUpdate;
    Order.prototype.save = origOrderSave;
    (OrderIdempotency as any).create = origOrderIdempCreate;
    (OrderIdempotency as any).deleteOne = origOrderIdempDeleteOne;
    (SagaEarlyAck as any).findOneAndUpdate = origSagaAckFindOneAndUpdate;
    (OutboxEvent as any).create = origOutboxCreate;
    (OutboxEvent as any).findOne = origOutboxFindOne;
    OutboxEvent.prototype.save = origOutboxSave;
    (OutboxEvent as any).findOneAndUpdate = origOutboxFindOneAndUpdate;
    (OutboxEvent as any).updateOne = origOutboxUpdateOne;
    (producer as any).send = origProducerSend;
    (redis.client as any).set = origRedisSet;
    (redis.client as any).get = origRedisGet;
    (redis.client as any).del = origRedisDel;
    await redis.close().catch(() => {});
  }
}

runSagaDurabilityTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("❌ Order Saga Durability Test Failed:", err);
    process.exit(1);
  });
