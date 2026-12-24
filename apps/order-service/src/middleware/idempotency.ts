import type { FastifyRequest, FastifyReply } from "fastify";
import {
  acquireIdempotencyLock,
  commitIdempotencyResponse,
  releaseIdempotencyLock,
  renewIdempotencyLease,
  computeRequestHash,
  type IdempotentResponse,
} from "@repo/redis";
import { redis } from "../utils/redis.js";
import { logger } from "../observability/metrics.js";

export interface IdempotencyHandlerOptions {
  /** Prefix for the Redis key, e.g. 'order:cod:' (default: 'order:idemp:') */
  prefix?: string;
  /** Lock TTL in ms while processing mutation (default: 10,000ms / 10s strict threshold) */
  lockTtlMs?: number;
  /** Retention TTL in sec for completed result (default: 86,400s / 24 hours) */
  retentionTtlSec?: number;
}

/**
 * Executes a mutation handler within a distributed idempotency envelope.
 *
 * 1. Inspects request header `idempotency-key` (or `Idempotency-Key`).
 * 2. If absent, executes normally without caching.
 * 3. If present:
 *    - Acquires atomic Redis lock (`SET NX PX`).
 *    - If already completed: replays cached response with `Idempotent-Replayed: true`.
 *    - If currently in-flight: returns 409 Conflict.
 *    - If acquired: executes `handler()`.
 *      - On success: commits response to Redis and sends it.
 *      - On failure: releases lock in Redis and re-throws error so client can retry.
 */
export async function executeWithIdempotency<T>(
  request: FastifyRequest,
  reply: FastifyReply,
  handler: () => Promise<{ statusCode: number; data: T }>,
  options: IdempotencyHandlerOptions = {},
): Promise<FastifyReply> {
  const rawKey =
    (request.headers["idempotency-key"] as string | undefined) ||
    (request.headers["Idempotency-Key"] as string | undefined);

  if (!rawKey || typeof rawKey !== "string" || rawKey.trim().length === 0) {
    // No idempotency key provided; pass through
    const result = await handler();
    return reply.status(result.statusCode).send(result.data);
  }

  const userId = (request as any).userId;
  const prefix = options.prefix ?? "idemp:";
  // Scope key to tenant:user:operation:key to prevent cross-user collision
  const redisKey = redis.keys.simple(`${prefix}:${userId}:${rawKey.trim()}`);
  const requestHash = computeRequestHash(request.body ?? {});

  const lockResult = await acquireIdempotencyLock(redis.client, redisKey, {
    lockTtlMs: options.lockTtlMs ?? 10000,
    retentionTtlSec: options.retentionTtlSec ?? 86400,
    requestHash,
  });

  // Handle Redis error: do not continue without a lock
  if (lockResult.status === "error") {
    logger.error("Idempotency lock Redis error", {
      key: rawKey,
      error: lockResult.message,
    });
    return reply.status(503).send({
      message: "Idempotency service unavailable, please retry",
      statusCode: 503,
    });
  }

  if (lockResult.status === "replayed") {
    logger.info("Replaying cached idempotent response", {
      key: rawKey,
      statusCode: lockResult.response.statusCode,
    });
    return reply
      .header("Idempotent-Replayed", "true")
      .status(lockResult.response.statusCode)
      .send(lockResult.response.body);
  }

  if (lockResult.status === "conflict") {
    logger.warn("Idempotency conflict: mutation currently in-flight", {
      key: rawKey,
    });
    return reply.status(409).send({
      message: lockResult.message,
      statusCode: 409,
      idempotencyKey: rawKey,
    });
  }

  // Lock acquired: execute mutation handler with lock owner token for fencing
  const ownerToken = lockResult.ownerToken;
  const lockTtlMs = options.lockTtlMs ?? 10000;
  // Renew the lease while the handler runs so a long-running mutation does not
  // lose its lock and allow a second request to begin the same operation.
  const renewalInterval = Math.max(1000, Math.floor(lockTtlMs / 2));
  const renewalTimer = setInterval(() => {
    void renewIdempotencyLease(redis.client, redisKey, ownerToken, lockTtlMs);
  }, renewalInterval);

  try {
    const result = await handler();

    // Commit completed response to Redis with lock owner token for fencing
    const responsePayload: IdempotentResponse = {
      statusCode: result.statusCode,
      body: result.data,
    };

    const committed = await commitIdempotencyResponse(
      redis.client,
      redisKey,
      responsePayload,
      {
        retentionTtlSec: options.retentionTtlSec ?? 86400,
        ownerToken,
        requestHash,
      },
    );
    if (!committed) {
      logger.error(
        "Failed to commit idempotent response or lost lock ownership",
        {
          key: rawKey,
        },
      );
    }

    clearInterval(renewalTimer);
    return reply.status(result.statusCode).send(result.data);
  } catch (error: unknown) {
    clearInterval(renewalTimer);
    // Release lock so client can legitimately retry the failed mutation
    await releaseIdempotencyLock(redis.client, redisKey, { ownerToken });
    if (
      error &&
      typeof error === "object" &&
      "statusCode" in error &&
      typeof (error as any).statusCode === "number"
    ) {
      return reply
        .status((error as any).statusCode)
        .send({ message: (error as any).message });
    }
    throw error;
  }
}
