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

export const wishlistOutboxRelay: OutboxRelay = createOutboxRelay({
  serviceName: "wishlist-service",
  store: createPostgresOutboxStore(executor),
  producer,
  intervalMs: Number(process.env.WISHLIST_OUTBOX_INTERVAL_MS ?? 2_000),
  batchSize: Number(process.env.WISHLIST_OUTBOX_BATCH_SIZE ?? 50),
  leaseMs: Number(process.env.WISHLIST_OUTBOX_LEASE_MS ?? 30_000),
  retryDelayMs: Number(process.env.WISHLIST_OUTBOX_RETRY_DELAY_MS ?? 5_000),
});

export function startWishlistOutboxRelay(): void {
  if (process.env.NODE_ENV === "test") return;
  wishlistOutboxRelay.start();
}

export function stopWishlistOutboxRelay(): Promise<void> {
  return wishlistOutboxRelay.stop();
}

/** Durably enqueues a wishlist domain event and triggers an immediate sweep. */
export async function enqueueWishlistOutboxEvent(
  input: OutboxEventInput,
): Promise<OutboxEventEnvelope> {
  const envelope = await enqueuePostgresOutboxEvent(executor, input);
  if (process.env.NODE_ENV !== "test") wishlistOutboxRelay.trigger();
  return envelope;
}
