import os from "node:os";
import { randomUUID } from "node:crypto";
import { withClusterLock } from "@repo/redis";
import { reservationRepository } from "../repositories/reservation.repository.js";
import { stateRedis } from "../utils/redis.js";
import { logger } from "../observability/metrics.js";

const EXPIRY_LOCK_KEY = "promotion:reservation-expiry:worker:lock";
const EXPIRY_WORKER_ID = `${process.env.HOSTNAME || os.hostname() || "promotion-worker"}:${process.pid}:${randomUUID().slice(0, 8)}`;

/**
 * Periodically releases reservations that passed their TTL.
 * Uses a State Redis cluster lock so only one replica sweeps per interval.
 */
export function startReservationExpiryWorker(intervalMs = 60000): () => void {
  const lockTtlMs = Math.max(15_000, Math.min(intervalMs - 5_000, 45_000));

  const interval = setInterval(async () => {
    try {
      await withClusterLock(
        stateRedis.client,
        EXPIRY_LOCK_KEY,
        EXPIRY_WORKER_ID,
        async () => {
          const released =
            await reservationRepository.releaseExpiredReservations();
          if (released > 0) {
            logger.info(
              `[ExpiryWorker] Released ${released} expired promotion reservations`,
            );
          }
        },
        { ttlMs: lockTtlMs },
      );
    } catch (error) {
      logger.error("[ExpiryWorker] Error releasing expired reservations:", {
        error,
      });
    }
  }, intervalMs);

  return () => clearInterval(interval);
}
