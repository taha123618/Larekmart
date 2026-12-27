import assert from "node:assert/strict";
import {
  getTopicRetentionMs,
  getTopicConfigEntries,
} from "../src/init-topics.js";

const DAY_MS = 24 * 60 * 60 * 1000;

console.log("=== Kafka Event Retention Policy Tests ===\n");

const prev = {
  t1: process.env.KAFKA_TIER1_RETENTION_MS,
  t2: process.env.KAFKA_TIER2_RETENTION_MS,
  t3: process.env.KAFKA_TIER3_RETENTION_MS,
  def: process.env.KAFKA_DEFAULT_RETENTION_MS,
  dlq: process.env.KAFKA_DLQ_RETENTION_MS,
};
delete process.env.KAFKA_TIER1_RETENTION_MS;
delete process.env.KAFKA_TIER2_RETENTION_MS;
delete process.env.KAFKA_TIER3_RETENTION_MS;
delete process.env.KAFKA_DEFAULT_RETENTION_MS;
delete process.env.KAFKA_DLQ_RETENTION_MS;

// 1. Tier retention windows
assert.equal(getTopicRetentionMs("order.created"), 7 * DAY_MS);
assert.equal(getTopicRetentionMs("product.viewed"), 3 * DAY_MS);
assert.equal(getTopicRetentionMs("product.updated"), 7 * DAY_MS);
assert.equal(getTopicRetentionMs("category.created"), 3 * DAY_MS);
assert.equal(getTopicRetentionMs("order.created.dlq"), 14 * DAY_MS);
console.log("✓ Tier retention windows resolve as expected");

// 2. Env overrides
process.env.KAFKA_TIER1_RETENTION_MS = String(2 * DAY_MS);
process.env.KAFKA_DLQ_RETENTION_MS = String(30 * DAY_MS);
assert.equal(getTopicRetentionMs("order.created"), 2 * DAY_MS);
assert.equal(getTopicRetentionMs("order.created.dlq"), 30 * DAY_MS);
delete process.env.KAFKA_TIER1_RETENTION_MS;
delete process.env.KAFKA_DLQ_RETENTION_MS;
console.log("✓ Env overrides applied");

// 3. Topic config entries include durability + retention budgets
const tier1 = getTopicConfigEntries(3, "order.created");
const byName = Object.fromEntries(tier1.map((e) => [e.name, e.value]));
assert.equal(byName["min.insync.replicas"], "2");
assert.equal(byName["retention.ms"], String(7 * DAY_MS));
assert.equal(byName["cleanup.policy"], "delete");
assert.equal(byName["segment.bytes"], "268435456");

const tier3 = getTopicConfigEntries(3, "product.updated");
const tier3ByName = Object.fromEntries(tier3.map((e) => [e.name, e.value]));
assert.equal(tier3ByName["retention.ms"], String(7 * DAY_MS));
assert.equal(tier3ByName["segment.bytes"], undefined);
assert.equal(tier3ByName["cleanup.policy"], "delete");

// 4. Backwards-compatible single-argument call omits topic-level config
assert.deepEqual(getTopicConfigEntries(3), [
  { name: "min.insync.replicas", value: "2" },
]);
console.log("✓ Topic config entries include retention/segment budgets");

for (const [k, v] of [
  ["KAFKA_TIER1_RETENTION_MS", prev.t1],
  ["KAFKA_TIER2_RETENTION_MS", prev.t2],
  ["KAFKA_TIER3_RETENTION_MS", prev.t3],
  ["KAFKA_DEFAULT_RETENTION_MS", prev.def],
  ["KAFKA_DLQ_RETENTION_MS", prev.dlq],
] as const) {
  if (v !== undefined) process.env[k] = v;
}

console.log("\nAll Kafka retention policy tests passed.");
