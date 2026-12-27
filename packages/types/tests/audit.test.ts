import assert from "node:assert/strict";
import {
  SECURITY_AUDIT_TOPIC,
  SecurityAuditEventSchema,
  SecurityAuditEventInputSchema,
} from "../src/audit.js";

console.log("=== Security Audit Contract Schema Tests ===\n");

assert.equal(SECURITY_AUDIT_TOPIC, "audit.security.events");

const valid = {
  eventId: "aud_1",
  eventType: "rate_limit.exceeded",
  category: "RATE_LIMIT",
  severity: "WARNING",
  outcome: "DENIED",
  service: "api-gateway",
  actorType: "USER",
  actorId: "user_1",
  requestId: "req_1",
  ipHash: "a".repeat(64),
  occurredAt: "2026-01-01T00:00:00.000Z",
  metadata: { route: "/api/v1/search", limit: 10 },
};

assert.deepEqual(SecurityAuditEventSchema.parse(valid), valid);
console.log("✓ Valid event parses unchanged");

// Metadata defaults to empty object
const withoutMetadata = { ...valid };
delete (withoutMetadata as Record<string, unknown>).metadata;
assert.deepEqual(SecurityAuditEventSchema.parse(withoutMetadata).metadata, {});
console.log("✓ Metadata defaults to {}");

// Unknown top-level properties are rejected (strict)
assert.throws(() =>
  SecurityAuditEventSchema.parse({ ...valid, rawIp: "203.0.113.9" }),
);
console.log("✓ Unknown properties rejected");

// Bad digests, timestamps, enums, and nested metadata are rejected
assert.throws(() =>
  SecurityAuditEventSchema.parse({ ...valid, ipHash: "203.0.113.9" }),
);
assert.throws(() =>
  SecurityAuditEventSchema.parse({ ...valid, ipHash: "A".repeat(64) }),
);
assert.throws(() =>
  SecurityAuditEventSchema.parse({ ...valid, occurredAt: "yesterday" }),
);
assert.throws(() =>
  SecurityAuditEventSchema.parse({ ...valid, severity: "DEBUG" }),
);
assert.throws(() =>
  SecurityAuditEventSchema.parse({ ...valid, actorType: "ROOT" }),
);
assert.throws(() =>
  SecurityAuditEventSchema.parse({
    ...valid,
    metadata: { nested: { password: "x" } },
  }),
);
assert.throws(() =>
  SecurityAuditEventSchema.parse({
    ...valid,
    metadata: { long: "x".repeat(513) },
  }),
);
console.log("✓ Invalid fields and nested metadata rejected");

// Input schema allows raw ipAddress and omits generated fields
const input = SecurityAuditEventInputSchema.parse({
  eventType: "auth.failed",
  category: "AUTHENTICATION",
  severity: "WARNING",
  outcome: "FAILURE",
  service: "auth-service",
  actorType: "ANONYMOUS",
  ipAddress: "203.0.113.9",
});
assert.equal(input.ipAddress, "203.0.113.9");
assert.equal("eventId" in input, false);
console.log("✓ Input schema accepts ipAddress and optional generated fields");

console.log("\n=== All Security Audit Contract Tests Passed ===");
