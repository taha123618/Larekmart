import type { QueryFilter } from "mongoose";
import {
  Order,
  OutboxEvent,
  SagaEarlyAck,
  type OrderSchemaType,
} from "@repo/order-db";
import { createLogger } from "@repo/monitoring";
import { dispatchViaOutbox } from "../outbox/outbox-relay.js";
import {
  reconcileMissingConfirmedOutboxEvents,
  reconcilePendingOrder,
} from "./order.js";

const logger = createLogger("order-service:reconciliation");

export interface ReconciliationSweepReport {
  timestamp: string;
  repairedConfirmedOutboxCount: number;
  reconciledPendingOrdersCount: number;
  releasedExpiredAckClaimsCount: number;
  repairedStuckRefundsCount: number;
  orphanEarlyAcksDetected: number;
}

export interface ReconciliationStatusSnapshot {
  timestamp: string;
  stuckPendingConfirmationOrders: number;
  confirmedMissingOutboxOrders: number;
  stuckRefundRequestedOrders: number;
  expiredEarlyAckClaims: number;
  orphanEarlyAcks: number;
  healthy: boolean;
}

const DEFAULT_PENDING_SLA_MS = 60_000;
const DEFAULT_REFUND_SLA_MS = 5 * 60_000;
const DEFAULT_ORPHAN_ACK_AGE_MS = 10 * 60_000;

async function resolveQueryResult<T>(
  queryOrPromise: any,
  limit?: number,
): Promise<T[]> {
  if (queryOrPromise && typeof queryOrPromise.limit === "function" && limit) {
    return (await queryOrPromise.limit(limit)) as T[];
  }
  const res = await queryOrPromise;
  return Array.isArray(res) ? (res as T[]) : [];
}

/**
 * Releases expired `SagaEarlyAck` claims left behind by crashed workers so
 * retries and reconciliation sweeps can immediately consume them.
 */
export async function releaseExpiredEarlyAckClaims(
  now = new Date(),
): Promise<number> {
  const res: any = await SagaEarlyAck.updateMany(
    {
      consumedAt: null,
      claimExpiresAt: { $ne: null, $lte: now },
    },
    {
      $set: {
        claimedBy: null,
        claimExpiresAt: null,
      },
    },
  );
  const count = Number(res?.modifiedCount ?? res?.nModified ?? 0);
  if (count > 0) {
    logger.warn(
      `Released ${count} expired SagaEarlyAck claim lease(s) from crashed/stalled workers`,
    );
  }
  return count;
}

/**
 * Detects paid orders stuck in `refund_requested` / `cancelling` beyond SLA that
 * are missing a durable `payment.refund.requested` outbox record and re-dispatches
 * the refund request idempotently.
 */
export async function reconcileStuckRefundRequests(
  refundSlaMs = DEFAULT_REFUND_SLA_MS,
  limit = 50,
): Promise<number> {
  const cutoff = new Date(Date.now() - refundSlaMs);
  const stuckOrders = await resolveQueryResult<any>(
    // Legacy saga statuses ("cancelling", "refund_requested") may exist on older
    // documents even though they are not part of the current OrderStatus enum.
    Order.find({
      status: { $in: ["cancelling", "refund_requested"] },
      paymentSessionId: { $ne: null },
      updatedAt: { $lte: cutoff },
    } as unknown as QueryFilter<OrderSchemaType>),
    limit,
  );

  let repaired = 0;
  for (const order of stuckOrders) {
    const orderIdStr = order._id?.toString();
    if (!orderIdStr || !order.paymentSessionId) continue;

    const existingOutbox = await OutboxEvent.findOne({
      topic: "payment.refund.requested",
      "payload.orderId": orderIdStr,
    });

    if (!existingOutbox) {
      await dispatchViaOutbox("payment.refund.requested", {
        orderId: orderIdStr,
        paymentSessionId: order.paymentSessionId,
        amount: order.amount,
        reason: "RECONCILIATION_STUCK_REFUND_RECOVERY",
        userId: order.userId,
        reconciledAt: new Date().toISOString(),
      });
      repaired++;
      logger.warn(
        `Reconciliation re-dispatched missing payment.refund.requested outbox event for stuck order ${orderIdStr}`,
      );
    }
  }

  return repaired;
}

/**
 * Executes a full financial & checkout-saga reconciliation sweep:
 * 1. Releases expired `SagaEarlyAck` claims from crashed workers.
 * 2. Repairs `confirmed` orders missing their `order.confirmed` outbox record.
 * 3. Reconciles `pending_confirmation` orders whose early ACKs have already arrived.
 * 4. Re-dispatches missing `payment.refund.requested` events for stuck refunds.
 * 5. Detects orphan unconsumed early ACKs older than the checkout window.
 */
