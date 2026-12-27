import {
  createOutboxRelay,
  createPostgresOutboxStore,
  createPrismaOutboxExecutor,
  enqueuePostgresOutboxEvent,
  type OutboxEventEnvelope,
  type OutboxEventInput,
  type OutboxRelay,
} from "@repo/kafka";
import { prisma } from "@repo/user-db";
import { producer } from "../utils/kafka.js";

const executor = createPrismaOutboxExecutor(prisma);

export const userOutboxRelay: OutboxRelay = createOutboxRelay({
  serviceName: "user-service",
  store: createPostgresOutboxStore(executor),
  producer,
  intervalMs: Number(process.env.USER_OUTBOX_INTERVAL_MS ?? 2_000),
  batchSize: Number(process.env.USER_OUTBOX_BATCH_SIZE ?? 50),
  leaseMs: Number(process.env.USER_OUTBOX_LEASE_MS ?? 30_000),
  retryDelayMs: Number(process.env.USER_OUTBOX_RETRY_DELAY_MS ?? 5_000),
});

export function startUserOutboxRelay(): void {
  if (process.env.NODE_ENV === "test") return;
  userOutboxRelay.start();
}

export function stopUserOutboxRelay(): Promise<void> {
  return userOutboxRelay.stop();
}

/** Durably enqueues a user lifecycle event and nudges the polling relay. */
export async function enqueueUserOutboxEvent(
  input: OutboxEventInput,
): Promise<OutboxEventEnvelope> {
  const envelope = await enqueuePostgresOutboxEvent(executor, input);
  if (process.env.NODE_ENV !== "test") userOutboxRelay.trigger();
  return envelope;
}
