import { producer } from "../utils/kafka.js";
import { enqueueUserOutboxEvent } from "../outbox/outbox.js";
import type { UserEventName } from "@repo/types";
import { v4 as uuidv4 } from "uuid";
import { logger } from "../observability/metrics.js";

export { producer };

export async function initProducer(): Promise<void> {
  await producer.connect();
  logger.info("Kafka producer connected in user-service");
}

export async function publishUserEvent(
  eventType: UserEventName,
  userId: string,
  data: Record<string, unknown>,
  authUserId?: string,
): Promise<void> {
  const eventId = `evt_${uuidv4()}`;
  const timestamp = new Date().toISOString();

  const payload = {
    eventId,
    eventType,
    userId,
    authUserId,
    timestamp,
    data,
  };

  try {
    await enqueueUserOutboxEvent({ topic: eventType, payload, eventId });
    logger.info(`Enqueued ${eventType} event for user ${userId}`, { eventId });
  } catch (error) {
    if (process.env.NODE_ENV === "production") {
      logger.error(`Failed to enqueue Kafka event ${eventType}`, {
        error: String(error),
        eventId,
      });
      throw error;
    }
    logger.warn(`Outbox unavailable for ${eventType}; sending directly`, {
      error: String(error),
      eventId,
    });
    try {
      await producer.send(eventType, { value: payload });
      logger.info(`Published ${eventType} event for user ${userId}`, {
        eventId,
      });
    } catch (sendError) {
      logger.error(`Failed to publish Kafka event ${eventType}`, {
        error: String(sendError),
        eventId,
      });
    }
  }
}
