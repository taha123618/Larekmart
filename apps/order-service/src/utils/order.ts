import {
  Order,
  OrderIdempotency,
  SagaEarlyAck,
  type SagaAckType,
} from "@repo/order-db";
import {
  OrderConfirmedPayload,
  PaymentRefundRequestedPayload,
  OrderCancelledPayload,
  TaxCalculationCompletedEventPayload,
  TaxCalculationFailedEventPayload,
  TaxCalculationVoidedEventPayload,
  InventoryReservationCancelledPayload,
} from "@repo/types";
import { dispatchViaOutbox, OUTBOX_WORKER_ID } from "../outbox/outbox-relay.js";
import { withClusterLock } from "@repo/redis";
import { redis } from "./redis.js";
import { createLogger, captureError, measureAsync } from "@repo/monitoring";

const logger = createLogger("order-service:saga-orchestrator");

function isDuplicateKeyError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: unknown }).code === 11000,
  );
}

function getRedisEarlyAckKey(ackType: SagaAckType, refKey: string): string {
  return ackType === "inventory"
    ? `early_ack:inv:${refKey}`
    : `early_ack:tax:${refKey}`;
}

/**
 * Retries finding an order with exponential backoff and jitter to resolve transient
 * race conditions where downstream ACKs arrive before MongoDB persistence completes.
 *
 * Database errors propagate immediately so Kafka consumers retry rather than
 * misclassifying a DB outage as a missing order.
 */
async function findOrderWithRetry(
  query: any,
  maxAttempts = 4,
  baseDelayMs = 50,
): Promise<any> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const order = await Order.findOne(query);
    if (order) return order;
    if (attempt < maxAttempts) {
      const jitter = Math.random() * 25;
      const delay = baseDelayMs * Math.pow(2.2, attempt - 1) + jitter;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return null;
}

/**
 * Durably records an early saga ACK in MongoDB (`SagaEarlyAck` inbox) when received
 * prior to Order document persistence, then mirrors to State Redis as a best-effort
 * fast-path cache.
 *
 * DURABILITY INVARIANT:
 * - MongoDB persistence is authoritative: if MongoDB fails, this throws so the Kafka
 *   consumer retries and NEVER acknowledges a lost confirmation.
 * - Redis failure is logged and tolerated ONLY after durable MongoDB persistence succeeds.
 */
export async function recordEarlyAck(
  ackType: SagaAckType,
  refKey: string,
  value: string,
  payload?: Record<string, unknown>,
  ttlSeconds = 300,
): Promise<void> {
  await SagaEarlyAck.findOneAndUpdate(
    { refKey, ackType },
    {
      $set: {
        value,
        payload: payload ?? null,
        receivedAt: new Date(),
      },
      $setOnInsert: { consumedAt: null },
    },
    { upsert: true, new: true },
  );

  logger.info(
    `Durably recorded early saga ACK in MongoDB [type=${ackType}, ref=${refKey}]`,
  );

  const redisKey = getRedisEarlyAckKey(ackType, refKey);
  try {
    await redis.client.set(redisKey, value, "EX", ttlSeconds);
  } catch (err) {
    logger.warn(
      `Best-effort Redis cache mirror failed for early saga ACK [${redisKey}] (durable MongoDB record preserved): ${String(err)}`,
    );
  }
}

/**
 * Atomically retrieves and consumes an early saga ACK from the durable MongoDB inbox
 * (falling back to State Redis cache for in-flight rolling-upgrade entries).
 *
 * Durable MongoDB read errors propagate so reconciliation never silently misses an ACK.
 */
export async function consumeEarlyAck(
  ackType: SagaAckType,
  refKey: string,
): Promise<string | null> {
  const redisKey = getRedisEarlyAckKey(ackType, refKey);

  const durableAck = await SagaEarlyAck.findOneAndUpdate(
    { refKey, ackType, consumedAt: null },
    { $set: { consumedAt: new Date() } },
    { new: false },
  );

  let redisVal: string | null = null;
  try {
    redisVal = await redis.client.get(redisKey);
    if (redisVal) {
      await redis.client.del(redisKey);
    }
  } catch (err) {
    logger.warn(
      `Best-effort Redis early ACK read/cleanup failed for [${redisKey}]: ${String(err)}`,
    );
  }

  return durableAck?.value ?? redisVal ?? null;
}

