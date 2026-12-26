import { mediaMetrics, logger } from "../../observability/metrics.js";
import { producer } from "../../utils/kafka.js";
import { enqueueMediaOutboxEvent } from "../../outbox/outbox.js";
import type { MediaEventPayloadType } from "@repo/types";

/**
 * Durably enqueues media lifecycle events in `outbox_events`; the shared
 * polling relay publishes them to Kafka with trace + idempotency headers.
 * Production fails loud when the outbox is unavailable; dev/test falls back to
 * a direct send so offline workflows keep working.
 */
export async function publishMediaEvent(
  eventType: string,
  payload: Omit<MediaEventPayloadType, "eventId" | "eventType" | "occurredAt">,
): Promise<void> {
  const event: MediaEventPayloadType = {
    eventId: crypto.randomUUID(),
    eventType,
    occurredAt: new Date().toISOString(),
    ...payload,
  };

  try {
    await enqueueMediaOutboxEvent({
      topic: eventType,
      payload: event as unknown as Record<string, unknown>,
      eventId: event.eventId,
    });
    mediaMetrics.kafka_events_published_total.inc({ event: eventType });
    logger.info(`Enqueued ${eventType} for media ${event.mediaId}`);
  } catch (error) {
    if (process.env.NODE_ENV === "production") {
      mediaMetrics.kafka_event_failures_total.inc({ event: eventType });
      logger.error(`Failed to enqueue ${eventType}`, error);
      throw error;
    }
    try {
      await producer.send(eventType, { value: event });
      mediaMetrics.kafka_events_published_total.inc({ event: eventType });
      logger.info(`Published ${eventType} for media ${event.mediaId}`);
    } catch (sendError) {
      mediaMetrics.kafka_event_failures_total.inc({ event: eventType });
      logger.error(`Failed to publish ${eventType}`, sendError);
    }
  }
}
