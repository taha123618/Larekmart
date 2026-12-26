import type { Prisma } from "@repo/vendor-db";
import {
  buildOutboxEvent,
  type OutboxEventEnvelope,
  type OutboxEventInput,
} from "@repo/kafka";

/**
 * Enqueues an outbox row using the caller's active Prisma transaction so the
 * event commits atomically with the business write. Never call with the root
 * client unless the surrounding write is itself a single atomic statement.
 */
export async function enqueueVendorOutboxEvent(
  tx: Pick<Prisma.TransactionClient, "outboxEvent">,
  input: OutboxEventInput,
): Promise<OutboxEventEnvelope> {
  const envelope = buildOutboxEvent(input);
  await tx.outboxEvent.create({
    data: {
      id: envelope.id,
      topic: envelope.topic,
      payload: envelope.payload as unknown as Prisma.InputJsonValue,
      headers: envelope.headers as unknown as Prisma.InputJsonValue,
      partitionKey: envelope.partitionKey,
    },
  });
  return envelope;
}
