import {
  createKafkaClient,
  createOutboxRelay,
  createPgOutboxExecutor,
  createPostgresOutboxStore,
  createProducer,
  type OutboxRelay,
} from "@repo/kafka";
import {
  CHAT_KAFKA_TOPICS,
  ChatMessageCreatedEvent,
  ChatMessageReportedEvent,
  ChatConversationCreatedEvent,
} from "@repo/types";
import { env } from "../config/env.js";
import { db, pool } from "../db/connection.js";
import { enqueueChatOutboxEvent } from "../outbox/outbox.js";

const brokers = env.KAFKA_BROKERS.split(",").map((b) => b.trim());
const kafkaClient = createKafkaClient("chat-service", brokers);
export const kafkaProducer = createProducer(kafkaClient);

const outboxExecutor = createPgOutboxExecutor(pool);

export const chatOutboxRelay: OutboxRelay = createOutboxRelay({
  serviceName: "chat-service",
  store: createPostgresOutboxStore(outboxExecutor),
  producer: kafkaProducer,
  intervalMs: Number(process.env.CHAT_OUTBOX_INTERVAL_MS ?? 2_000),
  batchSize: Number(process.env.CHAT_OUTBOX_BATCH_SIZE ?? 50),
  leaseMs: Number(process.env.CHAT_OUTBOX_LEASE_MS ?? 30_000),
  retryDelayMs: Number(process.env.CHAT_OUTBOX_RETRY_DELAY_MS ?? 5_000),
});

let isConnected = false;

export async function connectKafkaProducer(): Promise<void> {
  if (process.env.NODE_ENV === "test") {
    return;
  }
  try {
    await kafkaProducer.connect();
    isConnected = true;
    console.log("[ChatService:Kafka] Producer connected successfully.");
  } catch (err) {
    console.warn("[ChatService:Kafka] Producer connection warning:", err);
    isConnected = false;
  }
}

export async function closeKafkaProducer(): Promise<void> {
  if (isConnected) {
    await kafkaProducer.disconnect().catch(() => {});
    isConnected = false;
  }
}

export function startChatOutboxRelay(): void {
  if (process.env.NODE_ENV === "test") return;
  chatOutboxRelay.start();
}

export function stopChatOutboxRelay(): Promise<void> {
  return chatOutboxRelay.stop();
}

async function enqueueOrSend(
  topic: string,
  payload: Record<string, unknown>,
  label: string,
): Promise<void> {
  try {
    await enqueueChatOutboxEvent(db, { topic, payload });
    if (process.env.NODE_ENV !== "test") chatOutboxRelay.trigger();
  } catch (err) {
    if (process.env.NODE_ENV === "production") {
      throw err;
    }
    // Non-production degradation when the DB/outbox is unavailable: keep the
    // legacy best-effort direct send so offline/dev flows still work.
    console.warn(
      `[ChatService:Kafka] Outbox unavailable for ${label}; sending directly:`,
      err,
    );
    if (!isConnected) return;
    try {
      await kafkaProducer.send(topic, { value: payload });
    } catch (sendErr) {
      console.warn(`[ChatService:Kafka] Failed to publish ${label}:`, sendErr);
    }
  }
}

export async function publishChatMessageCreated(
  event: ChatMessageCreatedEvent,
): Promise<void> {
  await enqueueOrSend(
    CHAT_KAFKA_TOPICS.MESSAGE_CREATED,
    event as unknown as Record<string, unknown>,
    "message created",
  );
}

export async function publishChatMessageReported(
  event: ChatMessageReportedEvent,
): Promise<void> {
  await enqueueOrSend(
    CHAT_KAFKA_TOPICS.MESSAGE_REPORTED,
    event as unknown as Record<string, unknown>,
    "message reported",
  );
}

export async function publishChatConversationCreated(
  event: ChatConversationCreatedEvent,
): Promise<void> {
  await enqueueOrSend(
    CHAT_KAFKA_TOPICS.CONVERSATION_CREATED,
    event as unknown as Record<string, unknown>,
    "conversation created",
  );
}
