import assert from "node:assert/strict";
import {
  publishPaymentEventDurably,
  sweepPaymentRedisOutbox,
  type PaymentOutboxRedisLike,
  type PaymentKafkaProducerLike,
} from "../src/outbox/payment-redis-outbox.js";
import { redis } from "../src/utils/redis.js";

function createInMemoryRedisList() {
  const lists = new Map<string, string[]>();
  const getList = (key: string) => {
    let arr = lists.get(key);
    if (!arr) {
      arr = [];
      lists.set(key, arr);
    }
    return arr;
  };

  const client: PaymentOutboxRedisLike = {
    async rpush(key, ...values) {
      const arr = getList(key);
      arr.push(...values);
      return arr.length;
    },
    async lindex(key, index) {
      const arr = getList(key);
      return arr[index] ?? null;
    },
    async lpop(key) {
      const arr = getList(key);
      return arr.shift() ?? null;
    },
    async lset(key, index, value) {
      const arr = getList(key);
      arr[index] = value;
      return "OK";
    },
  };

  return { client, lists };
}

async function runTests() {
  console.log("=== Payment Service State Redis Outbox Test Suite ===\n");

  // 1. Happy path: immediate Kafka publish does not buffer in Redis
  {
    const { client, lists } = createInMemoryRedisList();
    const sent: Array<{ topic: string; key?: string; value: unknown }> = [];
    const kafkaProducer: PaymentKafkaProducerLike = {
      async send(topic, message, options) {
        sent.push({ topic, key: options?.key, value: message.value });
      },
    };

    const result = await publishPaymentEventDurably(
      "payment.successful",
      { sessionId: "cs_test_1", amount: 5000 },
      "cs_test_1",
      { redisClient: client, kafkaProducer },
    );

    assert.equal(result, "published");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.topic, "payment.successful");
    assert.equal(lists.get("payment:outbox:pending")?.length ?? 0, 0);
    console.log("  ✓ Immediate Kafka publish succeeds without buffering");
  }

  // 2. Kafka outage -> buffered in State Redis, then drained FIFO upon broker recovery
  {
    const { client, lists } = createInMemoryRedisList();
    let brokerDown = true;
    const sent: Array<{ topic: string; key?: string; value: unknown }> = [];
    const kafkaProducer: PaymentKafkaProducerLike = {
      async send(topic, message, options) {
        if (brokerDown) throw new Error("Kafka broker unavailable");
        sent.push({ topic, key: options?.key, value: message.value });
      },
    };

    const r1 = await publishPaymentEventDurably(
      "payment.successful",
      { sessionId: "cs_outage_1", amount: 9900 },
      "cs_outage_1",
      { redisClient: client, kafkaProducer },
    );
    const r2 = await publishPaymentEventDurably(
      "payment.refund.succeeded",
      { returnId: "ret_1", orderId: "ord_1" },
      "ret_1",
      { redisClient: client, kafkaProducer },
    );

    assert.equal(r1, "queued");
    assert.equal(r2, "queued");
    assert.equal(lists.get("payment:outbox:pending")?.length, 2);
    assert.equal(sent.length, 0);

    // Sweep while broker still down preserves queue head and increments attempts
    const failedSweep = await sweepPaymentRedisOutbox(10, {
      redisClient: client,
      kafkaProducer,
    });
    assert.equal(failedSweep.published, 0);
    assert.equal(failedSweep.remaining, true);
    assert.equal(lists.get("payment:outbox:pending")?.length, 2);

    // Broker recovers -> drains FIFO cleanly
    brokerDown = false;
    const recoveredSweep = await sweepPaymentRedisOutbox(10, {
      redisClient: client,
      kafkaProducer,
    });
    assert.equal(recoveredSweep.published, 2);
    assert.equal(recoveredSweep.deadLettered, 0);
    assert.equal(recoveredSweep.remaining, false);
    assert.deepEqual(
      sent.map((m) => m.topic),
      ["payment.successful", "payment.refund.succeeded"],
    );
    assert.equal(lists.get("payment:outbox:pending")?.length, 0);
    console.log(
      "  ✓ Kafka outage buffers in State Redis and replays FIFO on recovery",
    );
  }

  // 3. Poison-pill / max-attempts cap parks event in dead list without blocking subsequent items
  {
    const { client, lists } = createInMemoryRedisList();
    let failCount = 0;
    let initialOutage = true;
    const sent: Array<{ topic: string }> = [];
    const kafkaProducer: PaymentKafkaProducerLike = {
      async send(topic) {
        if (initialOutage || topic === "payment.poison") {
          failCount++;
          throw new Error("Serialization schema mismatch");
        }
        sent.push({ topic });
      },
    };

    // Both events enter State Redis during an outage
    await publishPaymentEventDurably(
      "payment.poison",
      { bad: true },
      "bad-1",
      { redisClient: client, kafkaProducer },
    );
    await publishPaymentEventDurably(
      "payment.successful",
      { sessionId: "cs_healthy" },
      "cs_healthy",
      { redisClient: client, kafkaProducer },
    );
    initialOutage = false;

    // maxAttempts=2 -> attempt 1 defers, attempt 2 dead-letters poison event and drains healthy event
    const s1 = await sweepPaymentRedisOutbox(10, {
      redisClient: client,
      kafkaProducer,
      maxAttempts: 2,
    });
    assert.equal(s1.published, 0);
    assert.equal(s1.deadLettered, 0);

    const s2 = await sweepPaymentRedisOutbox(10, {
      redisClient: client,
      kafkaProducer,
      maxAttempts: 2,
    });
    assert.equal(s2.deadLettered, 1);
    assert.equal(s2.published, 1);
    assert.equal(s2.remaining, false);
    assert.equal(lists.get("payment:outbox:dead")?.length, 1);
    assert.equal(sent[0]?.topic, "payment.successful");
    assert.ok(failCount >= 3);
    console.log(
      "  ✓ Exceeding maxAttempts parks event in payment:outbox:dead and unblocks queue",
    );
  }

  console.log("\nAll Payment Outbox tests passed!");
}

runTests()
  .then(async () => {
    await redis.close().catch(() => {});
    process.exit(0);
  })
  .catch(async (err) => {
    console.error("Payment Outbox test suite failed:", err);
    await redis.close().catch(() => {});
    process.exit(1);
  });
