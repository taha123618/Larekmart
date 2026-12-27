import {
  confirmReservationsByReference,
  findConfirmedReservationsByReference,
  releaseReservationsByReference,
  listInventoryItems,
  restockInventory,
} from "@repo/inventory-db";
import {
  publishInventoryEventDurably,
  flushInventoryOutboxNow,
} from "../outbox/inventory-outbox.js";
import {
  PaymentSuccessfulType,
  ReturnInspectionCompletedPayload,
} from "@repo/types";
import { invalidateInventoryCache } from "../cache/inventory-cache.js";
import { inventoryMetrics, logger } from "../observability/metrics.js";
import { consumer } from "../utils/kafka.js";
import { verifyEventAttestation } from "@repo/kafka";
import { verifyPaidCheckoutSession } from "../utils/stripe-verify.js";
import { redisStockGatekeeper } from "../gatekeeper/redis-stock-gatekeeper.js";

/**
 * Determines whether legacy unattested `payment.successful` events are allowed
 * to fall back to a synchronous Stripe API verification call inside the primary
 * inventory consumer.
 *
 * Security & latency hardening:
 * - Defaults to `false` across all environments (especially production) so the
 *   primary Kafka consumer never blocks on external Stripe HTTP calls.
 * - Operators must explicitly opt in via `ALLOW_LEGACY_UNATTESTED_STRIPE_FALLBACK=true`
 *   (and not set `REQUIRE_PAYMENT_ATTESTATION=true`) for temporary legacy migrations.
 */
export function isLegacyStripeFallbackAllowed(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.REQUIRE_PAYMENT_ATTESTATION === "true") {
    return false;
  }
  return env.ALLOW_LEGACY_UNATTESTED_STRIPE_FALLBACK === "true";
}

export interface PaymentSuccessfulHandlerDeps {
  verifyAttestation?: typeof verifyEventAttestation;
  verifyStripeSession?: typeof verifyPaidCheckoutSession;
  confirmByReference?: typeof confirmReservationsByReference;
  findConfirmedByReference?: typeof findConfirmedReservationsByReference;
  publishEventDurably?: typeof publishInventoryEventDurably;
  flushOutboxNow?: typeof flushInventoryOutboxNow;
  invalidateCache?: typeof invalidateInventoryCache;
  env?: NodeJS.ProcessEnv;
}

export interface PaymentSuccessfulResult {
  status:
    | "skipped"
    | "rejected_invalid_attestation"
    | "routed_unattested"
    | "rejected_stripe_verification"
    | "confirmed"
    | "already_confirmed"
    | "not_found";
  confirmedCount: number;
}

/**
 * Processes a `payment.successful` Kafka event with:
 * 1. Strict cryptographic HMAC attestation verification (zero synchronous Stripe HTTP
 *    dependency in the primary consumer path unless explicitly opted into legacy mode).
 * 2. Atomic reservation confirmation + `inventory.stock.sold` transactional outbox persistence
 *    inside the exact same PostgreSQL transaction (`confirmReservationsByReference`).
 * 3. Best-effort immediate outbox relay flush (with automatic background/CDC recovery on
 *    Kafka outage or process crash — zero dual-write and zero lost events).
 * 4. Duplicate-safe idempotency distinguishing already-confirmed reservations from genuine NOT_FOUND.
 */
