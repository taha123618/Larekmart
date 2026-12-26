import {
  InventoryItemStatus,
  InventoryMovementType,
  adjustInventory,
  prisma,
  confirmInventoryReservation,
  createInventoryItem,
  expireInventoryReservation,
  expireStaleReservations,
  getInventoryItem,
  listInventoryItems,
  listAllInventoryItems,
  listInventoryMovements,
  listLowStockInventory,
  listMovements,
  releaseInventoryReservation,
  reserveInventory,
  restockInventory,
} from "@repo/inventory-db";
import {
  GATEWAY_HEADERS,
  InventoryAdjustmentSchema,
  InventoryItemsQuerySchema,
  InventoryListQuerySchema,
  InventoryLookupQuerySchema,
  InventoryMovementQuerySchema,
  InventoryProductParamsSchema,
  InventoryReservationSchema,
  InventoryRestockSchema,
  type InventoryReservationRequestedPayload,
} from "@repo/types";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  shouldBeAdmin,
  shouldBeSellerOrAdmin,
  shouldBeUser,
  type AuthVariables,
} from "../middleware/authMiddleware.js";
import {
  availabilityFromItems,
  invalidateInventoryCache,
  readAvailability,
  writeAvailability,
} from "../cache/inventory-cache.js";
import { inventoryMetrics, logger } from "../observability/metrics.js";
import { producer } from "../utils/kafka.js";
import { redisStockGatekeeper } from "../gatekeeper/redis-stock-gatekeeper.js";
import {
  publish,
  publishItemEvent,
  itemPayload,
} from "../events/inventory-publisher.js";

const inventoryRoute = new Hono<{ Variables: AuthVariables }>();

const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Reads the primary PostgreSQL WAL high-water mark. Emitted on successful
 * mutations as `x-db-lsn`, which the API Gateway caches per client session so
 * LSN-aware readers can detect a lagging read-replica and fail over to primary.
 */
async function currentWalLsn(): Promise<string | null> {
  try {
    const rows = await prisma.$queryRaw<Array<{ lsn: string | null }>>`
      SELECT pg_current_wal_lsn()::text AS lsn
    `;
    return rows[0]?.lsn ?? null;
  } catch {
    return null;
  }
}

// Attach the WAL LSN high-water mark to every successful mutation response.
inventoryRoute.use("*", async (c, next) => {
  await next();
  if (!MUTATION_METHODS.has(c.req.method)) return;
  const status = c.res.status;
  if (status < 200 || status >= 300) return;
  const lsn = await currentWalLsn();
  if (lsn) c.res.headers.set(GATEWAY_HEADERS.DB_LSN, lsn);
});

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Inventory operation failed";
}

function validationResponse(
  c: Context<{ Variables: AuthVariables }>,
  error: z.ZodError,
) {
  return c.json({ message: "Invalid request", issues: error.issues }, 400);
}

async function getAvailability(c: Context<{ Variables: AuthVariables }>) {
  const params = InventoryProductParamsSchema.safeParse(c.req.param());
  const query = InventoryLookupQuerySchema.safeParse(c.req.query());
  if (!params.success) return validationResponse(c, params.error);
  if (!query.success) return validationResponse(c, query.error);

  const cached = await readAvailability(
    params.data.productId,
    query.data.variantId,
    query.data.warehouseId,
  );
  if (cached) return c.json({ data: cached });

  const items = await listInventoryItems({
    productId: params.data.productId,
    variantId: query.data.variantId,
    warehouseId: query.data.warehouseId,
  });
  const availability = availabilityFromItems(
    params.data.productId,
    items,
    query.data.variantId,
    query.data.warehouseId,
  );
  await writeAvailability(availability);
  return c.json({ data: availability });
}

// =========================================================================
// 1. Static Admin & Query Routes (Registered BEFORE /:productId to prevent
//    path parameter collision in router matching)
// =========================================================================

/**
 * GET /api/v1/inventory
 * Seller & Admin endpoint listing inventory items.
 */
inventoryRoute.get("/", shouldBeSellerOrAdmin, async (c) => {
  const query = InventoryItemsQuerySchema.safeParse(c.req.query());
  const items = await listAllInventoryItems({
    productId: query.success ? query.data.productId : undefined,
    variantId: query.success ? query.data.variantId : undefined,
    warehouseId: query.success ? query.data.warehouseId : undefined,
    status: query.success
      ? (query.data.status as InventoryItemStatus | undefined)
      : undefined,
    limit: query.success ? query.data.limit : undefined,
  });
  return c.json({ data: items });
});

