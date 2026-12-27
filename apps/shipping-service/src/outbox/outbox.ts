import {
  createOutboxRelay,
  createPostgresOutboxStore,
  createPrismaOutboxExecutor,
  enqueuePostgresOutboxEvent,
  type OutboxEventEnvelope,
  type OutboxEventInput,
  type OutboxRelay,
} from "@repo/kafka";
import { prisma } from "@repo/shipping-db";
import { producer } from "../utils/kafka.js";

const executor = createPrismaOutboxExecutor(prisma);

export const shippingOutboxRelay: OutboxRelay = createOutboxRelay({
  serviceName: "shipping-service",
  store: createPostgresOutboxStore(executor),
  producer,
  intervalMs: Number(process.env.SHIPPING_OUTBOX_INTERVAL_MS ?? 2_000),
  batchSize: Number(process.env.SHIPPING_OUTBOX_BATCH_SIZE ?? 50),
  leaseMs: Number(process.env.SHIPPING_OUTBOX_LEASE_MS ?? 30_000),
  retryDelayMs: Number(process.env.SHIPPING_OUTBOX_RETRY_DELAY_MS ?? 5_000),
});

export function startShippingOutboxRelay(): void {
  if (process.env.NODE_ENV === "test") return;
  shippingOutboxRelay.start();
}

export function stopShippingOutboxRelay(): Promise<void> {
  return shippingOutboxRelay.stop();
}

/** Durably enqueues a shipping lifecycle event and nudges the polling relay. */
export async function enqueueShippingOutboxEvent(
  input: OutboxEventInput,
): Promise<OutboxEventEnvelope> {
  const envelope = await enqueuePostgresOutboxEvent(executor, input);
  if (process.env.NODE_ENV !== "test") shippingOutboxRelay.trigger();
  return envelope;
}
