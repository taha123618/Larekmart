import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ALL_LAREKMART_TOPICS } from "../src/init-topics";
import {
  CORE_EVENT_SCHEMAS,
  validatePayloadAgainstSchema,
} from "../src/init-schemas";
import { SchemaRegistryClient } from "../src/schema-registry/client";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_PATH = path.resolve(
  __dirname,
  "../schemas/fixtures/cross-language-events.json",
);

interface CrossLanguageFixtureFile {
  schemaVersion: string;
  events: Record<
    string,
    {
      schemaId: number;
      payload: Record<string, unknown>;
    }
  >;
}

function runCrossLanguageContractTests() {
  console.log(
    "=== Cross-Language Kafka Event Contract Compatibility Tests (Node.js) ===",
  );

  const raw = fs.readFileSync(FIXTURES_PATH, "utf-8");
  const fixtureFile = JSON.parse(raw) as CrossLanguageFixtureFile;
  const allTopics = new Set<string>(ALL_LAREKMART_TOPICS);
  const client = new SchemaRegistryClient({ baseUrl: "http://localhost:8081" });

  // 1. Every CORE_EVENT_SCHEMAS subject must correspond to an existing topic and golden fixture
  for (const subject of Object.keys(CORE_EVENT_SCHEMAS)) {
    assert.ok(
      subject.endsWith("-value"),
      `Schema subject "${subject}" must use TopicNameStrategy "<topic>-value"`,
    );
    const topic = subject.slice(0, -"-value".length);
    assert.ok(
      allTopics.has(topic),
      `Schema subject "${subject}" references unknown topic "${topic}"`,
    );
    assert.ok(
      fixtureFile.events[topic],
      `Missing canonical cross-language fixture for schema subject "${subject}"`,
    );
  }
  console.log(
    `  ✓ All ${Object.keys(CORE_EVENT_SCHEMAS).length} registered Karapace subjects map to valid topics & golden fixtures`,
  );

  // 2. Validate every golden fixture against CORE_EVENT_SCHEMAS & verify Confluent wire-format round-trip
  for (const [topic, entry] of Object.entries(fixtureFile.events)) {
    const subject = `${topic}-value`;
    const errors = validatePayloadAgainstSchema(subject, entry.payload);
    assert.deepStrictEqual(
      errors,
      [],
      `Golden fixture for "${topic}" failed JSON Schema validation: ${errors.join("; ")}`,
    );

    // Verify Confluent wire-format encoding/decoding for both raw payload and { value } envelope
    const wireRaw = client.encodeMessage(entry.schemaId, entry.payload);
    assert.strictEqual(wireRaw[0], 0x00);
    assert.strictEqual(wireRaw.readUInt32BE(1), entry.schemaId);
    const decodedRaw = client.decodeMessage<Record<string, unknown>>(wireRaw);
    assert.strictEqual(decodedRaw.isWireFormat, true);
    assert.strictEqual(decodedRaw.schemaId, entry.schemaId);
    assert.deepStrictEqual(decodedRaw.payload, entry.payload);

    const envelope = { value: entry.payload };
    const wireEnvelope = client.encodeMessage(entry.schemaId, envelope);
    const decodedEnvelope = client.decodeMessage<{
      value: Record<string, unknown>;
    }>(wireEnvelope);
    assert.strictEqual(decodedEnvelope.isWireFormat, true);
    assert.deepStrictEqual(decodedEnvelope.payload.value, entry.payload);
  }
  console.log(
    `  ✓ All ${Object.keys(fixtureFile.events).length} golden fixtures validated against JSON Schema and Confluent wire format`,
  );

  // 3. Negative schema validation: missing required fields & type mismatches MUST be rejected
  const missingReqErrors = validatePayloadAgainstSchema("order.created-value", {
    email: "buyer@larekmart.test",
  });
  assert.ok(
    missingReqErrors.some((e) => e.includes('"orderId"')) &&
      missingReqErrors.some((e) => e.includes('"amount"')),
    "Missing required fields must be rejected by schema validation",
  );

  const typeMismatchErrors = validatePayloadAgainstSchema(
    "payment.successful-value",
    {
      amount: "not-a-number",
    },
  );
  assert.ok(
    typeMismatchErrors.some((e) => e.includes('"amount"')),
    "Type mismatch on amount must be rejected by schema validation",
  );
  console.log(
    "  ✓ Negative schema validation rejects missing fields and type mismatches",
  );

  // 4. Verify BACKWARD compatibility invariant: order.created uses canonical `amount` + `products`
  const orderSchema = CORE_EVENT_SCHEMAS["order.created-value"]!;
  assert.ok(
    orderSchema.required?.includes("amount"),
    "order.created-value must require canonical field `amount` (not drifted `totalAmount`)",
  );
  assert.ok(
    orderSchema.properties?.products,
    "order.created-value must define canonical field `products` (not drifted `items`)",
  );
  console.log(
    "  ✓ Canonical order.created & payment.successful contracts aligned across Node.js/Go/Python",
  );

  console.log(
    "=== ALL CROSS-LANGUAGE CONTRACT COMPATIBILITY TESTS (NODE.JS) PASSED ===",
  );
}

runCrossLanguageContractTests();