/**
 * GET /api/v1/inventory/items
 * Admin & Seller endpoint listing all inventory items across products and warehouses.
 */
inventoryRoute.get("/items", shouldBeSellerOrAdmin, async (c) => {
  const query = InventoryItemsQuerySchema.safeParse(c.req.query());
  if (!query.success) return validationResponse(c, query.error);
  const items = await listAllInventoryItems({
    productId: query.data.productId,
    variantId: query.data.variantId,
    warehouseId: query.data.warehouseId,
    status: query.data.status as InventoryItemStatus | undefined,
    limit: query.data.limit,
  });
  return c.json({ data: items });
});

/**
 * Alias: GET /api/v1/inventory/admin/items
 */
inventoryRoute.get("/admin/items", shouldBeAdmin, async (c) => {
  const query = InventoryItemsQuerySchema.safeParse(c.req.query());
  if (!query.success) return validationResponse(c, query.error);
  const items = await listAllInventoryItems({
    productId: query.data.productId,
    variantId: query.data.variantId,
    warehouseId: query.data.warehouseId,
    status: query.data.status as InventoryItemStatus | undefined,
    limit: query.data.limit,
  });
  return c.json({ data: items });
});

/**
 * GET /api/v1/inventory/low-stock
 * Admin endpoint listing items that are low in stock or out of stock.
 */
inventoryRoute.get("/low-stock", shouldBeAdmin, async (c) => {
  const query = InventoryListQuerySchema.safeParse(c.req.query());
  if (!query.success) return validationResponse(c, query.error);
  const items = await listLowStockInventory(query.data.limit);
  return c.json({ data: items });
});

/**
 * Alias: GET /api/v1/inventory/admin/low-stock
 */
inventoryRoute.get("/admin/low-stock", shouldBeAdmin, async (c) => {
  const query = InventoryListQuerySchema.safeParse(c.req.query());
  if (!query.success) return validationResponse(c, query.error);
  const items = await listLowStockInventory(query.data.limit);
  return c.json({ data: items });
});

/**
 * GET /api/v1/inventory/movements
 * Admin endpoint querying the append-only inventory movement ledger.
 */
inventoryRoute.get("/movements", shouldBeAdmin, async (c) => {
  const query = InventoryMovementQuerySchema.safeParse(c.req.query());
  if (!query.success) return validationResponse(c, query.error);

  const movements = await listMovements({
    productId: query.data.productId,
    variantId: query.data.variantId,
    warehouseId: query.data.warehouseId,
    type: query.data.type as InventoryMovementType | undefined,
    limit: query.data.limit,
    cursor: query.data.cursor,
  });

  return c.json({ data: movements });
});

/**
 * GET /api/v1/inventory/movements/:productId
 * Admin endpoint querying movements specifically for a product across warehouses.
 */
inventoryRoute.get("/movements/:productId", shouldBeAdmin, async (c) => {
  const params = InventoryProductParamsSchema.safeParse(c.req.param());
  const query = InventoryListQuerySchema.safeParse(c.req.query());
  if (!params.success) return validationResponse(c, params.error);
  if (!query.success) return validationResponse(c, query.error);

  const movements = await listMovements({
    productId: params.data.productId,
    limit: query.data.limit,
  });
  return c.json({ data: movements });
});

/**
 * Alias: GET /api/v1/inventory/admin/movements/:productId
 */
inventoryRoute.get("/admin/movements/:productId", shouldBeAdmin, async (c) => {
  const params = InventoryProductParamsSchema.safeParse(c.req.param());
  const query = InventoryListQuerySchema.safeParse(c.req.query());
  if (!params.success) return validationResponse(c, params.error);
  if (!query.success) return validationResponse(c, query.error);

  const movements = await listMovements({
    productId: params.data.productId,
    limit: query.data.limit,
  });
  return c.json({ data: movements });
});

// =========================================================================
// 2. Stock Creation, Restock, & Adjustment Mutations
// =========================================================================

/**
 * POST /api/v1/inventory/items
 * Create an inventory item for a product variant at a warehouse.
 */