/**
 * Atomically transitions an order from `pending_confirmation` to `confirmed` once
 * Dual-ACK invariants (`inventoryStatus === "sold"` AND tax settled) hold, and emits
 * `order.confirmed` via the transactional outbox ONLY for the single winner.
 */
async function tryAtomicConfirmOrder(
  orderId: unknown,
  trigger: string,
): Promise<any | null> {
  const confirmedOrder = await Order.findOneAndUpdate(
    {
      _id: orderId,
      status: "pending_confirmation",
      inventoryStatus: "sold",
      $or: [
        { taxCalculationId: null },
        { taxCalculationId: "" },
        { taxCalculationId: { $exists: false } },
        { taxStatus: "completed" },
      ],
    },
    {
      $set: { status: "confirmed" },
      $push: {
        sagaHistory: {
          state: "confirmed",
          trigger,
          timestamp: new Date(),
        },
      },
    },
    { new: true },
  );

  if (!confirmedOrder) {
    return null;
  }

  logger.info(
    `Order ${confirmedOrder._id} Dual-ACK achieved (${trigger}): transitioned to CONFIRMED.`,
  );

  const confirmedPayload: OrderConfirmedPayload = {
    orderId: confirmedOrder._id.toString(),
    userId: confirmedOrder.userId,
    email: confirmedOrder.email,
    paymentSessionId: (confirmedOrder as any).paymentSessionId,
    reservationId: (confirmedOrder as any).reservationId,
    amount: confirmedOrder.amount,
    products: confirmedOrder.products,
    shippingAddress: (confirmedOrder as any).shippingAddress,
    confirmedAt: new Date().toISOString(),
  };

  await dispatchViaOutbox(
    "order.confirmed",
    confirmedPayload as unknown as Record<string, unknown>,
  );

  return confirmedOrder;
}

/**
 * Checks durable early ACKs for a `pending_confirmation` order and reconciles it to
 * `confirmed` if both inventory and tax confirmations have already arrived.
 *
 * Returns `true` if the order was reconciled to `confirmed`, `false` otherwise.
 */
export async function reconcilePendingOrder(
  order: any,
  trigger = "dual_ack:timeout_reconciled",
): Promise<boolean> {
  if (!order || order.status !== "pending_confirmation") {
    return false;
  }

  const candidateRefs = Array.from(
    new Set(
      [
        order.paymentSessionId,
        order.reservationId,
        order._id?.toString(),
        order.taxCalculationId,
      ].filter((ref): ref is string => Boolean(ref)),
    ),
  );

  let invSettled = order.inventoryStatus === "sold";
  let taxSettled = !order.taxCalculationId || order.taxStatus === "completed";
  let discoveredInv = false;
  let discoveredTax = false;

  for (const ref of candidateRefs) {
    if (!invSettled) {
      const invAck = await consumeEarlyAck("inventory", ref);
      if (invAck === "sold") {
        invSettled = true;
        discoveredInv = true;
      }
    }
    if (!taxSettled) {
      const taxAck = await consumeEarlyAck("tax", ref);
      if (taxAck) {
        taxSettled = true;
        discoveredTax = true;
      }
    }
  }

  if (discoveredInv || discoveredTax) {
    const setFields: Record<string, unknown> = {};
    const historyEntries: Array<{
      state: string;
      trigger: string;
      timestamp: Date;
    }> = [];

    if (discoveredInv) {
      setFields.inventoryStatus = "sold";
      historyEntries.push({
        state: "pending_confirmation",
        trigger: "early_ack:inventory.stock.sold",
        timestamp: new Date(),
      });
    }
    if (discoveredTax) {
      setFields.taxStatus = "completed";
      historyEntries.push({
        state: "pending_confirmation",
        trigger: "early_ack:tax.calculation.completed",
        timestamp: new Date(),
      });
    }

    await Order.findOneAndUpdate(
      { _id: order._id, status: "pending_confirmation" },
      {
        $set: setFields,
        $push: { sagaHistory: { $each: historyEntries } },
      },
      { new: true },
    );
  }

  if (invSettled && taxSettled) {
    const confirmed = await tryAtomicConfirmOrder(order._id, trigger);
    return Boolean(confirmed);
  }

  return false;
}

