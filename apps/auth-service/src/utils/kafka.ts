import { createKafkaClient, createProducer } from "@repo/kafka";
import { createLogger } from "@repo/monitoring";

const logger = createLogger("auth-service:kafka");

const kafkaBrokers = (
  process.env.KAFKA_BROKERS || "localhost:9094,localhost:9095,localhost:9096"
)
  .split(",")
  .map((b) => b.trim());
const kafka = createKafkaClient("auth-service", kafkaBrokers);
export const producer = createProducer(kafka);

const MAX_PUBLISH_ATTEMPTS = 3;
const BASE_RETRY_DELAY_MS = 100;

/**
 * Publishes an identity lifecycle event with a deterministic `x-event-id` and
 * bounded exponential backoff. Clerk is the external system of record and
 * cannot share a transaction with Kafka, so auth-service has no local database
 * to host a transactional outbox; instead, the event id lets downstream
 * consumers deduplicate retried deliveries and terminal failures are surfaced
 * to callers instead of being silently dropped.
 */
export async function publishIdentityEvent(
  topic: string,
  payload: Record<string, unknown>,
  eventId: string,
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_PUBLISH_ATTEMPTS; attempt++) {
    try {
      await producer.send(
        topic,
        { value: payload },
        {
          headers: { "x-event-id": eventId },
        },
      );
      return;
    } catch (err) {
      lastError = err;
      logger.warn(
        `Attempt ${attempt}/${MAX_PUBLISH_ATTEMPTS} failed for ${topic}`,
        { eventId, error: err instanceof Error ? err.message : String(err) },
      );
      if (attempt < MAX_PUBLISH_ATTEMPTS) {
        await new Promise((resolve) =>
          setTimeout(resolve, BASE_RETRY_DELAY_MS * 2 ** (attempt - 1)),
        );
      }
    }
  }
  throw lastError;
}
