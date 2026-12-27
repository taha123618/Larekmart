import {
  indexingService,
  type BulkOperationItem,
} from "../services/indexing.service.js";
import { config } from "../config/config.js";
import { logger, searchMetrics } from "../observability/metrics.js";
import { ProductEventPayloadSchema } from "../schemas/indexing.schema.js";
import type { SearchProductDocument } from "@repo/types";

export function transformProductEventToDocument(
  raw: any,
): SearchProductDocument {
  const id = String(raw.id);
  const name = String(raw.name || "");
  const price = Number(raw.price || 0);

  return {
    id,
    sku: raw.sku || `SKU-${id}`,
    slug: raw.slug || name.toLowerCase().replace(/\s+/g, "-"),
    name,
    shortDescription: raw.shortDescription || name,
    description: raw.description || name,
    brand: raw.brand || "Larekmart",
    category:
      raw.category?.name || raw.category || raw.categorySlug || "Clothing",
    categorySlug: raw.categorySlug || raw.category?.slug || "clothing",
    category_id: raw.category_id || raw.category?.id || 1,
    subcategories: Array.isArray(raw.subcategories) ? raw.subcategories : [],
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    attributes: typeof raw.attributes === "object" ? raw.attributes : {},
    price,
    compareAtPrice: raw.compareAtPrice,
    discountPercentage: raw.discountPercentage || 0,
    currency: raw.currency || "USD",
    sizes: Array.isArray(raw.sizes) ? raw.sizes : ["m", "l"],
    colors: Array.isArray(raw.colors) ? raw.colors : ["black"],
    images:
      typeof raw.images === "object" && raw.images !== null ? raw.images : {},
    inStock: raw.inStock !== undefined ? Boolean(raw.inStock) : true,
    stockQuantity: raw.stockQuantity ?? 100,
    rating: raw.rating ?? 4.5,
    reviewCount: raw.reviewCount ?? 0,
    sellerId: raw.sellerId || "admin",
    sellerName: raw.sellerName || "Larekmart Official",
    isActive: raw.isActive !== undefined ? Boolean(raw.isActive) : true,
    isFeatured: raw.isFeatured !== undefined ? Boolean(raw.isFeatured) : false,
    createdAt: raw.createdAt
      ? new Date(raw.createdAt).toISOString()
      : new Date().toISOString(),
    updatedAt: raw.updatedAt
      ? new Date(raw.updatedAt).toISOString()
      : new Date().toISOString(),
  };
}