export async function runFinancialReconciliationSweep(options?: {
  pendingSlaMs?: number;
  refundSlaMs?: number;
  orphanAckAgeMs?: number;
  limit?: number;
}): Promise<ReconciliationSweepReport> {
  const pendingSlaMs = options?.pendingSlaMs ?? DEFAULT_PENDING_SLA_MS;
  const refundSlaMs = options?.refundSlaMs ?? DEFAULT_REFUND_SLA_MS;
  const orphanAckAgeMs = options?.orphanAckAgeMs ?? DEFAULT_ORPHAN_ACK_AGE_MS;
  const limit = options?.limit ?? 100;

  const releasedExpiredAckClaimsCount = await releaseExpiredEarlyAckClaims();
  const repairedConfirmedOutboxCount =
    await reconcileMissingConfirmedOutboxEvents(limit);

  const pendingCutoff = new Date(Date.now() - pendingSlaMs);
  const stuckPending = await resolveQueryResult<any>(
    Order.find({
      status: "pending_confirmation",
      createdAt: { $lte: pendingCutoff },
    }),
    limit,
  );

  let reconciledPendingOrdersCount = 0;
  for (const order of stuckPending) {
    const reconciled = await reconcilePendingOrder(
      order,
      "dual_ack:reconciliation_sweep",
    );
    if (reconciled) {
      reconciledPendingOrdersCount++;
    }
  }

  const repairedStuckRefundsCount = await reconcileStuckRefundRequests(
    refundSlaMs,
    limit,
  );

  const orphanCutoff = new Date(Date.now() - orphanAckAgeMs);
  const orphanEarlyAcksDetected = await SagaEarlyAck.countDocuments({
    consumedAt: null,
    receivedAt: { $lte: orphanCutoff },
  });

  if (orphanEarlyAcksDetected > 0) {
    logger.warn(
      `Detected ${orphanEarlyAcksDetected} orphan unconsumed SagaEarlyAck record(s) older than ${orphanAckAgeMs}ms`,
    );
  }

  return {
    timestamp: new Date().toISOString(),
    repairedConfirmedOutboxCount,
    reconciledPendingOrdersCount,
    releasedExpiredAckClaimsCount,
    repairedStuckRefundsCount,
    orphanEarlyAcksDetected,
  };
}

/**
 * Returns a read-only operational health snapshot of financial & saga
 * reconciliation invariants for Admin inspection and SLO alerting.
 */
export async function getReconciliationStatusSnapshot(): Promise<ReconciliationStatusSnapshot> {
  const now = new Date();
  const pendingCutoff = new Date(now.getTime() - DEFAULT_PENDING_SLA_MS);
  const refundCutoff = new Date(now.getTime() - DEFAULT_REFUND_SLA_MS);
  const orphanCutoff = new Date(now.getTime() - DEFAULT_ORPHAN_ACK_AGE_MS);

  const [
    stuckPendingConfirmationOrders,
    confirmedMissingOutboxOrders,
    stuckRefundRequestedOrders,
    expiredEarlyAckClaims,
    orphanEarlyAcks,
  ] = await Promise.all([
    Order.countDocuments({
      status: "pending_confirmation",
      createdAt: { $lte: pendingCutoff },
    }),
    Order.countDocuments({
      status: "confirmed",
      confirmedOutboxDispatched: false,
    }),
    Order.countDocuments({
      status: { $in: ["cancelling", "refund_requested"] },
      updatedAt: { $lte: refundCutoff },
    } as unknown as QueryFilter<OrderSchemaType>),
    SagaEarlyAck.countDocuments({
      consumedAt: null,
      claimExpiresAt: { $ne: null, $lte: now },
    }),
    SagaEarlyAck.countDocuments({
      consumedAt: null,
      receivedAt: { $lte: orphanCutoff },
    }),
  ]);

  const healthy =
    stuckPendingConfirmationOrders === 0 &&
    confirmedMissingOutboxOrders === 0 &&
    stuckRefundRequestedOrders === 0 &&
    expiredEarlyAckClaims === 0 &&
    orphanEarlyAcks === 0;

  return {
    timestamp: now.toISOString(),
    stuckPendingConfirmationOrders,
    confirmedMissingOutboxOrders,
    stuckRefundRequestedOrders,
    expiredEarlyAckClaims,
    orphanEarlyAcks,
    healthy,
  };
}