/**
 * 1. Initial Saga Phase: Create Order in PENDING_CONFIRMATION upon payment.successful
 */
export const createOrder = async (orderPayload: any) => {
  const sessionId = orderPayload.sessionId || orderPayload.referenceId || null;
  const reservationId = orderPayload.reservationId || null;

  try {
    // Fast-path idempotency check before insert
    if (sessionId) {
      const existing = await Order.findOne({ paymentSessionId: sessionId });
      if (existing) {
        logger.info(
          `Order already exists for paymentSessionId: ${sessionId} (Order ID: ${existing._id})`,
        );
        return existing;
      }
    }

    const hasTaxCalculation = Boolean(orderPayload.taxCalculationId);

    const orderDoc = {
      userId: orderPayload.userId,
      email: orderPayload.email,
      amount: orderPayload.amount,
      taxAmount: orderPayload.taxAmount ?? 0,
      taxCalculationId: orderPayload.taxCalculationId ?? null,
      taxStatus: hasTaxCalculation ? "pending" : "completed",
      inventoryStatus: "pending",
      status: "pending_confirmation",
      paymentMethod: orderPayload.paymentMethod || "card",
      isCod: orderPayload.isCod || false,
      sellerId: orderPayload.sellerId || null,
      vendorId: orderPayload.vendorId || null,
      carrier: orderPayload.carrier || "custom",
      trackingNumber: null,
      paymentSessionId: sessionId,
      reservationId: reservationId,
      refundId: null,
      sagaHistory: [
        {
          state: "pending_confirmation",
          trigger: "payment.successful",
          timestamp: new Date(),
        },
      ],
      shippingAddress: orderPayload.shippingAddress || null,
      products: orderPayload.products || [],
    };

    const newOrder = new Order(orderDoc);

    // Atomic sharded-safe idempotency claim via unsharded OrderIdempotency._id = paymentSessionId
    let claimedIdempotency = false;
    if (sessionId) {
      try {
        await OrderIdempotency.create({
          _id: sessionId,
          orderId: newOrder._id.toString(),
          userId: String(orderPayload.userId || ""),
        });
        claimedIdempotency = true;
      } catch (claimErr) {
        if (isDuplicateKeyError(claimErr)) {
          const existing = await Order.findOne({ paymentSessionId: sessionId });
          if (existing) {
            logger.info(
              `Deduplicated concurrent order creation via OrderIdempotency for paymentSessionId: ${sessionId} (Order ID: ${existing._id})`,
            );
            return existing;
          }
        }
        throw claimErr;
      }
    }

    let savedOrder: any;
    try {
      const { result } = await measureAsync("db.order.save", async () => {
        return await newOrder.save();
      });
      savedOrder = result;
    } catch (saveErr) {
      if (claimedIdempotency && sessionId) {
        await OrderIdempotency.deleteOne({ _id: sessionId }).catch(() => {});
      }
      if (sessionId && isDuplicateKeyError(saveErr)) {
        const existing = await Order.findOne({ paymentSessionId: sessionId });
        if (existing) {
          logger.info(
            `Deduplicated concurrent order creation for paymentSessionId: ${sessionId} (Order ID: ${existing._id})`,
          );
          return existing;
        }
      }
      throw saveErr;
    }

    logger.info(
      `Order initialized in PENDING_CONFIRMATION with ID: ${savedOrder._id} (TaxStatus: ${orderDoc.taxStatus}, InvStatus: pending)`,
    );

    // Reconcile any durable early ACKs that arrived from Kafka before MongoDB persisted the order
    const earlyRefs = Array.from(
      new Set(
        [
          sessionId,
          reservationId,
          savedOrder._id.toString(),
          savedOrder.taxCalculationId,
        ].filter((ref): ref is string => Boolean(ref)),
      ),
    );
    let earlyInvSold = false;
    let earlyTaxCompleted = false;

    for (const ref of earlyRefs) {
      if (!earlyInvSold) {
        const invAck = await consumeEarlyAck("inventory", ref);
        if (invAck === "sold") earlyInvSold = true;
      }
      if (!earlyTaxCompleted) {
        const taxAck = await consumeEarlyAck("tax", ref);
        if (taxAck) earlyTaxCompleted = true;
      }
    }

    if (earlyInvSold || earlyTaxCompleted) {
      const setFields: Record<string, unknown> = {};
      const historyEntries: Array<{
        state: string;
        trigger: string;
        timestamp: Date;
      }> = [];

      if (earlyInvSold) {
        setFields.inventoryStatus = "sold";
        historyEntries.push({
          state: "pending_confirmation",
          trigger: "early_ack:inventory.stock.sold",
          timestamp: new Date(),
        });
      }

      if (earlyTaxCompleted) {
        setFields.taxStatus = "completed";
        historyEntries.push({
          state: "pending_confirmation",
          trigger: "early_ack:tax.calculation.completed",
          timestamp: new Date(),
        });
      }

      const updated = await Order.findOneAndUpdate(
        { _id: savedOrder._id, status: "pending_confirmation" },
        {
          $set: setFields,
          $push: { sagaHistory: { $each: historyEntries } },
        },
        { new: true },
      );
      if (updated) {
        savedOrder = updated;
      }
    }

    const isTaxSettled =
      !(savedOrder as any).taxCalculationId ||
      (savedOrder as any).taxStatus === "completed";
    const isInvSettled = (savedOrder as any).inventoryStatus === "sold";

    if (isTaxSettled && isInvSettled) {
      const confirmed = await tryAtomicConfirmOrder(
        savedOrder._id,
        "dual_ack:early_reconciled",
      );
      if (confirmed) {
        savedOrder = confirmed;
      }
    }

    await dispatchViaOutbox("order.created", {
      orderId: savedOrder._id.toString(),
      userId: savedOrder.userId,
      cartId: orderPayload.cartId || null,
      reservationId: reservationId,
      paymentSessionId: sessionId,
      couponCode: orderPayload.couponCode || null,
      taxCalculationId: savedOrder.taxCalculationId || null,
      taxAmount: savedOrder.taxAmount ?? 0,
      email: savedOrder.email,
      deviceFingerprint: orderPayload.deviceFingerprint || null,
      amount: savedOrder.amount,
      status: savedOrder.status,
      products: savedOrder.products,
    });

    return savedOrder;
  } catch (error) {
    captureError(error, {
      serviceName: "order-service",
      logger,
      context: "createOrder",
    });
    throw error;
  }
};