inventoryRoute.post("/items", shouldBeAdmin, async (c) => {
  const start = performance.now();
  try {
    const body = await c.req.json<unknown>();
    const parsed = InventoryRestockSchema.pick({
      productId: true,
      variantId: true,
      warehouseId: true,
      quantity: true,
    }).safeParse(body);
    if (!parsed.success) return validationResponse(c, parsed.error);

    const item = await createInventoryItem(parsed.data);
    await redisStockGatekeeper.setStockCounter(
      {
        productId: item.productId,
        variantId: item.variantId,
        warehouseId: item.warehouseId,
      },
      item.availableQuantity,
    );
    await invalidateInventoryCache(item.productId, item.variantId);
    await publishItemEvent("inventory.created", item);
    return c.json({ data: item }, 201);
  } catch (error) {
    logger.error("Failed to create inventory item", error);
    return c.json({ message: errorMessage(error) }, 400);
  } finally {
    inventoryMetrics.operationDurationSeconds.observe(
      { operation: "create_item" },
      (performance.now() - start) / 1000,
    );
  }
});

/**
 * POST /api/v1/inventory/restock
 * Restock available inventory units with ledger auditing.
 */
inventoryRoute.post("/restock", shouldBeSellerOrAdmin, async (c) => {
  const start = performance.now();
  try {
    const parsed = InventoryRestockSchema.safeParse(
      await c.req.json<unknown>(),
    );
    if (!parsed.success) return validationResponse(c, parsed.error);

    const item = await restockInventory(
      parsed.data,
      parsed.data.quantity,
      parsed.data,
    );
    inventoryMetrics.restocksTotal.inc();
    await redisStockGatekeeper.setStockCounter(
      {
        productId: item.productId,
        variantId: item.variantId,
        warehouseId: item.warehouseId,
      },
      item.availableQuantity,
    );
    await invalidateInventoryCache(item.productId, item.variantId);
    await publishItemEvent("inventory.restocked", item);
    return c.json({ data: item });
  } catch (error) {
    logger.error("Failed to restock inventory", error);
    return c.json({ message: errorMessage(error) }, 409);
  } finally {
    inventoryMetrics.operationDurationSeconds.observe(
      { operation: "restock" },
      (performance.now() - start) / 1000,
    );
  }
});

/**
 * POST /api/v1/inventory/adjustments
 * Perform an atomic adjustment (reconciliation, damage write-off, return) with audit ledger.
 */
inventoryRoute.post("/adjustments", shouldBeSellerOrAdmin, async (c) => {
  const start = performance.now();
  try {
    const parsed = InventoryAdjustmentSchema.safeParse(
      await c.req.json<unknown>(),
    );
    if (!parsed.success) return validationResponse(c, parsed.error);

    const item = await adjustInventory(
      parsed.data,
      parsed.data.quantityDelta,
      parsed.data.movementType as InventoryMovementType,
      parsed.data,
    );
    inventoryMetrics.adjustmentsTotal.inc();
    await redisStockGatekeeper.setStockCounter(
      {
        productId: item.productId,
        variantId: item.variantId,
        warehouseId: item.warehouseId,
      },
      item.availableQuantity,
    );
    await invalidateInventoryCache(item.productId, item.variantId);
    await publishItemEvent("inventory.adjusted", item);
    return c.json({ data: item });
  } catch (error) {
    logger.error("Failed to adjust inventory", error);
    return c.json({ message: errorMessage(error) }, 409);
  } finally {
    inventoryMetrics.operationDurationSeconds.observe(
      { operation: "adjustment" },
      (performance.now() - start) / 1000,
    );
  }
});

// =========================================================================
// 3. Reservation Lifecycle (Prevent Overselling, Confirm, Release, Expire)
// =========================================================================

/**
 * POST /api/v1/inventory/reservations
 * Atomically reserve stock during checkout.
 * Under high-throughput flash sale load (default), performs <1ms Redis gatekeeper claim,
 * returns HTTP 202 Accepted immediately, and queues SKU-keyed micro-batch reservation to Kafka.
 */
