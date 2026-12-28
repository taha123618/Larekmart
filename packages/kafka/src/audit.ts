import crypto from "node:crypto";
import { isSensitiveLogKey } from "@repo/monitoring";
import type { KafkaProducer } from "./producer";

/**
 * Append-only security audit stream. Contract mirrors `@repo/types` `audit.ts`
 * (kept structurally identical here because `@repo/kafka` stays dependency-light
 * so services can emit audit records without importing the full domain schema).
 */
export const SECURITY_AUDIT_TOPIC = "audit.security.events" as const;

export const SECURITY_AUDIT_SEVERITIES = [
  "INFO",
  "WARNING",
  "CRITICAL",
] as const;
export type SecurityAuditSeverity = (typeof SECURITY_AUDIT_SEVERITIES)[number];

export const SECURITY_AUDIT_CATEGORIES = [
  "AUTHENTICATION",
  "AUTHORIZATION",
  "RATE_LIMIT",
  "SECRET_ACCESS",
  "ADMIN_ACTION",
  "DATA_ACCESS",
  "INPUT_REJECTION",
  "CONFIGURATION",
  "OTHER",
] as const;
export type SecurityAuditCategory = (typeof SECURITY_AUDIT_CATEGORIES)[number];

export const SECURITY_AUDIT_OUTCOMES = [
  "SUCCESS",
  "FAILURE",
  "DENIED",
  "ERROR",
] as const;
export type SecurityAuditOutcome = (typeof SECURITY_AUDIT_OUTCOMES)[number];

export const SECURITY_AUDIT_ACTOR_TYPES = [
  "USER",
  "ADMIN",
  "SELLER",
  "SERVICE",
  "ANONYMOUS",
  "SYSTEM",
] as const;
export type SecurityAuditActorType =
  (typeof SECURITY_AUDIT_ACTOR_TYPES)[number];

export type SecurityAuditMetadata = Record<string, string | number | boolean>;

export interface SecurityAuditEvent {
  eventId: string;
  eventType: string;
  category: SecurityAuditCategory;
  severity: SecurityAuditSeverity;
  outcome: SecurityAuditOutcome;
  service: string;
  actorType: SecurityAuditActorType;
  actorId?: string;
  targetType?: string;
  targetId?: string;
  requestId?: string;
  traceId?: string;
  ipHash: string;
  occurredAt: string;
  metadata: SecurityAuditMetadata;
}

export interface SecurityAuditEventInput {
  eventId?: string;
  eventType: string;
  category: SecurityAuditCategory;
  severity: SecurityAuditSeverity;
  outcome: SecurityAuditOutcome;
  service: string;
  actorType: SecurityAuditActorType;
  actorId?: string;
  targetType?: string;
  targetId?: string;
  requestId?: string;
  traceId?: string;
  ipHash?: string;
  ipAddress?: string;
  occurredAt?: string;
  metadata?: Record<string, unknown>;
}

const MAX_METADATA_ENTRIES = 32;
const MAX_METADATA_KEY_LENGTH = 128;
const MAX_METADATA_VALUE_LENGTH = 512;
const SHA256_HEX = /^[a-f0-9]{64}$/;

/**
 * Hashes a source IP with SHA-256 so audit records remain correlatable without
 * persisting personal data. Missing IPs collapse to a stable zero digest.
 */
export function hashIpAddress(ipAddress?: string | null): string {
  const normalized = (ipAddress ?? "").trim();
  if (!normalized) return "0".repeat(64);
  return crypto.createHash("sha256").update(normalized).digest("hex");
}

/**
 * Flattens audit metadata to bounded primitives and drops credential/PII keys
 * using the same deny-list as `@repo/monitoring` log redaction.
 */
export function sanitizeAuditMetadata(
  metadata?: Record<string, unknown> | null,
): SecurityAuditMetadata {
  if (!metadata) return {};
  const output: SecurityAuditMetadata = {};
  let count = 0;

  for (const [rawKey, rawValue] of Object.entries(metadata)) {
    if (count >= MAX_METADATA_ENTRIES) break;
    const key = String(rawKey).trim();
    if (!key || key.length > MAX_METADATA_KEY_LENGTH) continue;
    if (isSensitiveLogKey(key)) continue;

    if (typeof rawValue === "string") {
      output[key] = rawValue.slice(0, MAX_METADATA_VALUE_LENGTH);
    } else if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
      output[key] = rawValue;
    } else if (typeof rawValue === "boolean") {
      output[key] = rawValue;
    } else {
      // Nested objects/arrays/null are intentionally dropped from audit records.
      continue;
    }
    count++;
  }

  return output;
}