/**
 * 2. Saga Confirmation Phase: Handle inventory-service confirmation (PostgreSQL)
 */
export const confirmOrder = async (inventorySoldPayload: any) => {
  const { reservationId, referenceId } = inventorySoldPayload;
  logger.info(
    `Received inventory confirmation for reservation: ${reservationId}, reference: ${referenceId}`,
  );

  try {
    const baseFilter = reservationId
      ? { reservationId }
      : { paymentSessionId: referenceId };
    const query = { ...baseFilter, status: "pending_confirmation" };

    const order = await findOrderWithRetry(query);
    if (!order) {
      // Check whether the order already moved past pending_confirmation (duplicate delivery)
      const existingAnyState = await Order.findOne(baseFilter);
      if (existingAnyState) {
        logger.info(
          `Order ${existingAnyState._id} is already in status "${existingAnyState.status}"; ignoring duplicate inventory.stock.sold event`,
        );
        return;
      }

      logger.info(
        `No order found yet matching reservation ${reservationId} or reference ${referenceId}; durably recording early inventory ACK`,
      );
      const earlyRef = reservationId || referenceId;
      if (earlyRef) {
        await recordEarlyAck(
          "inventory",
          earlyRef,
          "sold",
          inventorySoldPayload as Record<string, unknown>,
        );
      }
      return;
    }

    const updatedOrder = await Order.findOneAndUpdate(
      { _id: order._id, status: "pending_confirmation" },
      {
        $set: { inventoryStatus: "sold" },
        $push: {
          sagaHistory: {
            state: "pending_confirmation",
            trigger: "inventory.stock.sold",
            timestamp: new Date(),
          },
        },
      },
      { new: true },
    );

    if (!updatedOrder) {
      logger.info(
        `Order ${order._id} transitioned concurrently out of pending_confirmation; skipping inventory update`,
      );
      return;
    }

    // Dual-ACK check: Has tax settled (or does not require tax)?
    const isTaxSettled =
      !(updatedOrder as any).taxCalculationId ||
      (updatedOrder as any).taxStatus === "completed";

    if (isTaxSettled) {
      await tryAtomicConfirmOrder(updatedOrder._id, "inventory.stock.sold");
    } else {
      logger.info(
        `Order ${updatedOrder._id} inventory sold; waiting for tax calculation confirmation.`,
      );
    }
  } catch (err) {
    captureError(err, {
      serviceName: "order-service",
      logger,
      context: "confirmOrder",
    });
    throw err;
  }
};