export async function handlePaymentSuccessfulEvent(
  payload: PaymentSuccessfulType | null | undefined,
  deps: PaymentSuccessfulHandlerDeps = {},
): Promise<PaymentSuccessfulResult> {
  if (!payload) return { status: "skipped", confirmedCount: 0 };

  const referenceId =
    payload.reservationId || payload.sessionId || payload.referenceId;
  if (!referenceId) {
    logger.info(
      "payment.successful event received without reservation/session reference, skipping",
    );
    return { status: "skipped", confirmedCount: 0 };
  }

  const verifyAttest = deps.verifyAttestation ?? verifyEventAttestation;
  const verifyStripe = deps.verifyStripeSession ?? verifyPaidCheckoutSession;
  const confirmByRef =
    deps.confirmByReference ?? confirmReservationsByReference;
  const findConfirmedByRef =
    deps.findConfirmedByReference ?? findConfirmedReservationsByReference;
  const publishDurably =
    deps.publishEventDurably ?? publishInventoryEventDurably;
  const flushOutbox = deps.flushOutboxNow ?? flushInventoryOutboxNow;
  const invalidateCache = deps.invalidateCache ?? invalidateInventoryCache;
  const runtimeEnv = deps.env ?? process.env;

  logger.info(
    `Processing payment.successful event for reference: ${referenceId}`,
  );

  // 1. Cryptographic event attestation gate (no external Stripe call on primary path)
  if (payload.attestation) {
    const attestationResult = verifyAttest(payload);
    if (!attestationResult.verified) {
      logger.warn(
        `Cryptographic attestation failed for reference ${referenceId}: ${attestationResult.reason}`,
      );
      inventoryMetrics.paymentVerificationRejectedTotal.inc();
      const outcome = await publishDurably(
        "inventory.reservation.failed",
        {
          eventId: `inv_fail:attest:${referenceId}`,
          reservationId: referenceId,
          referenceId: payload.sessionId || payload.referenceId,
          reason: "VERIFICATION_REJECTED",
          details:
            attestationResult.reason ||
            "Payment session cryptographic attestation verification failed",
          occurredAt: new Date().toISOString(),
        },
        referenceId,
      );
      if (outcome === "failed") {
        throw new Error(
          `Failed to durably publish VERIFICATION_REJECTED for ${referenceId}`,
        );
      }
      return { status: "rejected_invalid_attestation", confirmedCount: 0 };
    }
    logger.debug(
      `payment.successful cryptographically verified via attestation for reference: ${referenceId}`,
    );
  } else if (!isLegacyStripeFallbackAllowed(runtimeEnv)) {
    // Route unattested legacy/malformed events to a dedicated compatibility topic
    // instead of blocking the primary Kafka consumer on synchronous Stripe API calls.
    logger.warn(
      `Missing HMAC attestation on payment.successful for reference ${referenceId}; routing to payment.successful.unattested without synchronous Stripe lookup`,
    );
    inventoryMetrics.paymentVerificationRejectedTotal.inc();
    const outcome = await publishDurably(
      "payment.successful.unattested",
      {
        eventId: `pay_unattested:${referenceId}`,
        referenceId,
        sessionId: payload.sessionId ?? null,
        reservationId: payload.reservationId ?? null,
        userId: payload.userId ?? null,
        reason: "MISSING_PAYMENT_ATTESTATION",
        originalPayload: payload,
        routedAt: new Date().toISOString(),
      },
      referenceId,
    );
    if (outcome === "failed") {
      throw new Error(
        `Failed to durably route unattested payment.successful for ${referenceId}`,
      );
    }
    return { status: "routed_unattested", confirmedCount: 0 };
  } else {
    logger.warn(
      `ALLOW_LEGACY_UNATTESTED_STRIPE_FALLBACK enabled; performing legacy Stripe verification for reference ${referenceId}`,
    );
    const verification = await verifyStripe(referenceId);
    if (!verification.verified) {
      logger.warn(
        `Rejected unattested payment.successful via legacy Stripe verification for reference ${referenceId}: ${verification.reason}`,
      );
      inventoryMetrics.paymentVerificationRejectedTotal.inc();
      const outcome = await publishDurably(
        "inventory.reservation.failed",
        {
          eventId: `inv_fail:stripe:${referenceId}`,
          reservationId: referenceId,
          referenceId: payload.sessionId || payload.referenceId,
          reason: "VERIFICATION_REJECTED",
          details:
            verification.reason ||
            "Legacy Stripe payment session verification failed",
          occurredAt: new Date().toISOString(),
        },
        referenceId,
      );
      if (outcome === "failed") {
        throw new Error(
          `Failed to durably publish VERIFICATION_REJECTED for ${referenceId}`,
        );
      }
      return { status: "rejected_stripe_verification", confirmedCount: 0 };
    }
  }

  // 2. Atomically confirm reservations AND persist `inventory.stock.sold` to `outbox_events`
  // inside the exact same PostgreSQL transaction (transient DB errors propagate for Kafka retry).
  const confirmed = await confirmByRef(
    referenceId,
    payload.userId ?? undefined,
  );

  if (confirmed.length > 0) {
    inventoryMetrics.reservationsConfirmedTotal.inc({}, confirmed.length);

    try {
      await invalidateCache();
      const seenConfirmedProds = new Set<string>();
      for (const item of confirmed) {
        const k = `${item.inventoryItem.productId}:${item.inventoryItem.variantId ?? ""}`;
        if (!seenConfirmedProds.has(k)) {
          seenConfirmedProds.add(k);
          await invalidateCache(
            item.inventoryItem.productId,
            item.inventoryItem.variantId,
          );
        }
      }
    } catch (cacheErr) {
      logger.warn(
        `Non-fatal inventory cache invalidation error after confirming ${referenceId}`,
        { error: String(cacheErr) },
      );
    }

    // Best-effort low-latency outbox flush in polling mode (no-op in CDC mode).
    // Even if Kafka is down or this process crashes immediately, the `inventory.stock.sold`
    // outbox rows are ALREADY committed atomically in PostgreSQL and will be replayed FIFO.
    await flushOutbox();

    logger.info(
      `Successfully confirmed ${confirmed.length} reservations (with atomic transactional outbox) for reference: ${referenceId}`,
    );
    return { status: "confirmed", confirmedCount: confirmed.length };
  }

  // 3. Distinguish duplicate payment.successful delivery (already CONFIRMED) from genuine NOT_FOUND
  const alreadyConfirmed = await findConfirmedByRef(
    referenceId,
    payload.userId ?? undefined,
  );
  if (alreadyConfirmed.length > 0) {
    logger.info(
      `Reservations for reference ${referenceId} are already CONFIRMED (${alreadyConfirmed.length}); triggering outbox flush and ignoring duplicate without emitting failure`,
    );
    await flushOutbox();
    return { status: "already_confirmed", confirmedCount: 0 };
  }

  logger.info(
    `No active or confirmed reservations found matching reference: ${referenceId}`,
  );
  const failOutcome = await publishDurably(
    "inventory.reservation.failed",
    {
      eventId: `inv_fail:not_found:${referenceId}`,
      reservationId: referenceId,
      referenceId: payload.sessionId || payload.referenceId,
      reason: "NOT_FOUND",
      details: `No active reservation found matching reference: ${referenceId}`,
      occurredAt: new Date().toISOString(),
    },
    referenceId,
  );
  if (failOutcome === "failed") {
    throw new Error(
      `Failed to durably publish NOT_FOUND inventory.reservation.failed for ${referenceId}`,
    );
  }
  return { status: "not_found", confirmedCount: 0 };
}

