import assert from "node:assert/strict";
import {
  publishInventoryEventDurably,
  processInventoryOutboxBatch,
  type InventoryOutboxRecord,
  type InventoryOutboxStore,
  type InventoryKafkaProducerLike,
} from "../src/outbox/inventory-outbox.js";
import { redis } from "../src/utils/redis.js";

function createInMemoryOutboxStore() {
  const rows: InventoryOutboxRecord[] = [];
  let seq = 0;

  const store: InventoryOutboxStore = {
    async createEvent(input) {
      seq += 1;
      rows.push({
        id: `outbox-${seq}`,
        aggregatetype: input.aggregateType,
        aggregateid: input.aggregateId,
        type: input.type,
        payload: input.payload,
        createdAt: new Date(Date.now() + seq),
      });
    },
    async findPending(batchSize) {
      return [...rows]
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, batchSize);
    },
    async deleteById(id) {
      const idx = rows.findIndex((r) => r.id === id);
      if (idx >= 0) rows.splice(idx, 1);
    },
    async deleteOlderThan(cutoff) {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i]!.createdAt.getTime() < cutoff.getTime()) {
          rows.splice(i, 1);
        }
      }
      return before - rows.length;
    },
  };

  return { store, rows };
}

async function runTests() {
  console.log("=== Inventory Outbox Durability & Relay Test Suite ===\n");

  // 1. Happy path: immediate Kafka publish bypasses outbox write
  {
    const { store, rows } = createInMemoryOutboxStore();
    const sent: Array<{ topic: string; key?: string; value: unknown }> = [];
    const kafkaProducer: InventoryKafkaProducerLike = {
      async send(topic, message, options) {
        sent.push({ topic, key: options?.key, value: message.value });
      },
    };

    const outcome = await publishInventoryEventDurably(
      "inventory.stock.sold",
      { productId: 42, quantity: 2 },
      "42:default",
      { store, kafkaProducer, cdcMode: false },
    );

    assert.equal(outcome, "published");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.topic, "inventory.stock.sold");
    assert.equal(sent[0]?.key, "42:default");
    assert.equal(rows.length, 0);
    console.log("  ✓ Immediate Kafka publish succeeds without extra DB write");
  }

  // 2. Kafka outage: failed direct publish persists durably to outbox_events, then relay drains it
  {
    const { store, rows } = createInMemoryOutboxStore();
    let brokerDown = true;
    const sent: Array<{ topic: string; key?: string; value: unknown }> = [];

    const kafkaProducer: InventoryKafkaProducerLike = {
      async send(topic, message, options) {
        if (brokerDown) {
          throw new Error("Kafka broker unreachable");
        }
        sent.push({ topic, key: options?.key, value: message.value });
      },
    };

    const r1 = await publishInventoryEventDurably(
      "inventory.reserved",
      { productId: 101, variantId: "red-m", quantity: 3 },
      "101:red-m",
      { store, kafkaProducer, cdcMode: false },
    );
    const r2 = await publishInventoryEventDurably(
      "inventory.stock.sold",
      { productId: 101, variantId: "red-m", quantity: 3 },
      "101:red-m",
      { store, kafkaProducer, cdcMode: false },
    );

    assert.equal(r1, "outbox");
    assert.equal(r2, "outbox");
    assert.equal(rows.length, 2);
    assert.equal(sent.length, 0);

    // While broker is still down, relay preserves rows for retry
    const drainedWhileDown = await processInventoryOutboxBatch(50, {
      store,
      kafkaProducer,
      cdcMode: false,
    });
    assert.equal(drainedWhileDown, 0);
    assert.equal(rows.length, 2);

    // Broker recovers -> relay drains in FIFO order and deletes acknowledged rows
    brokerDown = false;
    const drained = await processInventoryOutboxBatch(50, {
      store,
      kafkaProducer,
      cdcMode: false,
    });
    assert.equal(drained, 2);
    assert.equal(rows.length, 0);
    assert.deepEqual(
      sent.map((m) => m.topic),
      ["inventory.reserved", "inventory.stock.sold"],
    );
    assert.equal(sent[0]?.key, "101:red-m");
    console.log(
      "  ✓ Kafka outage persists events to outbox_events and replays FIFO on recovery",
    );
  }

  // 3. CDC mode: writes exclusively to outbox_events and relay does not double-publish
  {
    const { store, rows } = createInMemoryOutboxStore();
    const sent: Array<{ topic: string }> = [];
    const kafkaProducer: InventoryKafkaProducerLike = {
      async send(topic) {
        sent.push({ topic });
      },
    };

    const outcome = await publishInventoryEventDurably(
      "inventory.restocked",
      { productId: 77, quantity: 10 },
      "77:default",
      { store, kafkaProducer, cdcMode: true },
    );
    assert.equal(outcome, "outbox");
    assert.equal(rows.length, 1);
    assert.equal(sent.length, 0);

    const relayed = await processInventoryOutboxBatch(50, {
      store,
      kafkaProducer,
      cdcMode: true,
    });
    assert.equal(relayed, 0);
    assert.equal(sent.length, 0);
    assert.equal(rows.length, 1);
    console.log(
      "  ✓ CDC mode writes to outbox_events without double-publishing",
    );
  }

  console.log("\nAll Inventory Outbox tests passed!");
}

runTests()
  .then(async () => {
    await redis.close().catch(() => {});
    process.exit(0);
  })
  .catch(async (err) => {
    console.error("Inventory Outbox test suite failed:", err);
    await redis.close().catch(() => {});
    process.exit(1);
  });
