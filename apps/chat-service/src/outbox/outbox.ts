import { buildOutboxEvent, type OutboxEventInput } from "@repo/kafka";
import { db } from "../db/connection.js";
import { outboxEvents } from "../db/schema.js";

export type ChatOutboxClient = Pick<typeof db, "insert">;

/**
 * Enqueues a chat outbox row using the caller's Drizzle client. Pass the
 * active transaction (`tx`) so the event commits atomically with the message
 * or conversation write.
 */
export async function enqueueChatOutboxEvent(
  client: ChatOutboxClient,
  input: OutboxEventInput,
) {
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
