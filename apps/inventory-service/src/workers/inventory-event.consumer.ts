import {
  confirmReservationsByReference,
  findConfirmedReservationsByReference,
  releaseReservationsByReference,
  listInventoryItems,
  restockInventory,
} from "@repo/inventory-db";
import { publishInventoryEventDurably } from "../outbox/inventory-outbox.js";
import {
  PaymentSuccessfulType,
  ReturnInspectionCompletedPayload,
} from "@repo/types";
import { invalidateInventoryCache } from "../cache/inventory-cache.js";
import { inventoryMetrics, logger } from "../observability/metrics.js";
import { consumer, producer } from "../utils/kafka.js";
import { verifyEventAttestation } from "@repo/kafka";
import { verifyPaidCheckoutSession } from "../utils/stripe-verify.js";
import { redisStockGatekeeper } from "../gatekeeper/redis-stock-gatekeeper.js";

/**
 * Subscribes to cross-service payment and order Kafka events to synchronize inventory state.
 *
 * Golden Rule #3: Cross-service communication is strictly asynchronous via Kafka.
 * When a checkout completes in payment-service (Stripe webhook), this consumer automatically
 * confirms matching inventory reservations (converting reserved stock to sold stock)
 * and dispatches inventory confirmation/sold events.
 */
export async function startInventoryEventConsumer(): Promise<void> {
  logger.info("Initializing inventory Kafka event consumer...");

  await consumer.subscribe([
    {
      topicName: "payment.successful",
      topicHandler: async (message) => {
        try {
          const payload = message.value as PaymentSuccessfulType;
          if (!payload) return;

          const referenceId =
            payload.reservationId || payload.sessionId || payload.referenceId;
          if (!referenceId) {
            logger.info(
              "payment.successful event received without reservation/session reference, skipping",
            );
            return;
          }

          logger.info(
            `Processing payment.successful event for reference: ${referenceId}`,
          );

          // Application-level producer verification:
          // 1. If payload carries cryptographic HMAC event attestation, verify it locally (<0.01ms)
          // 2. Fall back to synchronous Stripe API check only if attestation is missing (e.g. legacy events or dev mocks)
          let isVerified = false;
          let rejectionReason: string | undefined;

          if (payload.attestation) {
            const attestationResult = verifyEventAttestation(payload);
            if (attestationResult.verified) {
              isVerified = true;
              logger.debug(
                `payment.successful cryptographically verified via attestation for reference: ${referenceId}`,
              );
            } else {
              isVerified = false;
              rejectionReason = attestationResult.reason;
              logger.warn(
                `Cryptographic attestation failed for reference ${referenceId}: ${attestationResult.reason}`,
              );
            }
          } else {
            logger.info(
              `Missing attestation on payment.successful; falling back to Stripe API verification for reference ${referenceId}`,
            );
            const verification = await verifyPaidCheckoutSession(referenceId);
            isVerified = verification.verified;
            rejectionReason = verification.reason;
          }

          if (!isVerified) {
            logger.warn(
              `Rejected payment.successful for reference ${referenceId}: ${rejectionReason}`,
            );
            inventoryMetrics.paymentVerificationRejectedTotal.inc();
            await producer.send(
              "inventory.reservation.failed",
              {
                value: {
                  reservationId: referenceId,
                  referenceId: payload.sessionId || payload.referenceId,
                  reason: "VERIFICATION_REJECTED",
                  details:
                    rejectionReason ||
                    "Payment session attestation and verification failed",
                  occurredAt: new Date().toISOString(),
                },
              },
              { key: referenceId },
            );
            return;
          }

          const confirmed = await confirmReservationsByReference(
            referenceId,
            payload.userId ?? undefined,
          );

          if (confirmed.length > 0) {
            inventoryMetrics.reservationsConfirmedTotal.inc(
              {},
              confirmed.length,
            );
            await invalidateInventoryCache();
            const seenConfirmedProds = new Set<string>();
            for (const item of confirmed) {
              const k = `${item.inventoryItem.productId}:${item.inventoryItem.variantId ?? ""}`;
              if (!seenConfirmedProds.has(k)) {
                seenConfirmedProds.add(k);
                await invalidateInventoryCache(
                  item.inventoryItem.productId,
                  item.inventoryItem.variantId,
                );
              }
            }

            for (const item of confirmed) {
              const outcome = await publishInventoryEventDurably(
                "inventory.stock.sold",
                {
                  inventoryItemId: item.inventoryItemId,
                  productId: item.inventoryItem.productId,
                  variantId: item.inventoryItem.variantId,
                  warehouseId: item.inventoryItem.warehouseId,
                  quantity: item.inventoryItem.quantity,
                  availableQuantity: item.inventoryItem.availableQuantity,
                  reservedQuantity: item.inventoryItem.reservedQuantity,
                  soldQuantity: item.inventoryItem.soldQuantity,
                  status: item.inventoryItem.status,
                  occurredAt: new Date().toISOString(),
                  reservationId: item.id,
                  referenceType: item.referenceType,
                  referenceId: item.referenceId,
                },
                item.referenceId || referenceId,
              );
              if (outcome === "failed") {
                throw new Error(
                  `Failed to durably publish inventory.stock.sold for reservation ${item.id}`,
                );
              }
            }

            logger.info(
              `Successfully confirmed ${confirmed.length} reservations for reference: ${referenceId}`,
            );
          } else {
            // Distinguish duplicate payment.successful delivery (already CONFIRMED) from genuine NOT_FOUND
            const alreadyConfirmed = await findConfirmedReservationsByReference(
              referenceId,
              payload.userId ?? undefined,
            );
            if (alreadyConfirmed.length > 0) {
              logger.info(
                `Reservations for reference ${referenceId} are already CONFIRMED (${alreadyConfirmed.length}); ignoring duplicate payment.successful without emitting failure`,
              );
              return;
            }

            logger.info(
              `No active or confirmed reservations found matching reference: ${referenceId}`,
            );
            await producer.send("inventory.reservation.failed", {
              value: {
                reservationId: referenceId,
                referenceId: payload.sessionId || payload.referenceId,
                reason: "NOT_FOUND",
                details: `No active reservation found matching reference: ${referenceId}`,
                occurredAt: new Date().toISOString(),
              },
            });
          }
        } catch (error) {
          logger.error(
            "Error processing payment.successful Kafka message in inventory-service",
            error,
          );
          throw error;
        }
      },
    },
    {
      topicName: "return.inspection.completed",
      topicHandler: async (message) => {
        try {
          const payload = message.value as ReturnInspectionCompletedPayload;
          if (
            !payload ||
            !payload.restockableItems ||
            payload.restockableItems.length === 0
          ) {
            return;
          }

          logger.info(
            `Processing return.inspection.completed for return: ${payload.returnId} (${payload.restockableItems.length} restockable items)`,
          );

          let restockedCount = 0;
          for (const item of payload.restockableItems) {
            const numericProductId = parseInt(item.productId, 10);
            if (isNaN(numericProductId) || item.quantity <= 0) continue;

            const existingItems = await listInventoryItems({
              productId: numericProductId,
            });
            if (existingItems.length > 0) {
              const invItem = existingItems[0]!;
              await restockInventory(
                {
                  productId: invItem.productId,
                  variantId: invItem.variantId,
                  warehouseId: invItem.warehouseId,
                },
                item.quantity,
                {
                  referenceType: "RETURN",
                  referenceId: payload.returnId,
                  reason: `Warehouse return inspection restock (RMA #${payload.returnId})`,
                },
              );
              restockedCount++;

              try {
                await producer.send("inventory.restocked", {
                  value: {
                    productId: invItem.productId,
                    variantId: invItem.variantId,
                    warehouseId: invItem.warehouseId,
                    quantity: item.quantity,
                    returnId: payload.returnId,
                    occurredAt: new Date().toISOString(),
                  },
                });
              } catch (pubErr) {
                logger.warn("Failed to publish inventory.restocked event", {
                  error:
                    pubErr instanceof Error ? pubErr.message : String(pubErr),
                });
              }
            }
          }

          if (restockedCount > 0) {
            await invalidateInventoryCache();
            logger.info(
              `Successfully restocked ${restockedCount} item(s) for return: ${payload.returnId}`,
            );
          }
        } catch (error) {
          logger.error(
            "Error processing return.inspection.completed Kafka message in inventory-service",
            error,
          );
          throw error;
        }
      },
    },
    {
      topicName: "inventory.reservation.cancelled",
      topicHandler: async (message) => {
        try {
          const payload = message.value as {
            orderId?: string;
            reservationId?: string;
            referenceId?: string;
            reason?: string;
          };
          if (!payload) return;

          const refId =
            payload.reservationId || payload.referenceId || payload.orderId;
          if (!refId) return;

          logger.info(
            `Processing inventory.reservation.cancelled compensation for: ${refId}`,
          );
          const released = await releaseReservationsByReference(
            refId,
            undefined,
            payload.reason || "Saga compensation reservation cancelled",
          );

          if (released.length > 0) {
            await invalidateInventoryCache();
            const seenReleasedProds = new Set<string>();
            for (const item of released) {
              await redisStockGatekeeper.incrementStockCounter(
                {
                  productId: item.inventoryItem.productId,
                  variantId: item.inventoryItem.variantId,
                  warehouseId: item.inventoryItem.warehouseId,
                },
                item.quantity,
              );
              const k = `${item.inventoryItem.productId}:${item.inventoryItem.variantId ?? ""}`;
              if (!seenReleasedProds.has(k)) {
                seenReleasedProds.add(k);
                await invalidateInventoryCache(
                  item.inventoryItem.productId,
                  item.inventoryItem.variantId,
                );
              }
            }
            logger.info(
              `Successfully released ${released.length} reservation(s) via saga compensation for: ${refId}`,
            );
          }
        } catch (error) {
          logger.error(
            "Error processing inventory.reservation.cancelled message in inventory-service",
            error,
          );
          throw error;
        }
      },
    },
    {
      topicName: "order.cancelled",
      topicHandler: async (message) => {
        try {
          const payload = message.value as {
            orderId?: string;
            reservationId?: string;
            reason?: string;
          };
          if (!payload) return;

          const refId = payload.reservationId || payload.orderId;
          if (!refId) return;

          const released = await releaseReservationsByReference(
            refId,
            undefined,
            payload.reason || "Order cancelled compensation",
          );

          if (released.length > 0) {
            await invalidateInventoryCache();
            const seenOrderCancelledProds = new Set<string>();
            for (const item of released) {
              await redisStockGatekeeper.incrementStockCounter(
                {
                  productId: item.inventoryItem.productId,
                  variantId: item.inventoryItem.variantId,
                  warehouseId: item.inventoryItem.warehouseId,
                },
                item.quantity,
              );
              const k = `${item.inventoryItem.productId}:${item.inventoryItem.variantId ?? ""}`;
              if (!seenOrderCancelledProds.has(k)) {
                seenOrderCancelledProds.add(k);
                await invalidateInventoryCache(
                  item.inventoryItem.productId,
                  item.inventoryItem.variantId,
                );
              }
            }
            logger.info(
              `Released ${released.length} reservation(s) following order.cancelled for: ${refId}`,
            );
          }
        } catch (error) {
          logger.error(
            "Error processing order.cancelled message in inventory-service",
            error,
          );
          throw error;
        }
      },
    },
    {
      topicName: "payment.failed",
      topicHandler: async (message) => {
        try {
          const payload = message.value as {
            sessionId?: string;
            paymentIntentId?: string;
            referenceId?: string;
            reservationId?: string;
            reason?: string;
          };
          if (!payload) return;

          const refId =
            payload.reservationId ||
            payload.sessionId ||
            payload.referenceId ||
            payload.paymentIntentId;
          if (!refId) return;

          logger.info(`Processing payment.failed compensation for: ${refId}`);
          const released = await releaseReservationsByReference(
            refId,
            undefined,
            payload.reason || "Payment failed compensation",
          );

          if (released.length > 0) {
            await invalidateInventoryCache();
            const seenProds = new Set<string>();
            for (const item of released) {
              await redisStockGatekeeper.incrementStockCounter(
                {
                  productId: item.inventoryItem.productId,
                  variantId: item.inventoryItem.variantId,
                  warehouseId: item.inventoryItem.warehouseId,
                },
                item.quantity,
              );
              const k = `${item.inventoryItem.productId}:${item.inventoryItem.variantId ?? ""}`;
              if (!seenProds.has(k)) {
                seenProds.add(k);
                await invalidateInventoryCache(
                  item.inventoryItem.productId,
                  item.inventoryItem.variantId,
                );
              }
            }
            logger.info(
              `Released ${released.length} reservation(s) following payment.failed for: ${refId}`,
            );
          }
        } catch (error) {
          logger.error(
            "Error processing payment.failed message in inventory-service",
            error,
          );
          throw error;
        }
      },
    },
  ]);
}