/**
 * 3. Saga Confirmation Phase: Handle tax-service confirmation (MySQL)
 */
export const handleTaxCompleted = async (
  taxPayload: TaxCalculationCompletedEventPayload,
) => {
  const { calculationId, referenceId } = taxPayload;
  logger.info(
    `Received tax settlement for calculation: ${calculationId}, reference: ${referenceId}`,
  );

  try {
    const baseFilter = referenceId
      ? { _id: referenceId }
      : { taxCalculationId: calculationId };
    const query = { ...baseFilter, status: "pending_confirmation" };

    const order = await findOrderWithRetry(query);
    if (!order) {
      const existingAnyState = await Order.findOne(baseFilter);
      if (existingAnyState) {
        logger.info(
          `Order ${existingAnyState._id} is already in status "${existingAnyState.status}"; ignoring duplicate tax.calculation.completed event`,
        );
        return;
      }

      logger.info(
        `No order found yet matching tax calculation ${calculationId} / reference ${referenceId}; durably recording early tax ACK`,
      );
      const earlyRef = referenceId || calculationId;
      if (earlyRef) {
        await recordEarlyAck(
          "tax",
          earlyRef,
          calculationId,
          taxPayload as unknown as Record<string, unknown>,
        );
      }
      return;
    }

    const updatedOrder = await Order.findOneAndUpdate(
      { _id: order._id, status: "pending_confirmation" },
      {
        $set: { taxStatus: "completed" },
        $push: {
          sagaHistory: {
            state: "pending_confirmation",
            trigger: "tax.calculation.completed",
            timestamp: new Date(),
          },
        },
      },
      { new: true },
    );

    if (!updatedOrder) {
      logger.info(
        `Order ${order._id} transitioned concurrently out of pending_confirmation; skipping tax update`,
      );
      return;
    }

    // Dual-ACK check: Has inventory sold?
    const isInventorySold = (updatedOrder as any).inventoryStatus === "sold";

    if (isInventorySold) {
      await tryAtomicConfirmOrder(
        updatedOrder._id,
        "tax.calculation.completed",
      );
    } else {
      logger.info(
        `Order ${updatedOrder._id} tax settled; waiting for inventory stock sale.`,
      );
    }
  } catch (err) {
    captureError(err, {
      serviceName: "order-service",
      logger,
      context: "handleTaxCompleted",
    });
    throw err;
  }
};

/**
 * 4. Saga Compensation Phase: Handle tax calculation failure (MySQL)
 */
