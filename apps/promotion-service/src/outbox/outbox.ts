import {
  createOutboxRelay,
  createPgOutboxExecutor,
  createPostgresOutboxStore,
  enqueuePostgresOutboxEvent,
  type OutboxEventEnvelope,
  type OutboxEventInput,
  type OutboxRelay,
} from "@repo/kafka";
import { pool } from "../db/connection.js";
import { producer } from "../utils/kafka.js";

const executor = createPgOutboxExecutor(pool);

export const promotionOutboxRelay: OutboxRelay = createOutboxRelay({
  serviceName: "promotion-service",
  store: createPostgresOutboxStore(executor),
  producer,
  intervalMs: Number(process.env.PROMOTION_OUTBOX_INTERVAL_MS ?? 2_000),
  batchSize: Number(process.env.PROMOTION_OUTBOX_BATCH_SIZE ?? 50),
  leaseMs: Number(process.env.PROMOTION_OUTBOX_LEASE_MS ?? 30_000),
  retryDelayMs: Number(process.env.PROMOTION_OUTBOX_RETRY_DELAY_MS ?? 5_000),
});

export function startPromotionOutboxRelay(): void {
  if (process.env.NODE_ENV === "test") return;
  promotionOutboxRelay.start();
}

export function stopPromotionOutboxRelay(): Promise<void> {
  return promotionOutboxRelay.stop();
}

/**
 * Durably enqueues a promotion domain event into `outbox_events` and nudges
 * the relay so the publish latency stays close to the legacy direct send.
 */
export async function enqueuePromotionOutboxEvent(
  input: OutboxEventInput,
): Promise<OutboxEventEnvelope> {
  const envelope = await enqueuePostgresOutboxEvent(executor, input);
  if (process.env.NODE_ENV !== "test") promotionOutboxRelay.trigger();
  return envelope;
}
