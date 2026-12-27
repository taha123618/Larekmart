import {
  createOutboxRelay,
  createPgOutboxExecutor,
  createPostgresOutboxStore,
  enqueuePostgresOutboxEvent,
  type OutboxEventEnvelope,
  type OutboxEventInput,
  type OutboxRelay,
} from "@repo/kafka";
import { pool } from "../db/client.js";
import { producer } from "../utils/kafka.js";

const executor = createPgOutboxExecutor(pool);

export const mediaOutboxRelay: OutboxRelay = createOutboxRelay({
  serviceName: "media-service",
  store: createPostgresOutboxStore(executor),
  producer,
  intervalMs: Number(process.env.MEDIA_OUTBOX_INTERVAL_MS ?? 2_000),
  batchSize: Number(process.env.MEDIA_OUTBOX_BATCH_SIZE ?? 50),
  leaseMs: Number(process.env.MEDIA_OUTBOX_LEASE_MS ?? 30_000),
  retryDelayMs: Number(process.env.MEDIA_OUTBOX_RETRY_DELAY_MS ?? 5_000),
});

export function startMediaOutboxRelay(): void {
  if (process.env.NODE_ENV === "test") return;
  mediaOutboxRelay.start();
}

export function stopMediaOutboxRelay(): Promise<void> {
  return mediaOutboxRelay.stop();
}

/** Durably enqueues a media lifecycle event and nudges the polling relay. */
export async function enqueueMediaOutboxEvent(
  input: OutboxEventInput,
): Promise<OutboxEventEnvelope> {
  const envelope = await enqueuePostgresOutboxEvent(executor, input);
  if (process.env.NODE_ENV !== "test") mediaOutboxRelay.trigger();
  return envelope;
}
