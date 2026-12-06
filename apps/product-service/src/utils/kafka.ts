import crypto from "node:crypto";
import { createConsumer, createKafkaClient, createProducer } from "@repo/kafka";
import { createLogger } from "@repo/monitoring";
import { ANALYTICS_TOPICS, type ProductViewedPayload } from "@repo/types";

const logger = createLogger("product-service:kafka");

const kafkaBrokers = (
  process.env.KAFKA_BROKERS || "localhost:9094,localhost:9095,localhost:9096"
)
  .split(",")
  .map((b) => b.trim());
const kafkaClient = createKafkaClient("product-service", kafkaBrokers);

export const producer = createProducer(kafkaClient);
export const consumer = createConsumer(kafkaClient, "product-group");

/**
 * KafkaJS rejects with plain objects rather than `Error` instances, so
 * `String(error)` would only ever log "[object Object]".
 */
const describeError = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
};

/**
 * Publishes a domain event without letting a broker outage fail the write that
 * produced it.
 *
 * `producer.send` rethrows, and callers deliberately do not await it so a slow
 * broker cannot add latency to product/category writes. A bare unawaited `send`
 * would therefore reject with nothing listening, which terminates the process —
 * every publish has to go through here.
 */
export const publishEvent = (topic: string, value: unknown): void => {
  try {
    Promise.resolve(producer.send(topic, { value })).catch((error: unknown) => {
      // `Logger.error` is (message, error, metadata) — passing the message text as
      // the second argument keeps the broker's reason readable in the log line.
      logger.error(
        `Failed to publish to Kafka topic [${topic}]`,
        describeError(error),
        {
          topic,
        },
      );
    });
  } catch (error: unknown) {
    logger.error(
      `Failed to publish to Kafka topic [${topic}]`,
      describeError(error),
      {
        topic,
      },
    );
  }
};

export interface EmitProductViewedInput {
  productId: number | string;
  userId?: string | null;
  visitorId?: string;
  sessionId?: string | null;
  categorySlug?: string;
  source?: string;
}

/**
 * Emits an asynchronous `product.viewed` Kafka event without blocking the
 * HTTP response or throwing when Kafka is offline.
 */
export const emitProductViewed = (input: EmitProductViewedInput): void => {
  const viewedAt = new Date().toISOString();
  const payload: ProductViewedPayload = {
    productId: input.productId,
    userId: input.userId ?? null,
    ...(input.visitorId ? { visitorId: input.visitorId } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    entityType: "product",
    day: viewedAt.slice(0, 10),
    ...(input.categorySlug ? { categorySlug: input.categorySlug } : {}),
    source: input.source ?? "product-service",
    eventId: crypto.randomUUID(),
    viewedAt,
  };
  publishEvent(ANALYTICS_TOPICS.PRODUCT_VIEWED, payload);
};