export const handleTaxFailed = async (
  taxFailedPayload: TaxCalculationFailedEventPayload,
) => {
  const { calculationId, referenceId, error } = taxFailedPayload;
  logger.warn(
    `Triggering Saga compensation for failed tax calculation: ${calculationId}, reference: ${referenceId} (${error})`,
  );

  try {
    const query = referenceId
      ? { _id: referenceId, status: "pending_confirmation" }
      : { taxCalculationId: calculationId, status: "pending_confirmation" };

    const order = await Order.findOneAndUpdate(
      query,
      {
        $set: {
          status: "cancelled_tax_mismatch",
          taxStatus: "failed",
        },
        $push: {
          sagaHistory: {
            state: "cancelled_tax_mismatch",
            trigger: "tax.calculation.failed",
            error: error || "Tax calculation snapshot failed or mismatched",
            timestamp: new Date(),
          },
        },
      },
      { new: true },
    );
    if (!order) {
      logger.info(
        `No pending_confirmation order found to compensate for tax failure ${calculationId} / ${referenceId}`,
      );
      return;
    }

    logger.warn(
      `Order ${order._id} cancelled due to tax mismatch. Emitting refund and compensating releases...`,
    );

    // 1. Emit Stripe refund request
    const refundPayload: PaymentRefundRequestedPayload = {
      orderId: order._id.toString(),
      paymentSessionId: (order as any).paymentSessionId,
      amount: order.amount,
      reason: `Tax calculation verification failed: ${error}`,
      userId: order.userId,
      requestedAt: new Date().toISOString(),
    };
    await dispatchViaOutbox(
      "payment.refund.requested",
      refundPayload as unknown as Record<string, unknown>,
    );

    // 2. Emit order.cancelled
    const cancelledPayload: OrderCancelledPayload = {
      orderId: order._id.toString(),
      userId: order.userId,
      reason: `Tax calculation verification failed: ${error}`,
      cancelledAt: new Date().toISOString(),
    };
    await dispatchViaOutbox(
      "order.cancelled",
      cancelledPayload as unknown as Record<string, unknown>,
    );

    // 3. Compensate PostgreSQL inventory (release reservation/stock)
    const invCancelPayload: InventoryReservationCancelledPayload = {
      orderId: order._id.toString(),
      reservationId: (order as any).reservationId,
      referenceId: (order as any).paymentSessionId,
      reason: `Order cancelled due to tax mismatch: ${error}`,
      cancelledAt: new Date().toISOString(),
    };
    await dispatchViaOutbox(
      "inventory.reservation.cancelled",
      invCancelPayload as unknown as Record<string, unknown>,
    );
  } catch (err) {
    captureError(err, {
      serviceName: "order-service",
      logger,
      context: "handleTaxFailed",
    });
    throw err;
  }
};

/**
 * 5. Saga Compensation Phase: Cancel order and request refund if inventory reservation failed
 */
export const cancelOutOfStockOrder = async (failedPayload: any) => {
  const { reservationId, referenceId, orderId, reason, details } =
    failedPayload;
  logger.warn(
    `Triggering Saga compensation for failed reservation: ${reservationId}, reference: ${referenceId}, order: ${orderId} (${reason})`,
  );

  try {
    const query = orderId
      ? { _id: orderId, status: "pending_confirmation" }
      : reservationId
        ? { reservationId, status: "pending_confirmation" }
        : { paymentSessionId: referenceId, status: "pending_confirmation" };

    const order = await Order.findOneAndUpdate(
      query,
      {
        $set: {
          status: "cancelled_out_of_stock",
          inventoryStatus: "failed",
        },
        $push: {
          sagaHistory: {
            state: "cancelled_out_of_stock",
            trigger: "inventory.reservation.failed",
            error: details || reason,
            timestamp: new Date(),
          },
        },
      },
      { new: true },
    );
    if (!order) {
      logger.info(
        `No pending_confirmation order found to compensate for reservation ${reservationId} or order ${orderId}`,
      );
      return;
    }

    logger.warn(
      `Order ${order._id} cancelled due to out-of-stock. Emitting refund, order.cancelled, and tax void...`,
    );

    // 1. Emit refund request
    const refundPayload: PaymentRefundRequestedPayload = {
      orderId: order._id.toString(),
      paymentSessionId: (order as any).paymentSessionId || referenceId,
      amount: order.amount,
      reason: details || `Stock reservation failed: ${reason}`,
      userId: order.userId,
      requestedAt: new Date().toISOString(),
    };
    await dispatchViaOutbox(
      "payment.refund.requested",
      refundPayload as unknown as Record<string, unknown>,
    );

    // 2. Emit order.cancelled
    const cancelledPayload: OrderCancelledPayload = {
      orderId: order._id.toString(),
      userId: order.userId,
      reason: details || `Stock reservation failed: ${reason}`,
      cancelledAt: new Date().toISOString(),
    };
    await dispatchViaOutbox(
      "order.cancelled",
      cancelledPayload as unknown as Record<string, unknown>,
    );

    // 3. Compensate MySQL tax calculation (void calculation snapshot)
    if ((order as any).taxCalculationId) {
      const taxVoidPayload: TaxCalculationVoidedEventPayload = {
        calculationId: (order as any).taxCalculationId,
        referenceId: order._id.toString(),
        referenceType: "voided",
        reason: details || `Inventory reservation failed: ${reason}`,
        voidedAt: new Date().toISOString(),
      };
      await dispatchViaOutbox(
        "tax.calculation.voided",
        taxVoidPayload as unknown as Record<string, unknown>,
      );
    }
  } catch (err) {
    captureError(err, {
      serviceName: "order-service",
      logger,
      context: "cancelOutOfStockOrder",
    });
    throw err;
  }
};