inventoryRoute.post("/reservations", shouldBeUser, async (c) => {
  const start = performance.now();
  try {
    const parsed = InventoryReservationSchema.safeParse(
      await c.req.json<unknown>(),
    );
    if (!parsed.success) return validationResponse(c, parsed.error);

    const isSync =
      c.req.query("sync") === "true" ||
      process.env.ASYNC_INVENTORY_RESERVATIONS === "false";

    const itemKey = {
      productId: parsed.data.productId,
      variantId: parsed.data.variantId,
      warehouseId: parsed.data.warehouseId,
    };

    const userId = c.get("userId");

    // 1. Fast-Path Precheck via Redis Stock Gatekeeper (Lua Script)
    // Bucketing is opt-in via INVENTORY_BUCKET_COUNT; the gatekeeper returns
    // matching rollback/finalize keys so stock is never double-counted.
    const precheck = await redisStockGatekeeper.precheckAndClaim({
      itemKey,
      quantity: parsed.data.quantity,
      referenceId: parsed.data.referenceId,
      referenceType: parsed.data.referenceType,
      userId: userId ?? null,
      claimTtlSeconds: redisStockGatekeeper.resolveClaimTtlSeconds(
        parsed.data.expiresAt,
      ),
    });

    if (!precheck.success) {
      if (precheck.reason === "INSUFFICIENT_STOCK") {
        logger.warn("Inventory reservation fast-rejected by Redis Gatekeeper", {
          itemKey,
          requested: parsed.data.quantity,
          available: precheck.availableQuantity,
        });
        return c.json(
          {
            message: `Insufficient inventory: requested ${parsed.data.quantity}, available ${precheck.availableQuantity}`,
          },
          409,
        );
      }
      if (precheck.reason === "ITEM_NOT_FOUND") {
        return c.json(
          {
            message: `Inventory item not found or inactive for product ${parsed.data.productId}`,
          },
          404,
        );
      }
      if (precheck.reason === "RESERVATION_CONFLICT") {
        logger.warn(
          "Inventory reservation rejected: referenceId reused with different attributes",
          {
            itemKey,
            referenceId: parsed.data.referenceId,
            requested: parsed.data.quantity,
          },
        );
        return c.json({ message: precheck.message }, 409);
      }
    }

    // 2A. Synchronous Mode (opt-in or test fallback)
    if (isSync) {
      let reservation;
      try {
        reservation = await reserveInventory({
          ...parsed.data,
          userId,
        });
        if (reservation.alreadyPersisted) {
          // The reservation already existed in PostgreSQL. Finalize this
          // attempt's claim and reconcile Redis to database truth so an extra
          // deduction made after a previous claim TTL expiry is restored.
          await redisStockGatekeeper.finalizeClaim(
            parsed.data.referenceId,
            itemKey,
          );
          const freshItem = await getInventoryItem(itemKey);
          if (freshItem) {
            await redisStockGatekeeper.setStockCounter(
              itemKey,
              freshItem.availableQuantity,
            );
          }
        } else {
          // Finalize Redis claim upon successful DB commit
          await redisStockGatekeeper.finalizeClaim(
            parsed.data.referenceId,
            itemKey,
          );
        }
      } catch (dbError) {
        // Rollback only the claim this request created. A duplicate claim from
        // an earlier attempt must be left for its original owner/TTL.
        if (!precheck.alreadyClaimed) {
          await redisStockGatekeeper.rollbackClaim({
            itemKey,
            referenceId: parsed.data.referenceId,
            quantity: parsed.data.quantity,
          });
        }
        throw dbError;
      }

      inventoryMetrics.reservationsCreatedTotal.inc();
      await invalidateInventoryCache(
        reservation.inventoryItem.productId,
        reservation.inventoryItem.variantId,
      );
      await publishItemEvent("inventory.reserved", reservation.inventoryItem, {
        reservationId: reservation.id,
        quantity: reservation.quantity,
        referenceType: reservation.referenceType,
        referenceId: reservation.referenceId,
        expiresAt: reservation.expiresAt.toISOString(),
      });

      return c.json({ data: reservation }, 201);
    }

    // 2B. Asynchronous Flash-Sale Fast-Path (HTTP 202 Accepted + Kafka micro-batching)
    const reservationRequest: InventoryReservationRequestedPayload = {
      productId: parsed.data.productId,
      variantId: parsed.data.variantId,
      warehouseId: parsed.data.warehouseId,
      quantity: parsed.data.quantity,
      referenceType: parsed.data.referenceType,
      referenceId: parsed.data.referenceId,
      userId,
      expiresAt: parsed.data.expiresAt.toISOString(),
      requestedAt: new Date().toISOString(),
    };

    // Publish to Kafka keyed by `${productId}:${variantId}` to serialize all reservations for this SKU to a single partition.
    // If both Kafka and the fallback outbox fail, the request is rejected and the
    // Redis claim must be rolled back so the stock is not stranded.
    try {
      await publish(
        "inventory.reservation.requested",
        reservationRequest as unknown as Record<string, unknown>,
        `${parsed.data.productId}:${parsed.data.variantId}`,
      );
    } catch (publishError) {
      // Roll back only a claim created by this request. Releasing a duplicate
      // request's claim would free stock still owned by the original attempt.
      if (!precheck.alreadyClaimed) {
        await redisStockGatekeeper.rollbackClaim({
          itemKey,
          referenceId: parsed.data.referenceId,
          quantity: parsed.data.quantity,
        });
      }
      throw publishError;
    }

    inventoryMetrics.reservationsCreatedTotal.inc();

    // 202 means "queued", not "reserved": the Kafka worker persists the
    // reservation later. Report ACCEPTED so callers never treat the fast path
    // as a durable reservation.
    return c.json(
      {
        status: "ACCEPTED",
        referenceId: parsed.data.referenceId,
        productId: parsed.data.productId,
        variantId: parsed.data.variantId,
        warehouseId: parsed.data.warehouseId,
        quantity: parsed.data.quantity,
        expiresAt: parsed.data.expiresAt.toISOString(),
      },
      202,
    );
  } catch (error) {
    const message = errorMessage(error);
    if (message.includes("Insufficient inventory")) {
      inventoryMetrics.oversellPreventedTotal.inc();
    }
    logger.warn("Inventory reservation rejected", { error: message });
    return c.json({ message }, 409);
  } finally {
    inventoryMetrics.operationDurationSeconds.observe(
      { operation: "reserve" },
      (performance.now() - start) / 1000,
    );
  }
});