export async function registerProductEventSubscriptions(
  consumer: any,
): Promise<void> {
  const batchSize = 100;

  // 1. If consumer supports high-throughput batch consumption, use subscribeBatch
  if (typeof consumer?.subscribeBatch === "function") {
    const batchTopics = [
      {
        topicName: config.kafka.topics.productCreated,
        batchSize,
        topicHandler: async (items: any[]) => {
          const ops: BulkOperationItem[] = [];
          for (const item of items) {
            const payload = item.value || item;
            try {
              const validated = ProductEventPayloadSchema.parse(payload);
              const doc = transformProductEventToDocument(validated);
              ops.push({ action: "index", id: doc.id, doc });
            } catch (error: any) {
              logger.warn("Skipping invalid product.created payload in batch", {
                error: error.message,
              });
            }
          }
          if (ops.length > 0) {
            await indexingService.bulkExecuteOperations(ops);
            searchMetrics.kafkaEventsProcessedTotal.inc(
              { topic: config.kafka.topics.productCreated, status: "success" },
              ops.length,
            );
          }
        },
      },
      {
        topicName: config.kafka.topics.productUpdated,
        batchSize,
        topicHandler: async (items: any[]) => {
          const ops: BulkOperationItem[] = [];
          for (const item of items) {
            const payload = item.value || item;
            try {
              const validated = ProductEventPayloadSchema.parse(payload);
              const doc = transformProductEventToDocument(validated);
              ops.push({ action: "index", id: doc.id, doc });
            } catch (error: any) {
              logger.warn("Skipping invalid product.updated payload in batch", {
                error: error.message,
              });
            }
          }
          if (ops.length > 0) {
            await indexingService.bulkExecuteOperations(ops);
            searchMetrics.kafkaEventsProcessedTotal.inc(
              { topic: config.kafka.topics.productUpdated, status: "success" },
              ops.length,
            );
          }
        },
      },
      {
        topicName: config.kafka.topics.productDeleted,
        batchSize,
        topicHandler: async (items: any[]) => {
          const ops: BulkOperationItem[] = [];
          for (const item of items) {
            const payload = item.value || item;
            const productId =
              typeof payload === "object" ? payload.id : payload;
            if (productId !== undefined && productId !== null) {
              ops.push({ action: "delete", id: productId });
            }
          }
          if (ops.length > 0) {
            await indexingService.bulkExecuteOperations(ops);
            searchMetrics.kafkaEventsProcessedTotal.inc(
              { topic: config.kafka.topics.productDeleted, status: "success" },
              ops.length,
            );
          }
        },
      },
      {
        topicName: config.kafka.topics.pricingPriceUpdated,
        batchSize,
        topicHandler: async (items: any[]) => {
          const ops: BulkOperationItem[] = [];
          for (const item of items) {
            const payload = item.value || item;
            const productId = payload.productId || payload.id;
            const newPrice =
              payload.newPrice ?? payload.basePrice ?? payload.price;
            if (
              productId !== undefined &&
              typeof newPrice === "number" &&
              !isNaN(newPrice)
            ) {
              ops.push({
                action: "update",
                id: productId,
                doc: {
                  price: newPrice,
                  compareAtPrice: payload.compareAtPrice,
                },
              });
            }
          }
          if (ops.length > 0) {
            await indexingService.bulkExecuteOperations(ops);
            searchMetrics.kafkaEventsProcessedTotal.inc(
              {
                topic: config.kafka.topics.pricingPriceUpdated,
                status: "success",
              },
              ops.length,
            );
          }
        },
      },
      {
        topicName: config.kafka.topics.priceUpdated,
        batchSize,
        topicHandler: async (items: any[]) => {
          const ops: BulkOperationItem[] = [];
          for (const item of items) {
            const payload = item.value || item;
            const productId = payload.productId || payload.id;
            const newPrice =
              payload.newPrice ?? payload.basePrice ?? payload.price;
            if (
              productId !== undefined &&
              typeof newPrice === "number" &&
              !isNaN(newPrice)
            ) {
              ops.push({
                action: "update",
                id: productId,
                doc: {
                  price: newPrice,
                  compareAtPrice: payload.compareAtPrice,
                },
              });
            }
          }
          if (ops.length > 0) {
            await indexingService.bulkExecuteOperations(ops);
            searchMetrics.kafkaEventsProcessedTotal.inc(
              { topic: config.kafka.topics.priceUpdated, status: "success" },
              ops.length,
            );
          }
        },
      },
      {
        topicName: config.kafka.topics.ratingSummaryUpdated,
        batchSize,
        topicHandler: async (items: any[]) => {
          const ops: BulkOperationItem[] = [];
          for (const item of items) {
            const payload = item.value || item;
            const productId = payload.productId || payload.data?.productId;
            const rating = payload.averageRating ?? payload.data?.averageRating;
            const reviewCount =
              payload.reviewCount ?? payload.data?.reviewCount;
            if (productId !== undefined && productId !== null) {
              ops.push({
                action: "update",
                id: productId,
                doc: {
                  rating:
                    typeof rating === "number" ? rating : Number(rating) || 0,
                  reviewCount:
                    typeof reviewCount === "number"
                      ? reviewCount
                      : Number(reviewCount) || 0,
                },
              });
            }
          }
          if (ops.length > 0) {
            await indexingService.bulkExecuteOperations(ops);
            searchMetrics.kafkaEventsProcessedTotal.inc(
              {
                topic: config.kafka.topics.ratingSummaryUpdated,
                status: "success",
              },
              ops.length,
            );
          }
        },
      },
      {
        topicName: config.kafka.topics.inventoryStockSold,
        batchSize,
        topicHandler: async (items: any[]) => {
          const ops: BulkOperationItem[] = [];
          for (const item of items) {
            const payload = item.value || item;
            const productId = payload.productId || payload.id;
            const available =
              payload.availableQuantity ??
              payload.available ??
              payload.quantity;
            if (productId !== undefined && productId !== null) {
              const inStock = available !== undefined ? available > 0 : true;
              ops.push({
                action: "update",
                id: productId,
                doc: {
                  inStock,
                  ...(available !== undefined
                    ? { stockQuantity: available }
                    : {}),
                },
              });
            }
          }
          if (ops.length > 0) {
            await indexingService.bulkExecuteOperations(ops);
            searchMetrics.kafkaEventsProcessedTotal.inc(
              {
                topic: config.kafka.topics.inventoryStockSold,
                status: "success",
              },
              ops.length,
            );
          }
        },
      },
      {
        topicName: config.kafka.topics.inventoryLowStock,
        batchSize,
        topicHandler: async (items: any[]) => {
          const ops: BulkOperationItem[] = [];
          for (const item of items) {
            const payload = item.value || item;
            const productId = payload.productId || payload.id;
            const available =
              payload.availableQuantity ??
              payload.available ??
              payload.quantity;
            if (productId !== undefined && productId !== null) {
              const inStock = available !== undefined ? available > 0 : true;
              ops.push({
                action: "update",
                id: productId,
                doc: {
                  inStock,
                  ...(available !== undefined
                    ? { stockQuantity: available }
                    : {}),
                },
              });
            }
          }
          if (ops.length > 0) {
            await indexingService.bulkExecuteOperations(ops);
            searchMetrics.kafkaEventsProcessedTotal.inc(
              {
                topic: config.kafka.topics.inventoryLowStock,
                status: "success",
              },
              ops.length,
            );
          }
        },
      },
      {
        topicName: config.kafka.topics.inventoryAdjusted,
        batchSize,
        topicHandler: async (items: any[]) => {
          const ops: BulkOperationItem[] = [];
          for (const item of items) {
            const payload = item.value || item;
            const productId = payload.productId || payload.id;
            const available =
              payload.availableQuantity ??
              payload.available ??
              payload.quantity;
            if (productId !== undefined && productId !== null) {
              const inStock = available !== undefined ? available > 0 : true;
              ops.push({
                action: "update",
                id: productId,
                doc: {
                  inStock,
                  ...(available !== undefined
                    ? { stockQuantity: available }
                    : {}),
                },
              });
            }
          }
          if (ops.length > 0) {
            await indexingService.bulkExecuteOperations(ops);
            searchMetrics.kafkaEventsProcessedTotal.inc(
              {
                topic: config.kafka.topics.inventoryAdjusted,
                status: "success",
              },
              ops.length,
            );
          }
        },
      },
    ];

    try {
      await consumer.subscribeBatch(batchTopics);
      logger.info(
        "Subscribed to product event topics using Kafka subscribeBatch (batchSize: 100)",
      );
      return;
    } catch (error) {
      logger.warn(
        "Kafka subscribeBatch failed; falling back to single-message subscription",
        { error },
      );
    }
  }

  // 2. Fallback to standard single-message subscribe
  const topics = [
    {
      topicName: config.kafka.topics.productCreated,
      topicHandler: async (message: any) => {
        const payload = message.value || message;
        try {
          const validated = ProductEventPayloadSchema.parse(payload);
          const doc = transformProductEventToDocument(validated);
          await indexingService.indexOrUpdateProduct(doc);
          searchMetrics.kafkaEventsProcessedTotal.inc({
            topic: config.kafka.topics.productCreated,
            status: "success",
          });
        } catch (error: any) {
          searchMetrics.kafkaEventsProcessedTotal.inc({
            topic: config.kafka.topics.productCreated,
            status: "error",
          });
          logger.error("Failed to process product.created event", {
            error: error.message,
            payload,
          });
          throw error;
        }
      },
    },
    {
      topicName: config.kafka.topics.productUpdated,
      topicHandler: async (message: any) => {
        const payload = message.value || message;
        try {
          const validated = ProductEventPayloadSchema.parse(payload);
          const doc = transformProductEventToDocument(validated);
          await indexingService.indexOrUpdateProduct(doc);
          searchMetrics.kafkaEventsProcessedTotal.inc({
            topic: config.kafka.topics.productUpdated,
            status: "success",
          });
        } catch (error: any) {
          searchMetrics.kafkaEventsProcessedTotal.inc({
            topic: config.kafka.topics.productUpdated,
            status: "error",
          });
          logger.error("Failed to process product.updated event", {
            error: error.message,
            payload,
          });
          throw error;
        }
      },
    },
    {
      topicName: config.kafka.topics.pricingPriceUpdated,
      topicHandler: async (message: any) => {
        const payload = message.value || message;
        try {
          const productId = payload.productId || payload.id;
          const newPrice =
            payload.newPrice ?? payload.basePrice ?? payload.price;

          if (
            productId !== undefined &&
            typeof newPrice === "number" &&
            !isNaN(newPrice)
          ) {
            await indexingService.updateProductPartial(productId, {
              price: newPrice,
              compareAtPrice: payload.compareAtPrice,
            });
            searchMetrics.kafkaEventsProcessedTotal.inc({
              topic: config.kafka.topics.pricingPriceUpdated,
              status: "success",
            });
          }
        } catch (error: any) {
          searchMetrics.kafkaEventsProcessedTotal.inc({
            topic: config.kafka.topics.pricingPriceUpdated,
            status: "error",
          });
          logger.error("Failed to process pricing.price.updated event", {
            error: error.message,
            payload,
          });
          throw error;
        }
      },
    },
    {
      topicName: config.kafka.topics.productDeleted,
      topicHandler: async (message: any) => {
        const payload = message.value || message;
        try {
          const productId = typeof payload === "object" ? payload.id : payload;
          if (productId !== undefined && productId !== null) {
            await indexingService.deleteProduct(productId);
            searchMetrics.kafkaEventsProcessedTotal.inc({
              topic: config.kafka.topics.productDeleted,
              status: "success",
            });
          }
        } catch (error: any) {
          searchMetrics.kafkaEventsProcessedTotal.inc({
            topic: config.kafka.topics.productDeleted,
            status: "error",
          });
          logger.error("Failed to process product.deleted event", {
            error: error.message,
            payload,
          });
          throw error;
        }
      },
    },
    {
      topicName: config.kafka.topics.ratingSummaryUpdated,
      topicHandler: async (message: any) => {
        const payload = message.value || message;
        try {
          const productId = payload.productId || payload.data?.productId;
          const rating = payload.averageRating ?? payload.data?.averageRating;
          const reviewCount = payload.reviewCount ?? payload.data?.reviewCount;

          if (productId !== undefined && productId !== null) {
            await indexingService.updateProductPartial(productId, {
              rating: typeof rating === "number" ? rating : Number(rating) || 0,
              reviewCount:
                typeof reviewCount === "number"
                  ? reviewCount
                  : Number(reviewCount) || 0,
            });
            searchMetrics.kafkaEventsProcessedTotal.inc({
              topic: config.kafka.topics.ratingSummaryUpdated,
              status: "success",
            });
          }
        } catch (error: any) {
          searchMetrics.kafkaEventsProcessedTotal.inc({
            topic: config.kafka.topics.ratingSummaryUpdated,
            status: "error",
          });
          logger.error(
            "Failed to process product.rating-summary.updated event",
            {
              error: error.message,
              payload,
            },
          );
          throw error;
        }
      },
    },
    {
      topicName: config.kafka.topics.priceUpdated,
      topicHandler: async (message: any) => {
        const payload = message.value || message;
        try {
          const productId = payload.productId || payload.id;
          const newPrice =
            payload.newPrice ?? payload.basePrice ?? payload.price;

          if (
            productId !== undefined &&
            typeof newPrice === "number" &&
            !isNaN(newPrice)
          ) {
            await indexingService.updateProductPartial(productId, {
              price: newPrice,
              compareAtPrice: payload.compareAtPrice,
            });
            searchMetrics.kafkaEventsProcessedTotal.inc({
              topic: config.kafka.topics.priceUpdated,
              status: "success",
            });
          }
        } catch (error: any) {
          searchMetrics.kafkaEventsProcessedTotal.inc({
            topic: config.kafka.topics.priceUpdated,
            status: "error",
          });
          logger.error("Failed to process price.updated event", {
            error: error.message,
            payload,
          });
          throw error;
        }
      },
    },
    {
      topicName: config.kafka.topics.inventoryStockSold,
      topicHandler: async (message: any) => {
        const payload = message.value || message;
        try {
          const productId = payload.productId || payload.id;
          const available =
            payload.availableQuantity ?? payload.available ?? payload.quantity;

          if (productId !== undefined && productId !== null) {
            const inStock = available !== undefined ? available > 0 : true;
            await indexingService.updateProductPartial(productId, {
              inStock,
              ...(available !== undefined ? { stockQuantity: available } : {}),
            });
            searchMetrics.kafkaEventsProcessedTotal.inc({
              topic: config.kafka.topics.inventoryStockSold,
              status: "success",
            });
          }
        } catch (error: any) {
          searchMetrics.kafkaEventsProcessedTotal.inc({
            topic: config.kafka.topics.inventoryStockSold,
            status: "error",
          });
          logger.error("Failed to process inventory.stock.sold event", {
            error: error.message,
            payload,
          });
          throw error;
        }
      },
    },
    {
      topicName: config.kafka.topics.inventoryLowStock,
      topicHandler: async (message: any) => {
        const payload = message.value || message;
        try {
          const productId = payload.productId || payload.id;
          const available =
            payload.availableQuantity ?? payload.available ?? payload.quantity;

          if (productId !== undefined && productId !== null) {
            const inStock = available !== undefined ? available > 0 : true;
            await indexingService.updateProductPartial(productId, {
              inStock,
              ...(available !== undefined ? { stockQuantity: available } : {}),
            });
            searchMetrics.kafkaEventsProcessedTotal.inc({
              topic: config.kafka.topics.inventoryLowStock,
              status: "success",
            });
          }
        } catch (error: any) {
          searchMetrics.kafkaEventsProcessedTotal.inc({
            topic: config.kafka.topics.inventoryLowStock,
            status: "error",
          });
          logger.error("Failed to process inventory.low_stock event", {
            error: error.message,
            payload,
          });
          throw error;
        }
      },
    },
    {
      topicName: config.kafka.topics.inventoryAdjusted,
      topicHandler: async (message: any) => {
        const payload = message.value || message;
        try {
          const productId = payload.productId || payload.id;
          const available =
            payload.availableQuantity ?? payload.available ?? payload.quantity;

          if (productId !== undefined && productId !== null) {
            const inStock = available !== undefined ? available > 0 : true;
            await indexingService.updateProductPartial(productId, {
              inStock,
              ...(available !== undefined ? { stockQuantity: available } : {}),
            });
            searchMetrics.kafkaEventsProcessedTotal.inc({
              topic: config.kafka.topics.inventoryAdjusted,
              status: "success",
            });
          }
        } catch (error: any) {
          searchMetrics.kafkaEventsProcessedTotal.inc({
            topic: config.kafka.topics.inventoryAdjusted,
            status: "error",
          });
          logger.error("Failed to process inventory.adjusted event", {
            error: error.message,
            payload,
          });
          throw error;
        }
      },
    },
  ];

  try {
    await consumer.subscribe(topics);
    logger.info("Subscribed to product event topics successfully");
  } catch (error) {
    logger.warn(
      "Kafka subscription registration failed (Kafka might be offline)",
      { error },
    );
  }
}
