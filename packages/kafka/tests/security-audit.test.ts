import assert from "node:assert/strict";
import {
  SECURITY_AUDIT_TOPIC,
  hashIpAddress,
  sanitizeAuditMetadata,
  buildSecurityAuditEvent,
  publishSecurityAuditEvent,
} from "../src/audit.js";
import {
  ALL_LAREKMART_TOPICS,
  getTopicRetentionMs,
  getTopicConfigEntries,
} from "../src/init-topics.js";

const DAY_MS = 24 * 60 * 60 * 1000;

console.log("=== Security Audit Event Producer & Topic Tests ===\n");

// 1. hashIpAddress is deterministic SHA-256 and never returns raw IPs
const hashA = hashIpAddress("203.0.113.9");
const hashB = hashIpAddress("203.0.113.9");
assert.equal(hashA, hashB);
assert.match(hashA, /^[a-f0-9]{64}$/);
assert.notEqual(hashA, "203.0.113.9");
assert.equal(hashIpAddress(undefined), "0".repeat(64));
assert.equal(hashIpAddress("   "), "0".repeat(64));
console.log("✓ hashIpAddress produces deterministic SHA-256 digests");

// 2. Metadata sanitization drops credential/PII keys and nested payloads
const metadata = sanitizeAuditMetadata({
  route: "/api/v1/orders",
  statusCode: 403,
  retryable: false,
  password: "hunter2",
  authorization: "Bearer abc",
  email: "user@example.com",
  ipAddress: "198.51.100.7",
  nested: { token: "nested-secret" },
  list: ["a", "b"],
  huge: "x".repeat(2000),
});
assert.equal(metadata.route, "/api/v1/orders");
assert.equal(metadata.statusCode, 403);
assert.equal(metadata.retryable, false);
assert.equal("password" in metadata, false);
assert.equal("authorization" in metadata, false);
assert.equal("email" in metadata, false);
assert.equal("ipAddress" in metadata, false);
assert.equal("nested" in metadata, false);
assert.equal("list" in metadata, false);
assert.equal((metadata.huge as string).length, 512);
console.log("✓ sanitizeAuditMetadata strips secrets/PII and bounds values");

// 3. buildSecurityAuditEvent fills identifiers and hashes raw IP
const event = buildSecurityAuditEvent({
  eventType: "auth.token.invalid",
  category: "AUTHENTICATION",
  severity: "WARNING",
  outcome: "DENIED",
  service: "api-gateway",
  actorType: "ANONYMOUS",
  requestId: "req-1",
  traceId: "trace-1",
  ipAddress: "203.0.113.9",
  metadata: { reason: "tampered_signature", token: "should-drop" },
});
assert.match(event.eventId, /^aud_[0-9a-f-]{36}$/);
assert.ok(!Number.isNaN(Date.parse(event.occurredAt)));
assert.equal(event.ipHash, hashA);
assert.deepEqual(event.metadata, { reason: "tampered_signature" });
const serialized = JSON.stringify(event);
assert.equal(serialized.includes("203.0.113.9"), false);
assert.equal(serialized.includes("should-drop"), false);
console.log("✓ buildSecurityAuditEvent produces canonical, PII-free records");

// 4. Validation fails closed on malformed input
assert.throws(() =>
  buildSecurityAuditEvent({
    eventType: "",
    category: "AUTHENTICATION",
    severity: "WARNING",
    outcome: "DENIED",
    service: "api-gateway",
    actorType: "ANONYMOUS",
  }),
);
assert.throws(() =>
  buildSecurityAuditEvent({
    eventType: "x.y",
    category: "NOT_A_CATEGORY" as never,
    severity: "WARNING",
    outcome: "DENIED",
    service: "api-gateway",
    actorType: "ANONYMOUS",
  }),
);
assert.throws(() =>
  buildSecurityAuditEvent({
    eventType: "x.y",
    category: "AUTHENTICATION",
    severity: "DEBUG" as never,
    outcome: "DENIED",
    service: "api-gateway",
    actorType: "ANONYMOUS",
  }),
);
assert.throws(() =>
  buildSecurityAuditEvent({
    eventType: "x.y",
    category: "AUTHENTICATION",
    severity: "WARNING",
    outcome: "DENIED",
    service: "api-gateway",
    actorType: "ANONYMOUS",
    occurredAt: "not-a-date",
  }),
);
assert.throws(() =>
  buildSecurityAuditEvent({
    eventType: "x.y",
    category: "AUTHENTICATION",
    severity: "WARNING",
    outcome: "DENIED",
    service: "api-gateway",
    actorType: "ANONYMOUS",
    ipHash: "not-hex",
  }),
);
console.log("✓ Validation rejects malformed audit events");

// 5. publishSecurityAuditEvent sends to audit topic with key + headers
const sent: Array<{ topic: string; message: unknown; options: unknown }> = [];
const fakeProducer = {
  send: async (topic: string, message: object, options?: unknown) => {
    sent.push({ topic, message, options });
  },
};
const published = await publishSecurityAuditEvent(fakeProducer, {
  eventType: "admin.user.suspended",
  category: "ADMIN_ACTION",
  severity: "CRITICAL",
  outcome: "SUCCESS",
  service: "user-service",
  actorType: "ADMIN",
  actorId: "admin_7",
  targetType: "user",
  targetId: "user_42",
  ipAddress: "203.0.113.9",
});
assert.equal(sent.length, 1);
const first = sent[0];
assert.ok(first);
assert.equal(first.topic, SECURITY_AUDIT_TOPIC);
assert.deepEqual(first.message, { value: published });
const options = first.options as {
  key: string;
  headers: Record<string, string>;
};
assert.equal(options.key, "admin_7");
assert.equal(options.headers["x-audit-event-id"], published.eventId);
assert.equal(options.headers["x-audit-category"], "ADMIN_ACTION");
assert.equal(options.headers["x-audit-service"], "user-service");
console.log(
  "✓ publishSecurityAuditEvent publishes with partition key & headers",
);

// 6. Topic registration, long retention, and config entries
assert.ok(
  (ALL_LAREKMART_TOPICS as readonly string[]).includes(SECURITY_AUDIT_TOPIC),
  "audit.security.events must be registered in ALL_LAREKMART_TOPICS",
);
const previousAuditRetention = process.env.KAFKA_AUDIT_RETENTION_MS;
delete process.env.KAFKA_AUDIT_RETENTION_MS;
assert.equal(getTopicRetentionMs(SECURITY_AUDIT_TOPIC), 365 * DAY_MS);
process.env.KAFKA_AUDIT_RETENTION_MS = String(30 * DAY_MS);
assert.equal(getTopicRetentionMs(SECURITY_AUDIT_TOPIC), 30 * DAY_MS);
if (previousAuditRetention === undefined) {
  delete process.env.KAFKA_AUDIT_RETENTION_MS;
} else {
  process.env.KAFKA_AUDIT_RETENTION_MS = previousAuditRetention;
}

delete process.env.KAFKA_AUDIT_RETENTION_MS;
const entries = getTopicConfigEntries(3, SECURITY_AUDIT_TOPIC);
const byName = Object.fromEntries(entries.map((e) => [e.name, e.value]));
assert.equal(byName["min.insync.replicas"], "2");
assert.equal(byName["retention.ms"], String(365 * DAY_MS));
assert.equal(byName["cleanup.policy"], "delete");
assert.equal(byName["segment.bytes"], "268435456");
console.log("✓ audit.security.events registered with 1-year retention config");

console.log("\n=== All Security Audit Producer Tests Passed ===");
