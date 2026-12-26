import { producer } from "../../utils/kafka.js";
import { v4 as uuidv4 } from "uuid";
import { enqueueWishlistOutboxEvent } from "../../outbox/outbox.js";
import type {
  WishlistCreatedEvent,
  WishlistItemAddedEvent,
  WishlistItemRemovedEvent,
  WishlistItemMovedEvent,
  WishlistMergedEvent,
  WishlistPriceDropAlertEvent,
  WishlistRestockedAlertEvent,
} from "@repo/types";
import { logger } from "../../observability/metrics.js";

export async function initProducer(): Promise<void> {
  try {
    await producer.connect();
    logger.info("Kafka producer connected in wishlist-service");
  } catch (err) {
    logger.warn("Kafka producer connection warning:", { err });
  }
}

export async function disconnectProducer(): Promise<void> {
  await producer.disconnect().catch(() => {});
}

async function sendEvent<T extends object>(
  topic: string,
  eventName: string,
  data: T,
) {
  const payload = {
    eventId: `evt_${uuidv4()}`,
    eventType: eventName,
    timestamp: new Date().toISOString(),
    data,
    ...data,
  };

  try {
    await enqueueWishlistOutboxEvent({ topic, payload });
    logger.info(`[Kafka] Enqueued ${eventName} to outbox for topic ${topic}`);
  } catch (error) {
    if (process.env.NODE_ENV === "production") {
      logger.error(`[Kafka] Failed to enqueue ${eventName}:`, { error });
      throw error;
    }
    // Non-production degradation: keep offline/dev flows working when the
    // database is unavailable; production fails loud above.
    logger.warn(
      `[Kafka] Outbox unavailable for ${eventName}; sending directly`,
      {
        error,
      },
    );
    try {
      await producer.send(topic, { value: payload });
    } catch (sendError) {
      logger.warn(`[Kafka] Direct publish failed for ${eventName}:`, {
        error: sendError,
      });
    }
  }
}

export async function publishWishlistCreated(data: WishlistCreatedEvent) {
  await sendEvent("wishlist.created", "wishlist.created", data);
}

export async function publishWishlistItemAdded(data: WishlistItemAddedEvent) {
  await sendEvent("wishlist.item.added", "wishlist.item.added", data);
  if (data.userId) {
    // Dual publish for recommendation engine user behavioral interactions
    await sendEvent("wishlist.product_added", "wishlist.product_added", {
      userId: data.userId,
      productId: data.productId,
      wishlistId: data.wishlistId,
    });
  }
}

export async function publishWishlistItemRemoved(
  data: WishlistItemRemovedEvent,
) {
  await sendEvent("wishlist.item.removed", "wishlist.item.removed", data);
}

export async function publishWishlistItemMoved(data: WishlistItemMovedEvent) {
  await sendEvent("wishlist.item.moved", "wishlist.item.moved", data);
}

export async function publishWishlistMerged(data: WishlistMergedEvent) {
  await sendEvent("wishlist.merged", "wishlist.merged", data);
}

export async function publishPriceDropAlert(data: WishlistPriceDropAlertEvent) {
  await sendEvent("wishlist.price-drop", "wishlist.price-drop", data);
}

export async function publishRestockedAlert(data: WishlistRestockedAlertEvent) {
  await sendEvent("wishlist.restocked", "wishlist.restocked", data);
}
