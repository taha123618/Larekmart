import {
  batchReserveInventory,
  getInventoryItem,
  type ReserveInventoryInput,
} from "@repo/inventory-db";
import type { InventoryReservationRequestedPayload } from "@repo/types";
import { invalidateInventoryCache } from "../cache/inventory-cache.js";
import {
  publish,
  publishLowStockAlerts,
} from "../events/inventory-publisher.js";
import { flushInventoryOutboxNow } from "../outbox/inventory-outbox.js";
import { redisStockGatekeeper } from "../gatekeeper/redis-stock-gatekeeper.js";
import { inventoryMetrics, logger } from "../observability/metrics.js";
import { batchConsumer } from "../utils/kafka.js";

/**
 * High-Throughput Reservation Batch Worker.
 *
 * Consumes `inventory.reservation.requested` events in micro-batches (up to 50 items)
 * using `@repo/kafka` subscribeBatch().
 *
 * Coalesces database row updates by SKU to drastically reduce row-level lock contention
 * in PostgreSQL during viral flash sales, while maintaining zero-oversell guarantees.
 */
export async function startReservationBatchWorker(): Promise<void> {
  logger.info("Initializing inventory reservation micro-batch worker...");

  await batchConsumer.subscribeBatch([
    {
      topicName: "inventory.reservation.requested",
      batchSize: 50,
      topicHandler: async (messages) => {
        if (!messages || messages.length === 0) return;

        logger.debug(
          `Reservation batch worker processing ${messages.length} messages`,
        );

        const inputs: ReserveInventoryInput[] = [];

        for (const msg of messages) {
          const payload = msg.value as InventoryReservationRequestedPayload;
          if (
            !payload ||
            !payload.productId ||
            !payload.referenceId ||
            !payload.quantity
          ) {
            logger.warn(
              "Encountered malformed reservation request message in batch, skipping",
              { payload },
            );
            continue;
          }

          inputs.push({
            productId: payload.productId,
            variantId: payload.variantId,
            warehouseId: payload.warehouseId,
            quantity: payload.quantity,
            referenceType: payload.referenceType,
            referenceId: payload.referenceId,
            userId: payload.userId,
            expiresAt: new Date(payload.expiresAt),
          });
        }

        if (inputs.length === 0) return;

        const batchResult = await batchReserveInventory(inputs);

        const newlyPersisted = batchResult.successful.filter(
          (item) => !item.alreadyPersisted,
        );
        const alreadyPersisted = batchResult.successful.filter(
          (item) => item.alreadyPersisted,
        );

        // 1a. Process newly persisted reservations: finalize Redis claims, invalidate caches, publish events
        for (const item of newlyPersisted) {
          const itemKey = {
            productId: item.input.productId,
            variantId: item.input.variantId,
            warehouseId: item.input.warehouseId,
          };

          try {
            await redisStockGatekeeper.finalizeClaim(
              item.input.referenceId,
              itemKey,
            );
          } catch (finalizeErr) {
            logger.warn(
              "Failed to finalize Redis gatekeeper claim during batch processing",
              {
                referenceId: item.input.referenceId,
                error: finalizeErr,
              },
            );
          }

          await invalidateInventoryCache(
            item.reservation.inventoryItem.productId,
            item.reservation.inventoryItem.variantId,
          );

          // `inventory.reserved` was written to outbox_events in the same DB
          // transaction as the reservation. Emit low-stock side effects here
          // and flush the outbox for fast delivery.
          await publishLowStockAlerts(item.reservation.inventoryItem);
        }

        // 1b. Duplicate/redelivered reservations that already existed in DB:
        // finalize this attempt's claim and reconcile Redis to database truth.
        // This restores any extra deduction made after the original claim's
        // TTL expired while the reservation was already persisted.
        for (const item of alreadyPersisted) {
          const itemKey = {
            productId: item.input.productId,
            variantId: item.input.variantId,
            warehouseId: item.input.warehouseId,
          };

          try {
            await redisStockGatekeeper.finalizeClaim(
              item.input.referenceId,
              itemKey,
            );
            const freshItem = await getInventoryItem(itemKey);
            if (freshItem) {
              await redisStockGatekeeper.setStockCounter(
                itemKey,
                freshItem.availableQuantity,
              );
            }
          } catch (reconcileErr) {
            logger.warn(
              "Failed to reconcile Redis stock for duplicate reservation",
              {
                referenceId: item.input.referenceId,
                error: reconcileErr,
              },
            );
          }

          await invalidateInventoryCache(
            item.reservation.inventoryItem.productId,
            item.reservation.inventoryItem.variantId,
          );

          await publishLowStockAlerts(item.reservation.inventoryItem);
        }

        // 2. Process failed reservations: compensation rollback in Redis & dispatch failure events
        for (const item of batchResult.failed) {
          const itemKey = {
            productId: item.input.productId,
            variantId: item.input.variantId,
            warehouseId: item.input.warehouseId,
          };

          inventoryMetrics.oversellPreventedTotal.inc();

          try {
            await redisStockGatekeeper.rollbackClaim({
              itemKey,
              referenceId: item.input.referenceId,
              quantity: item.input.quantity,
            });
          } catch (rollbackErr) {
            logger.error(
              "Failed to rollback Redis gatekeeper claim on batch persistence failure",
              {
                referenceId: item.input.referenceId,
                error: rollbackErr,
              },
            );
          }

          await publish(
            "inventory.reservation.failed",
            {
              reservationId: item.input.referenceId,
              referenceId: item.input.referenceId,
              productId: item.input.productId,
              variantId: item.input.variantId,
              reason: "INSUFFICIENT_STOCK",
              details: item.error.message,
              occurredAt: new Date().toISOString(),
            },
            item.input.referenceId,
          );
        }

        // Best-effort immediate relay of the transactional outbox rows created
        // by batchReserveInventory. The background relay worker retries on failure.
        await flushInventoryOutboxNow();

        logger.debug(
          `Batch reservation settlement complete: ${batchResult.successful.length} committed, ${batchResult.failed.length} failed/rolled back`,
        );
      },
    },
  ]);

  logger.info(
    "Inventory reservation micro-batch worker subscribed to inventory.reservation.requested",
  );
}
