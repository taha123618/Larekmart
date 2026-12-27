import {
  createOutboxRelay,
  createPostgresOutboxStore,
  createPrismaOutboxExecutor,
  enqueuePostgresOutboxEvent,
  type OutboxEventEnvelope,
  type OutboxEventInput,
  type OutboxRelay,
} from "@repo/kafka";
import { prisma } from "@repo/catalog-db";
import { producer } from "../utils/kafka.js";

const executor = createPrismaOutboxExecutor(prisma);

export const catalogOutboxRelay: OutboxRelay = createOutboxRelay({
  serviceName: "catalog-service",
  store: createPostgresOutboxStore(executor),
  producer,
  intervalMs: Number(process.env.CATALOG_OUTBOX_INTERVAL_MS ?? 2_000),
  batchSize: Number(process.env.CATALOG_OUTBOX_BATCH_SIZE ?? 50),
  leaseMs: Number(process.env.CATALOG_OUTBOX_LEASE_MS ?? 30_000),
  retryDelayMs: Number(process.env.CATALOG_OUTBOX_RETRY_DELAY_MS ?? 5_000),
});

export function startCatalogOutboxRelay(): void {
  if (process.env.NODE_ENV === "test") return;
  catalogOutboxRelay.start();
}

export function stopCatalogOutboxRelay(): Promise<void> {
  return catalogOutboxRelay.stop();
}

/** Durably enqueues a catalog lifecycle event and nudges the polling relay. */
export async function enqueueCatalogOutboxEvent(
  input: OutboxEventInput,
): Promise<OutboxEventEnvelope> {
  const envelope = await enqueuePostgresOutboxEvent(executor, input);
  if (process.env.NODE_ENV !== "test") catalogOutboxRelay.trigger();
  return envelope;
}