/**
 * POST /api/v1/inventory/reservations/:id/confirm
 * Transitions reservation to CONFIRMED and converts reserved units to sold units.
 * Restricted to administrators; production customer confirmations happen via payment.successful Kafka event.
 */
inventoryRoute.post("/reservations/:id/confirm", shouldBeAdmin, async (c) => {
  const start = performance.now();
  try {
    const reservation = await confirmInventoryReservation(c.req.param("id"));
    inventoryMetrics.reservationsConfirmedTotal.inc();
    await invalidateInventoryCache(
      reservation.inventoryItem.productId,
      reservation.inventoryItem.variantId,
    );
    await publishItemEvent(
      "inventory.reservation.confirmed",
      reservation.inventoryItem,
      {
        reservationId: reservation.id,
        quantity: reservation.quantity,
        referenceType: reservation.referenceType,
        referenceId: reservation.referenceId,
      },
    );
    return c.json({ data: reservation });
  } catch (error) {
    logger.error("Failed to confirm inventory reservation", error);
    return c.json({ message: errorMessage(error) }, 409);
  } finally {
    inventoryMetrics.operationDurationSeconds.observe(
      { operation: "confirm_reservation" },
      (performance.now() - start) / 1000,
    );
  }
});

/**
 * POST /api/v1/inventory/reservations/:id/release
 * Transitions reservation to RELEASED and returns reserved units back to available stock.
 */
inventoryRoute.post("/reservations/:id/release", shouldBeUser, async (c) => {
  const start = performance.now();
  try {
    const reservation = await releaseInventoryReservation(
      c.req.param("id"),
      c.get("userId"),
    );
    inventoryMetrics.reservationsReleasedTotal.inc();
    await redisStockGatekeeper.incrementStockCounter(
      {
        productId: reservation.inventoryItem.productId,
        variantId: reservation.inventoryItem.variantId,
        warehouseId: reservation.inventoryItem.warehouseId,
      },
      reservation.quantity,
    );
    await invalidateInventoryCache(
      reservation.inventoryItem.productId,
      reservation.inventoryItem.variantId,
    );
    await publishItemEvent("inventory.released", reservation.inventoryItem, {
      reservationId: reservation.id,
      quantity: reservation.quantity,
      referenceType: reservation.referenceType,
      referenceId: reservation.referenceId,
    });
    return c.json({ data: reservation });
  } catch (error) {
    logger.error("Failed to release inventory reservation", error);
    return c.json({ message: errorMessage(error) }, 409);
  } finally {
    inventoryMetrics.operationDurationSeconds.observe(
      { operation: "release_reservation" },
      (performance.now() - start) / 1000,
    );
  }
});