/**
 * 5b. Saga Compensation Phase: Handle payment failure from Stripe session expiration or card decline
 */
export const handlePaymentFailed = async (failedPayload: any) => {
  const { sessionId, paymentIntentId, referenceId, reservationId, reason } =
    failedPayload;
  const ref = reservationId || sessionId || referenceId || paymentIntentId;
  logger.warn(
    `Processing payment.failed saga compensation for ref: ${ref} (${reason})`,
  );

  try {
    const query = reservationId
      ? { reservationId, status: "pending_confirmation" }
      : { paymentSessionId: ref, status: "pending_confirmation" };

    const order = await Order.findOneAndUpdate(
      query,
      {
        $set: { status: "failed" },
        $push: {
          sagaHistory: {
            state: "failed",
            trigger: "payment.failed",
            error: reason || "Payment authorization failed or session expired",
            timestamp: new Date(),
          },
        },
      },
      { new: true },
    );
    if (!order) {
      logger.info(
        `No pending_confirmation order found matching payment.failed ref: ${ref}`,
      );
      return;
    }

    logger.warn(
      `Order ${order._id} transitioned to failed due to payment.failed event. Emitting order.cancelled...`,
    );

    // Emit order.cancelled to compensate downstream inventory & tax
    const cancelledPayload: OrderCancelledPayload = {
      orderId: order._id.toString(),
      userId: order.userId,
      reason: reason || "Payment failed or expired",
      cancelledAt: new Date().toISOString(),
    };
    await dispatchViaOutbox(
      "order.cancelled",
      cancelledPayload as unknown as Record<string, unknown>,
    );
  } catch (err) {
    captureError(err, {
      serviceName: "order-service",
      logger,
      context: "handlePaymentFailed",
    });
    throw err;
  }
};

/**
 * 6. Saga Terminal Phase: Mark order as refunded once Stripe refund succeeds
 */
export const markOrderRefunded = async (refundPayload: any) => {
  const { orderId, refundId, paymentSessionId } = refundPayload;
  try {
    const query = orderId ? { _id: orderId } : { paymentSessionId };

    const order = await Order.findOneAndUpdate(
      { ...query, status: { $ne: "refunded" } },
      {
        $set: { status: "refunded", refundId },
        $push: {
          sagaHistory: {
            state: "refunded",
            trigger: "payment.refund.completed",
            timestamp: new Date(),
          },
        },
      },
      { new: true },
    );
    if (order) {
      logger.info(
        `Order ${order._id} marked REFUNDED with refund ID: ${refundId}`,
      );
    }
  } catch (err) {
    captureError(err, {
      serviceName: "order-service",
      logger,
      context: "markOrderRefunded",
    });
    throw err;
  }
};

/**
 * 7. Saga Resilience: Sweeper for pending_confirmation orders that timed out.
 *
 * Before triggering compensation/refund, reconciles each stuck order against
 * durable early saga ACKs (`SagaEarlyAck`) so a paid order whose inventory and
 * tax confirmations already arrived is promoted to `confirmed` rather than
 * erroneously cancelled.
 *
 * Protected by distributed cluster locking so horizontally scaled replicas
 * never process the same timed-out saga simultaneously.
 */
