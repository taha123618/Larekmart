export { createKafkaClient } from "./client";
export {
  applyKafkaJsNode20Compat,
  type KafkaJsCompatResult,
} from "./kafkajs-compat";
export {
  createProducer,
  type KafkaProducer,
  type KafkaSendOptions,
} from "./producer";
export {
  createConsumer,
  type ConsumerRetryOptions,
  type KafkaBatchItem,
  type KafkaBatchConsumerConfig,
} from "./consumer";
export {
  initializeTopics,
  ALL_LAREKMART_TOPICS,
  TIER_1_TOPICS,
  TIER_2_TOPICS,
  TIER_3_TOPICS,
  getTopicTier,
  getTopicPartitionCount,
  getTopicReplicationFactor,
  getTopicRetentionMs,
  getTopicConfigEntries,
  type TopicTier,
} from "./init-topics";
export {
  initializeSchemas,
  CORE_EVENT_SCHEMAS,
  validatePayloadAgainstSchema,
  type JsonSchemaDefinition,
  type JsonSchemaProperty,
} from "./init-schemas";
export {
  createEventAttestation,
  verifyEventAttestation,
  type EventAttestationType,
  type AttestationPayloadInput,
  type VerifyAttestationInput,
} from "./attestation";
export {
  OUTBOX_STATUSES,
  buildOutboxEvent,
  createOutboxRelay,
  derivePartitionKey,
  type OutboxStatus,
  type OutboxEventRecord,
  type OutboxStore,
  type ClaimOutboxBatchParams,
  type OutboxEventInput,
  type OutboxEventEnvelope,
  type OutboxRelayOptions,
  type OutboxRelay,
} from "./outbox";
export {
  POSTGRES_OUTBOX_DDL,
  MYSQL_OUTBOX_DDL,
  createPgOutboxExecutor,
  createPrismaOutboxExecutor,
  createMysqlOutboxExecutor,
  createPostgresOutboxStore,
  createMysqlOutboxStore,
  enqueuePostgresOutboxEvent,
  enqueueMysqlOutboxEvent,
  type OutboxSqlExecutor,
  type OutboxSqlResult,
  type PgQueryable,
  type PrismaRawClient,
  type MysqlConnectionLike,
  type MysqlPoolLike,
} from "./outbox-sql";
export {
  discoverDlqTopics,
  getDlqTopicSummaries,
  fetchDlqRecords,
  parseKafkaHeaders,
} from "./dlq/inspector";
export { replayDeadLetter, replayDeadLettersBatch } from "./dlq/replayer";
export { runDlqMirrorWorker } from "./dlq/mirror-worker";
export type {
  DeadLetterRecord,
  DeadLetterStatus,
  DeadLetterHeaders,
  DlqTopicSummary,
  ReplayOptions,
  ReplayResult,
} from "./dlq/types";
export {
  SchemaRegistryClient,
  schemaRegistry,
  CONFLUENT_MAGIC_BYTE,
  WIRE_FORMAT_HEADER_LENGTH,
  type SchemaType,
  type CompatibilityLevel,
  type SchemaRegistryOptions,
  type RegisteredSchema,
  type SchemaRegistrationInput,
  type DecodedMessage,
} from "./schema-registry/index";
export {
  SECURITY_AUDIT_TOPIC,
  SECURITY_AUDIT_SEVERITIES,
  SECURITY_AUDIT_CATEGORIES,
  SECURITY_AUDIT_OUTCOMES,
  SECURITY_AUDIT_ACTOR_TYPES,
  hashIpAddress,
  sanitizeAuditMetadata,
  buildSecurityAuditEvent,
  publishSecurityAuditEvent,
  type SecurityAuditSeverity,
  type SecurityAuditCategory,
  type SecurityAuditOutcome,
  type SecurityAuditActorType,
  type SecurityAuditMetadata,
  type SecurityAuditEvent,
  type SecurityAuditEventInput,
} from "./audit";