function assertAllowed<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new Error(
      `Invalid security audit ${field}: "${String(value)}". Expected one of ${allowed.join(", ")}`,
    );
  }
  return value as T;
}

function assertBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
  required = false,
): string | undefined {
  if (value === undefined || value === null) {
    if (required) throw new Error(`Missing security audit ${field}`);
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`Security audit ${field} must be a string`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw new Error(`Missing security audit ${field}`);
    return undefined;
  }
  if (trimmed.length > maxLength) {
    throw new Error(`Security audit ${field} exceeds ${maxLength} characters`);
  }
  return trimmed;
}

/**
 * Builds and validates a canonical security audit event. Throws on invalid
 * enum values or empty required fields so callers fail closed rather than
 * publishing malformed records. Never includes raw IP addresses.
 */
export function buildSecurityAuditEvent(
  input: SecurityAuditEventInput,
): SecurityAuditEvent {
  const eventType = assertBoundedString(
    input.eventType,
    "eventType",
    128,
    true,
  )!;
  const service = assertBoundedString(input.service, "service", 128, true)!;
  const category = assertAllowed(
    input.category,
    SECURITY_AUDIT_CATEGORIES,
    "category",
  );
  const severity = assertAllowed(
    input.severity,
    SECURITY_AUDIT_SEVERITIES,
    "severity",
  );
  const outcome = assertAllowed(
    input.outcome,
    SECURITY_AUDIT_OUTCOMES,
    "outcome",
  );
  const actorType = assertAllowed(
    input.actorType,
    SECURITY_AUDIT_ACTOR_TYPES,
    "actorType",
  );

  const eventId =
    assertBoundedString(input.eventId, "eventId", 128, false) ??
    `aud_${crypto.randomUUID()}`;

  let ipHash: string;
  if (input.ipHash !== undefined) {
    const provided = assertBoundedString(input.ipHash, "ipHash", 64, true)!;
    if (!SHA256_HEX.test(provided)) {
      throw new Error(
        "Security audit ipHash must be a 64-character lowercase hex digest",
      );
    }
    ipHash = provided;
  } else {
    ipHash = hashIpAddress(input.ipAddress);
  }

  const occurredAt =
    assertBoundedString(input.occurredAt, "occurredAt", 64, false) ??
    new Date().toISOString();
  if (Number.isNaN(Date.parse(occurredAt))) {
    throw new Error("Security audit occurredAt must be an ISO-8601 timestamp");
  }

  const event: SecurityAuditEvent = {
    eventId,
    eventType,
    category,
    severity,
    outcome,
    service,
    actorType,
    ipHash,
    occurredAt,
    metadata: sanitizeAuditMetadata(input.metadata),
  };

  const actorId = assertBoundedString(input.actorId, "actorId", 128);
  const targetType = assertBoundedString(input.targetType, "targetType", 64);
  const targetId = assertBoundedString(input.targetId, "targetId", 128);
  const requestId = assertBoundedString(input.requestId, "requestId", 128);
  const traceId = assertBoundedString(input.traceId, "traceId", 128);
  if (actorId) event.actorId = actorId;
  if (targetType) event.targetType = targetType;
  if (targetId) event.targetId = targetId;
  if (requestId) event.requestId = requestId;
  if (traceId) event.traceId = traceId;

  return event;
}

/**
 * Publishes a validated security audit event to the append-only audit topic.
 * The partition key keeps events for one actor ordered. `createProducer`
 * injects the active W3C trace context into the message headers.
 */
export async function publishSecurityAuditEvent(
  producer: Pick<KafkaProducer, "send">,
  input: SecurityAuditEventInput,
): Promise<SecurityAuditEvent> {
  const event = buildSecurityAuditEvent(input);
  await producer.send(
    SECURITY_AUDIT_TOPIC,
    { value: event },
    {
      key: event.actorId || event.eventId,
      headers: {
        "x-audit-event-id": event.eventId,
        "x-audit-category": event.category,
        "x-audit-service": event.service,
      },
    },
  );
  return event;
}