export const processPendingConfirmationTimeouts = async (
  timeoutMs = 60000,
  workerId = OUTBOX_WORKER_ID,
  options?: { bypassClusterLock?: boolean },
): Promise<number> => {
  const executeSweep = async () => {
    const threshold = new Date(Date.now() - timeoutMs);
    const stuckOrders = await Order.find({
      status: "pending_confirmation",
      createdAt: { $lte: threshold },
    });

    if (stuckOrders.length === 0) return 0;

    logger.warn(
      `Found ${stuckOrders.length} pending_confirmation orders timed out past ${timeoutMs}ms`,
    );

    for (const order of stuckOrders) {
      const reconciled = await reconcilePendingOrder(
        order,
        "dual_ack:timeout_reconciled",
      );
      if (reconciled) {
        logger.info(
          `Reconciled timed-out order ${order._id} to CONFIRMED from durable saga ACKs; skipping refund/cancellation`,
        );
        continue;
      }

      await cancelOutOfStockOrder({
        orderId: order._id.toString(),
        reservationId: (order as any).reservationId,
        referenceId: (order as any).paymentSessionId,
        reason: "TIMEOUT",
        details: `Dual-ACK confirmation timed out after ${timeoutMs / 1000}s`,
      });
    }

    return stuckOrders.length;
  };

  if (options?.bypassClusterLock) {
    return await executeSweep();
  }

  const result = await withClusterLock(
    redis.client,
    "order:saga:timeout:sweeper:leader",
    workerId,
    executeSweep,
    { ttlMs: 25_000 },
  );

  return result ?? 0;
};

export const startPendingConfirmationTimeoutSweeper = (
  intervalMs = 30000,
  timeoutMs = 60000,
): NodeJS.Timeout => {
  const timer = setInterval(async () => {
    try {
      await processPendingConfirmationTimeouts(timeoutMs);
    } catch (err) {
      logger.error(
        "Error executing pending confirmation timeout sweeper:",
        err,
      );
    }
  }, intervalMs);
  timer.unref();
  return timer;
};

/**
 * 8. Saga Fraud Quarantine: Handle fraud.risk.detected with BLOCK decision or critical score
 */
export const handleFraudDetected = async (fraudPayload: any) => {
  const { entityId, workflow, decision, riskScore, triggeredRules, reason } =
    fraudPayload || {};

  if (workflow !== "ORDER_CHECKOUT" && workflow !== "ORDER") {
    return;
  }
  if (
    decision !== "BLOCK" &&
    (typeof riskScore === "number" ? riskScore < 80 : true)
  ) {
    return;
  }

  logger.warn(
    `Received critical fraud alert for order ${entityId}: riskScore=${riskScore}, decision=${decision}. Quarantining order...`,
  );

  try {
    const order = await Order.findOneAndUpdate(
      {
        _id: entityId,
        status: { $nin: ["cancelled", "fraud_blocked"] },
      },
      {
        $set: { status: "fraud_blocked" },
        $push: {
          sagaHistory: {
            state: "fraud_blocked",
            trigger: "fraud.risk.detected",
            error: `Fraud risk detected (score=${riskScore}): ${triggeredRules?.join(", ") || reason || "High risk"}`,
            timestamp: new Date(),
          },
        },
      },
      { new: true },
    );
    if (!order) return;

    logger.warn(`Order ${order._id} quarantined and marked fraud_blocked.`);

    // If prepaid, emit refund request
    if ((order as any).paymentSessionId && !order.isCod) {
      const refundPayload: PaymentRefundRequestedPayload = {
        orderId: order._id.toString(),
        paymentSessionId: (order as any).paymentSessionId,
        amount: order.amount,
        reason: "Order quarantined due to critical fraud detection",
        userId: order.userId,
        requestedAt: new Date().toISOString(),
      };
      await dispatchViaOutbox(
        "payment.refund.requested",
        refundPayload as unknown as Record<string, unknown>,
      );
    }

    // Release inventory reservation if present
    if ((order as any).reservationId) {
      const invCancelPayload: InventoryReservationCancelledPayload = {
        orderId: order._id.toString(),
        reservationId: (order as any).reservationId,
        referenceId: (order as any).paymentSessionId,
        reason: "Order cancelled due to critical fraud detection",
        cancelledAt: new Date().toISOString(),
      };
      await dispatchViaOutbox(
        "inventory.reservation.cancelled",
        invCancelPayload as unknown as Record<string, unknown>,
      );
    }

    // Emit order.cancelled
    const cancelledPayload: OrderCancelledPayload = {
      orderId: order._id.toString(),
      userId: order.userId,
      reason: "Order blocked by fraud detection engine",
      cancelledAt: new Date().toISOString(),
    };
    await dispatchViaOutbox(
      "order.cancelled",
      cancelledPayload as unknown as Record<string, unknown>,
    );
  } catch (err) {
    captureError(err, {
      serviceName: "order-service",
      logger,
      context: "handleFraudDetected",
    });
    throw err;
  }
};
