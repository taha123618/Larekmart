import { z } from "zod";

export const SECURITY_AUDIT_TOPIC = "audit.security.events" as const;

export const SecurityAuditSeverityEnum = z.enum([
  "INFO",
  "WARNING",
  "CRITICAL",
]);
export type SecurityAuditSeverity = z.infer<typeof SecurityAuditSeverityEnum>;

export const SecurityAuditCategoryEnum = z.enum([
  "AUTHENTICATION",
  "AUTHORIZATION",
  "RATE_LIMIT",
  "SECRET_ACCESS",
  "ADMIN_ACTION",
  "DATA_ACCESS",
  "INPUT_REJECTION",
  "CONFIGURATION",
  "OTHER",
]);
export type SecurityAuditCategory = z.infer<typeof SecurityAuditCategoryEnum>;

export const SecurityAuditOutcomeEnum = z.enum([
  "SUCCESS",
  "FAILURE",
  "DENIED",
  "ERROR",
]);
export type SecurityAuditOutcome = z.infer<typeof SecurityAuditOutcomeEnum>;

export const SecurityAuditActorTypeEnum = z.enum([
  "USER",
  "ADMIN",
  "SELLER",
  "SERVICE",
  "ANONYMOUS",
  "SYSTEM",
]);
export type SecurityAuditActorType = z.infer<typeof SecurityAuditActorTypeEnum>;

/**
 * Flat primitive-only metadata. Free-form nested payloads are rejected so audit
 * records stay indexable and cannot smuggle credential blobs or PII graphs.
 */
export const SecurityAuditMetadataSchema = z.record(
  z.string().min(1).max(128),
  z.union([z.string().max(512), z.number().finite(), z.boolean()]),
);
export type SecurityAuditMetadata = z.infer<typeof SecurityAuditMetadataSchema>;

const timestampSchema = z.string().datetime({ offset: true });

export const SecurityAuditEventSchema = z
  .object({
    eventId: z.string().min(1).max(128),
    eventType: z.string().min(1).max(128),
    category: SecurityAuditCategoryEnum,
    severity: SecurityAuditSeverityEnum,
    outcome: SecurityAuditOutcomeEnum,
    service: z.string().min(1).max(128),
    actorType: SecurityAuditActorTypeEnum,
    actorId: z.string().max(128).optional(),
    targetType: z.string().max(64).optional(),
    targetId: z.string().max(128).optional(),
    requestId: z.string().max(128).optional(),
    traceId: z.string().max(128).optional(),
    /** SHA-256 hash of the source IP; raw IPs are never persisted in audit records. */
    ipHash: z.string().regex(/^[a-f0-9]{64}$/),
    /** ISO-8601 timestamp captured at emission time. */
    occurredAt: timestampSchema,
    metadata: SecurityAuditMetadataSchema.default({}),
  })
  .strict();

export type SecurityAuditEvent = z.infer<typeof SecurityAuditEventSchema>;

/**
 * Producer-facing input. `eventId`, `occurredAt`, and `metadata` are filled in
 * by the shared audit producer when omitted.
 */
export const SecurityAuditEventInputSchema = SecurityAuditEventSchema.omit({
  eventId: true,
  occurredAt: true,
  metadata: true,
  ipHash: true,
}).extend({
  eventId: z.string().min(1).max(128).optional(),
  occurredAt: timestampSchema.optional(),
  metadata: SecurityAuditMetadataSchema.optional(),
  /** Pre-computed SHA-256 hash of the source IP. */
  ipHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  /** Raw source IP; the producer hashes it with SHA-256 and never persists it. */
  ipAddress: z.string().max(64).optional(),
});

export type SecurityAuditEventInput = z.infer<
  typeof SecurityAuditEventInputSchema
>;
