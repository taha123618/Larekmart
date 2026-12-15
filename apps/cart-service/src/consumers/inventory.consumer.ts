import crypto from "crypto";
import { Cart, ProcessedEvent } from "@repo/cart-db";
import { cacheSet } from "@repo/redis";
import { type StockAvailabilityCache, buildStockCacheKey } from "@repo/types";
import { redis } from "../utils/redis.js";
import { logger } from "../observability/metrics.js";
import { invalidateCartCache } from "../cache/cart-cache.js";

interface InventoryEventPayload {
  productId: string;
  variantId?: string;
  availableQuantity?: number;
  [key: string]: unknown;
}

export const handleInventoryAdjusted = async (
  payload: InventoryEventPayload,
): Promise<void> => {
  const { productId, availableQuantity } = payload;
  if (!productId || typeof availableQuantity !== "number") return;

  // Immediately update Redis stock cache for sub-millisecond cart checks
  const cacheKey = buildStockCacheKey(productId, payload.variantId);
  const stockPayload: StockAvailabilityCache = {
    productId: Number(productId) || 0,
    variantId: payload.variantId ?? null,
    availableQuantity,
    status:
      availableQuantity === 0
        ? "OUT_OF_STOCK"
        : availableQuantity <= 5
          ? "LOW_STOCK"
          : "IN_STOCK",
    updatedAt: new Date().toISOString(),
  };
  await cacheSet(redis.client, cacheKey, stockPayload, 900).catch(() => {});

  const payloadDigest = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        productId,
        variantId: payload.variantId ?? null,
        availableQuantity,
        eventId: payload.eventId ?? null,
        timestamp: payload.timestamp ?? payload.updatedAt ?? null,
      }),
    )
    .digest("hex")
    .slice(0, 24);
  const eventId =
    typeof payload.eventId === "string" && payload.eventId
      ? payload.eventId
      : `inv_adj_${productId}_${payloadDigest}`;
  const existing = await ProcessedEvent.findOne({ eventId });
  if (existing) return;

  try {
    if (availableQuantity === 0) {
      // Paginate hot-SKU fan-out in bounded batches instead of loading all carts into memory
      const BATCH_SIZE = 200;
      const CACHE_CONCURRENCY = 25;
      let lastId: unknown = undefined;
      let totalUpdated = 0;

      while (true) {
        const pageFilter: Record<string, unknown> = {
          status: "active",
          "items.productId": productId,
        };
        if (lastId !== undefined) {
          pageFilter._id = { $gt: lastId };
        }

        const affectedBatch = await Cart.find(pageFilter, {
          _id: 1,
          userId: 1,
          guestToken: 1,
        })
          .sort({ _id: 1 })
          .limit(BATCH_SIZE)
          .lean();

        if (affectedBatch.length === 0) break;

        const batchIds = affectedBatch.map((c) => c._id);
        await Cart.updateMany(
          { _id: { $in: batchIds } },
          {
            $push: {
              adjustments: {
                itemId: productId,
                productId,
                reason: "Item is currently out of stock",
                oldQuantity: 1,
                newQuantity: 0,
                createdAt: new Date(),
              },
            },
          },
        );

        for (let i = 0; i < affectedBatch.length; i += CACHE_CONCURRENCY) {
          const slice = affectedBatch.slice(i, i + CACHE_CONCURRENCY);
          await Promise.allSettled(
            slice.map((c) =>
              invalidateCartCache({
                userId: c.userId,
                guestToken: c.guestToken,
              }),
            ),
          );
        }

        totalUpdated += affectedBatch.length;
        lastId = affectedBatch[affectedBatch.length - 1]!._id;
        if (affectedBatch.length < BATCH_SIZE) break;
      }

      logger.info(
        "Recorded out-of-stock adjustment for product in active carts",
        { productId, affectedCarts: totalUpdated },
      );
    }

    await ProcessedEvent.create({
      eventId,
      eventType: "inventory.adjusted",
      aggregateId: productId,
    });
  } catch (err) {
    logger.error(
      "Error handling inventory event in cart-service",
      err as Error,
      { productId },
    );
    throw err;
  }
};
