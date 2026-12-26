import { producer } from "../utils/kafka.js";
import { logger } from "../observability/metrics.js";
import { enqueueCatalogOutboxEvent } from "../outbox/outbox.js";

export async function publishCatalogEvent(
  topic: string,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    await enqueueCatalogOutboxEvent({ topic, payload });
    logger.info(`Enqueued catalog event for ${topic}`);
  } catch (error) {
    if (process.env.NODE_ENV === "production") {
      logger.error(`Failed to enqueue catalog event to ${topic}`, {
        error: String(error),
      });
      throw error;
    }
    logger.warn(
      `Outbox unavailable for catalog event ${topic}; sending directly`,
      { error: String(error) },
    );
    try {
      await producer.send(topic, { value: payload });
      logger.info(`Published catalog event to ${topic}`);
    } catch (sendError) {
      logger.warn(`Failed to publish event to ${topic}`, {
        error: String(sendError),
      });
    }
  }
}