/**
 * POST /api/v1/inventory/reservations/:id/expire
 * Marks an individual expired reservation and returns stock to availability.
 */
inventoryRoute.post("/reservations/:id/expire", shouldBeUser, async (c) => {
  const start = performance.now();
  try {
    const reservation = await expireInventoryReservation(
      c.req.param("id"),
      c.get("userId"),
    );
    inventoryMetrics.reservationsExpiredTotal.inc();
    await redisStockGatekeeper.incrementStockCounter(
      {
        productId: reservation.inventoryItem.productId,
        variantId: reservation.inventoryItem.variantId,
        warehouseId: reservation.inventoryItem.warehouseId,
      },
      reservation.quantity,
    );
    await invalidateInventoryCache(
      reservation.inventoryItem.productId,
      reservation.inventoryItem.variantId,
    );
    await publishItemEvent(
      "inventory.reservation.expired",
      reservation.inventoryItem,
      {
        reservationId: reservation.id,
        quantity: reservation.quantity,
        referenceType: reservation.referenceType,
        referenceId: reservation.referenceId,
      },
    );
    return c.json({ data: reservation });
  } catch (error) {
    logger.error("Failed to expire inventory reservation", error);
    return c.json({ message: errorMessage(error) }, 409);
  } finally {
    inventoryMetrics.operationDurationSeconds.observe(
      { operation: "expire_reservation" },
      (performance.now() - start) / 1000,
    );
  }
});

/**
 * POST /api/v1/inventory/reservations/expire-stale
 * Admin/system worker endpoint to sweep all past-expiry reservations in batch.
 */
inventoryRoute.post("/reservations/expire-stale", shouldBeAdmin, async (c) => {
  const start = performance.now();
  try {
    const expiredList = await expireStaleReservations();
    if (expiredList.length > 0) {
      inventoryMetrics.reservationsExpiredTotal.inc({}, expiredList.length);
      await invalidateInventoryCache();
      const distinctExpiredProds = new Set<string>();
      for (const item of expiredList) {
        await redisStockGatekeeper.incrementStockCounter(
          {
            productId: item.inventoryItem.productId,
            variantId: item.inventoryItem.variantId,
            warehouseId: item.inventoryItem.warehouseId,
          },
          item.quantity,
        );
        const prodKey = `${item.inventoryItem.productId}:${item.inventoryItem.variantId ?? ""}`;
        if (!distinctExpiredProds.has(prodKey)) {
          distinctExpiredProds.add(prodKey);
          await invalidateInventoryCache(
            item.inventoryItem.productId,
            item.inventoryItem.variantId,
          );
        }
      }
      for (const item of expiredList) {
        await publishItemEvent(
          "inventory.reservation.expired",
          item.inventoryItem,
          {
            reservationId: item.id,
            quantity: item.quantity,
            referenceType: item.referenceType,
            referenceId: item.referenceId,
          },
        );
      }
    }
    return c.json({ count: expiredList.length, expired: expiredList });
  } catch (error) {
    logger.error("Failed to sweep stale reservations", error);
    return c.json({ message: errorMessage(error) }, 500);
  } finally {
    inventoryMetrics.operationDurationSeconds.observe(
      { operation: "expire_stale_batch" },
      (performance.now() - start) / 1000,
    );
  }
});

// =========================================================================
// 4. Product Availability Query Routes (Parametric :productId)
// =========================================================================

/**
 * GET /api/v1/inventory/:productId
 * Customer/Client availability check for a product (public read).
 */
inventoryRoute.get("/:productId", async (c) => {
  try {
    return await getAvailability(c);
  } catch (error) {
    logger.error("Failed to read inventory", error);
    return c.json({ message: "Failed to read inventory" }, 500);
  }
});

/**
 * GET /api/v1/inventory/:productId/availability
 * Explicit availability check endpoint (public read).
 */
inventoryRoute.get("/:productId/availability", async (c) => {
  try {
    return await getAvailability(c);
  } catch (error) {
    logger.error("Failed to read inventory availability", error);
    return c.json({ message: "Failed to read inventory availability" }, 500);
  }
});

export default inventoryRoute;
