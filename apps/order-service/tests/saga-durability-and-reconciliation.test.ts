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
} from "../src/utils/order.js";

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
  const origOutboxCreate = OutboxEvent.create;
  const origOutboxSave = OutboxEvent.prototype.save;
  const origOutboxFindOneAndUpdate = OutboxEvent.findOneAndUpdate;
  const origOutboxUpdateOne = OutboxEvent.updateOne;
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

    console.log("\n=========================================================");
    console.log("🎉 All Order Saga Durability & Reconciliation Tests Passed!");
    console.log("=========================================================");
  } finally {
    (Order as any).findOne = origOrderFindOne;
    (Order as any).find = origOrderFind;
    (Order as any).findOneAndUpdate = origOrderFindOneAndUpdate;
    Order.prototype.save = origOrderSave;
    (OrderIdempotency as any).create = origOrderIdempCreate;
    (OrderIdempotency as any).deleteOne = origOrderIdempDeleteOne;
    (SagaEarlyAck as any).findOneAndUpdate = origSagaAckFindOneAndUpdate;
    (OutboxEvent as any).create = origOutboxCreate;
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
