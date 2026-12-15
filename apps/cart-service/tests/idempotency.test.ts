import assert from "node:assert";
import {
  resolveCartEventId,
  recordProcessedEventIdempotently,
} from "../src/consumers/product.consumer.js";
import { ProcessedEventSchema } from "@repo/cart-db";

async function runCartIdempotencyTests() {
  console.log("=== Cart Service Event Idempotency & Deduplication Tests ===");

  // 1. Kafka x-event-id header takes highest precedence over payload fields
  const fromHeader = resolveCartEventId(
    "prod_upd",
    "42",
    { id: 42, eventId: "evt-body-1", price: 199 },
    "evt-header-99",
  );
  assert.strictEqual(fromHeader, "evt-header-99");
  console.log("  ✓ x-event-id header takes precedence over body and hash");

  // 2. Payload eventId takes precedence when header is absent
  const fromBody = resolveCartEventId("prod_upd", "42", {
    id: 42,
    eventId: "evt-body-1",
    price: 199,
  });
  assert.strictEqual(fromBody, "evt-body-1");
  console.log("  ✓ Envelope payload.eventId preserved when header absent");

  // 3. Fallback digest is deterministic across replays & key orderings (never Date.now())
  const digestA = resolveCartEventId("prod_upd", "42", {
    id: 42,
    price: 199,
    name: "Widget",
  });
  await new Promise((r) => setTimeout(r, 15));
  const digestB = resolveCartEventId("prod_upd", "42", {
    name: "Widget",
    price: 199,
    id: 42,
  });
  assert.strictEqual(digestA, digestB);
  assert.ok(digestA.startsWith("prod_upd_42_"));
  console.log(
    "  ✓ Fallback SHA-256 eventId is deterministic across replays and key order",
  );

  // 4. Different payloads produce distinct eventIds
  const digestC = resolveCartEventId("prod_upd", "42", {
    id: 42,
    price: 249,
    name: "Widget",
  });
  assert.notStrictEqual(digestA, digestC);
  console.log("  ✓ Distinct payload mutations yield distinct eventIds");

  // 5. ProcessedEvent schema enforces a unique index on eventId
  const eventIdPath = ProcessedEventSchema.path("eventId") as {
    options?: { unique?: boolean };
  };
  assert.strictEqual(
    eventIdPath?.options?.unique,
    true,
    "ProcessedEvent.eventId must declare unique: true",
  );
  console.log("  ✓ ProcessedEventSchema enforces unique index on eventId");

  // 6. Concurrent MongoDB E11000 duplicate-key race is safely treated as duplicate
  const recorded = await recordProcessedEventIdempotently(
    { eventId: "evt-1", eventType: "product.updated", aggregateId: "42" },
    async () => ({ ok: true }),
  );
  assert.strictEqual(recorded, "recorded");

  const dup = await recordProcessedEventIdempotently(
    { eventId: "evt-1", eventType: "product.updated", aggregateId: "42" },
    async () => {
      const err = new Error("E11000 duplicate key error") as Error & {
        code?: number;
      };
      err.code = 11000;
      throw err;
    },
  );
  assert.strictEqual(dup, "duplicate");

  await assert.rejects(
    () =>
      recordProcessedEventIdempotently(
        { eventId: "evt-2", eventType: "product.updated", aggregateId: "42" },
        async () => {
          throw new Error("MongoNetworkError: connection reset");
        },
      ),
    /MongoNetworkError/,
  );
  console.log(
    "  ✓ E11000 duplicate-key race deduplicated cleanly while transient DB errors propagate",
  );

  console.log("=== ALL CART IDEMPOTENCY TESTS PASSED ===");
}

runCartIdempotencyTests()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
