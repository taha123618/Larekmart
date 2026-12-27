import {
  buildOutboxEvent,
  createOutboxRelay,
  type OutboxEventEnvelope,
  type OutboxEventInput,
} from "@repo/kafka";
import { db, pool } from "../db/connection.js";
import { outboxEvents } from "../db/schema.js";
import { commissionEventProducer } from "../kafka/producer.js";
import { createCommissionOutboxStore } from "./outbox.store.js";

/**
 * Enqueues an outbox row using the caller's Drizzle client. Pass the active
 * transaction (`tx`) so the event commits atomically with the business write.
 */
export async function enqueueCommissionOutboxEvent(
  client: Pick<typeof db, "insert">,
  input: OutboxEventInput,
): Promise<OutboxEventEnvelope> {
  const envelope = buildOutboxEvent(input);
  await client.insert(outboxEvents).values({
    id: envelope.id,
    topic: envelope.topic,
    payload: envelope.payload,
    headers: envelope.headers,
    partitionKey: envelope.partitionKey,
  });
  return envelope;
}

export const commissionOutboxRelay = createOutboxRelay({
  serviceName: "commission-service",
  store: createCommissionOutboxStore(pool),
  producer: commissionEventProducer,
  intervalMs: Number(process.env.COMMISSION_OUTBOX_INTERVAL_MS ?? 2000),
  batchSize: Number(process.env.COMMISSION_OUTBOX_BATCH_SIZE ?? 50),
  leaseMs: Number(process.env.COMMISSION_OUTBOX_LEASE_MS ?? 30000),
  retryDelayMs: Number(process.env.COMMISSION_OUTBOX_RETRY_DELAY_MS ?? 5000),
});
