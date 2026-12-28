import { Cart, ProcessedEvent } from "@repo/cart-db";
import { logger } from "../observability/metrics.js";
import { invalidateCartCache } from "../cache/cart-cache.js";
import {
  resolveCartEventId,
  recordProcessedEventIdempotently,
} from "./product.consumer.js";

interface OrderEventPayload {
  orderId?: string;
  userId?: string;
  cartId?: string;
  [key: string]: unknown;
}

/**
 * When an order or payment is successfully placed, transition user's active cart to converted
 */
export const handleOrderCreated = async (
  payload: OrderEventPayload,
  headerEventId?: string,
): Promise<void> => {
  const { userId, cartId, orderId } = payload;
  if (!userId && !cartId) return;

  const eventId = resolveCartEventId(
    "order_conv",
    String(orderId || cartId || userId),
    payload,
    headerEventId,
  );
  const existing = await ProcessedEvent.findOne({ eventId });
  if (existing) return;

  try {
    const filter = cartId
      ? ({ _id: cartId, status: "active" } as const)
      : ({ userId, status: "active" } as const);

    const cart = await Cart.findOne(filter);
    if (cart) {
      cart.status = "converted";
      cart.version = (cart.version || 1) + 1;
      await cart.save();

      await invalidateCartCache({
        userId: cart.userId,
        guestToken: cart.guestToken,
      });
      logger.info("Converted active cart to converted after order placement", {
        cartId: cart._id.toString(),
        userId: cart.userId,
        orderId,
      });
    }

    await recordProcessedEventIdempotently({
      eventId,
      eventType: "order.created",
      aggregateId:
        (orderId as string) || (cartId as string) || (userId as string),
    });
  } catch (err) {
    logger.error(
      "Error converting cart on order event in cart-service",
      err as Error,
      {
        userId,
        orderId,
      },
    );
    throw err;
  }
};

/**
 * When a user is deleted, purge their active and saved carts and invalidate cache.
 * Identity headers resolve to the Clerk `authUserId`, so deletion events are
 * matched against both `authUserId` and `userId` (internal id) when present.
 */
export const handleUserDeleted = async (payload: {
  userId?: string;
  authUserId?: string;
  data?: { userId?: string; authUserId?: string };
  [key: string]: unknown;
}): Promise<void> => {
  const candidates = [
    payload.authUserId,
    payload.data?.authUserId,
    payload.userId,
    payload.data?.userId,
  ].filter((id): id is string => typeof id === "string" && id.trim() !== "");
  const userIds = [...new Set(candidates.map((id) => id.trim()))];
  if (userIds.length === 0) return;

  try {
    for (const userId of userIds) {
      await Cart.deleteMany({ userId });
      await invalidateCartCache({ userId });
      logger.info("Purged user carts after user deletion event", { userId });
    }
  } catch (err) {
    logger.error("Error purging carts for deleted user", err as Error, {
      userIds,
    });
    throw err;
  }
};