/**
 * Subscribes to cross-service payment and order Kafka events to synchronize inventory state.
 *
 * Golden Rule #3: Cross-service communication is strictly asynchronous via Kafka.
 * When a checkout completes in payment-service (Stripe webhook), this consumer automatically
 * confirms matching inventory reservations (converting reserved stock to sold stock)
 * and dispatches inventory confirmation/sold events via the transactional outbox.
 */
export async function startInventoryEventConsumer(): Promise<void> {
  logger.info("Initializing inventory Kafka event consumer...");

  await consumer.subscribe([
    {
      topicName: "payment.successful",
      topicHandler: async (message) => {
        try {
          const payload = message.value as PaymentSuccessfulType;
          await handlePaymentSuccessfulEvent(payload);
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

              const restockOutcome = await publishInventoryEventDurably(
                "inventory.restocked",
                {
                  eventId: `inv_restock:${payload.returnId}:${invItem.id}`,
                  productId: invItem.productId,
                  variantId: invItem.variantId,
                  warehouseId: invItem.warehouseId,
                  quantity: item.quantity,
                  returnId: payload.returnId,
                  occurredAt: new Date().toISOString(),
                },
                String(invItem.productId),
              );
              if (restockOutcome === "failed") {
                throw new Error(
                  `Failed to durably publish inventory.restocked for return ${payload.returnId}`,
                );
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
