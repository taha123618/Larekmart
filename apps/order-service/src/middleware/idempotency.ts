import { randomUUID } from "node:crypto";
import type { FastifyRequest, FastifyReply } from "fastify";
import {
  acquireIdempotencyLock,
  commitIdempotencyResponse,
  releaseIdempotencyLock,
  startIdempotencyLeaseRenewal,
  computeRequestHash,
  type IdempotentResponse,
} from "@repo/redis";
import { OrderIdempotency, mongoose } from "@repo/order-db";
import { redis } from "../utils/redis.js";
import { logger, idempotencyMetrics } from "../observability/metrics.js";

export interface IdempotencyHandlerOptions {
  /** Prefix for the Redis key, e.g. 'order:cod:' (default: 'order:idemp:') */
  prefix?: string;
  /** Lock TTL in ms while processing mutation (default: 10,000ms / 10s strict threshold) */
  lockTtlMs?: number;
  /** Retention TTL in sec for completed result (default: 86,400s / 24 hours) */
  retentionTtlSec?: number;
  /**
   * When true, requests without an `Idempotency-Key` header are rejected with
   * HTTP 400 instead of executing non-idempotently. Required for critical
   * mutations such as order creation.
   */
  requireKey?: boolean;
  /**
   * When true (default), completed/in-progress responses are also recorded in
   * MongoDB (`OrderIdempotency`) so the uniqueness guarantee survives Redis
   * restarts and lease loss.
   */
  durable?: boolean;
}

/** Age after which an IN_PROGRESS durable claim is considered abandoned. */
const DURABLE_CLAIM_STALE_MS = Number(
  process.env.ORDER_HTTP_IDEMPOTENCY_STALE_MS ?? 60_000,
);

interface DurableIdempotencyRecord {
  _id: string;
  status?: "IN_PROGRESS" | "COMPLETED";
  claimId?: string | null;
  requestHash?: string | null;
  createdAt?: Date;
  response?: IdempotentResponse | null;
}

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === 11000
  );
}

function isDurableStoreReady(): boolean {
  return mongoose.connection.readyState === 1;
}

/**
 * Executes a mutation handler within a distributed idempotency envelope.
 *
 * 1. Inspects request header `idempotency-key` (or `Idempotency-Key`).
 * 2. If absent: executes normally unless `requireKey` is set (then 400).
 * 3. If present:
 *    - Acquires atomic Redis lock (`SET NX PX`).
 *    - If already completed: replays cached response with `Idempotent-Replayed: true`.
 *    - If currently in-flight: returns 409 Conflict.
 *    - Claims a durable MongoDB `OrderIdempotency` record (fenced with a per-attempt
 *      `claimId`) so uniqueness survives Redis restarts and lease loss.
 *    - Renews the Redis lease while the handler runs. If renewal fails the lease is
 *      marked lost and the request fails closed (HTTP 503) instead of pretending
 *      exclusive ownership is still valid.
 *    - On success: commits response to Redis and marks the durable record COMPLETED.
 *    - On failure: releases the Redis lock and deletes the durable IN_PROGRESS claim.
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
    if (options.requireKey) {
      return reply.status(400).send({
        message:
          "Idempotency-Key header is required for this operation",
        statusCode: 400,
      });
    }
    const result = await handler();
    return reply.status(result.statusCode).send(result.data);
  }

  const userId = (request as any).userId;
  const prefix = options.prefix ?? "idemp:";
  // Scope key to tenant:user:operation:key to prevent cross-user collision
  const redisKey = redis.keys.simple(`${prefix}:${userId}:${rawKey.trim()}`);
  const requestHash = computeRequestHash(request.body ?? {});
  const lockTtlMs = options.lockTtlMs ?? 10000;
  const retentionTtlSec = options.retentionTtlSec ?? 86400;

  const lockResult = await acquireIdempotencyLock(redis.client, redisKey, {
    lockTtlMs,
    retentionTtlSec,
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
  const claimId = randomUUID();

  // -------------------------------------------------------------------------
  // Durable uniqueness claim (MongoDB, unsharded deterministic `_id`)
  // -------------------------------------------------------------------------
  const useDurable =
    options.durable !== false && isDurableStoreReady();
  const durableId = `http:${userId ?? "anonymous"}:${rawKey.trim()}`;
  let durableOwned = false;

  if (useDurable) {
    try {
      await OrderIdempotency.create({
        _id: durableId,
        orderId: userId ?? durableId,
        userId: String(userId ?? "anonymous"),
        kind: "http_mutation",
        status: "IN_PROGRESS",
        claimId,
        requestHash,
        createdAt: new Date(),
      });
      durableOwned = true;
    } catch (claimErr) {
      if (!isDuplicateKeyError(claimErr)) {
        logger.error("Durable idempotency claim failed", {
          key: rawKey,
          error: claimErr,
        });
        if (process.env.NODE_ENV === "production") {
          await releaseIdempotencyLock(redis.client, redisKey, { ownerToken });
          return reply.status(503).send({
            message: "Idempotency service unavailable, please retry",
            statusCode: 503,
          });
        }
        // Non-production: keep the Redis lock and continue with Redis-only
        // coordination so local/dev flows are not blocked by a missing Mongo.
      } else {
        const existing = (await OrderIdempotency.findById(durableId)
          .lean()) as DurableIdempotencyRecord | null;

        if (existing?.requestHash && existing.requestHash !== requestHash) {
          await releaseIdempotencyLock(redis.client, redisKey, { ownerToken });
          idempotencyMetrics.durableConflictsTotal.inc();
          return reply.status(409).send({
            message:
              "Idempotency-Key was already used with a different request payload",
            statusCode: 409,
            idempotencyKey: rawKey,
          });
        }

        if (existing?.status === "COMPLETED" && existing.response) {
          idempotencyMetrics.durableReplaysTotal.inc();
          await commitIdempotencyResponse(
            redis.client,
            redisKey,
            existing.response,
            { ownerToken, requestHash, retentionTtlSec },
          );
          return reply
            .header("Idempotent-Replayed", "true")
            .status(existing.response.statusCode)
            .send(existing.response.body);
        }

        const staleCutoff = new Date(Date.now() - DURABLE_CLAIM_STALE_MS);
        const takeover = await OrderIdempotency.findOneAndUpdate(
          {
            _id: durableId,
            status: "IN_PROGRESS",
            createdAt: { $lte: staleCutoff },
          },
          {
            $set: {
              claimId,
              requestHash,
              createdAt: new Date(),
            },
          },
          { new: true },
        );
        if (takeover) {
          durableOwned = true;
          logger.warn("Took over stale durable idempotency claim", {
            key: rawKey,
          });
        } else {
          await releaseIdempotencyLock(redis.client, redisKey, {
            ownerToken,
          });
          idempotencyMetrics.durableConflictsTotal.inc();
          return reply.status(409).send({
            message:
              "A mutation with this Idempotency-Key is currently in-flight",
            statusCode: 409,
            idempotencyKey: rawKey,
          });
        }
      }
    }
  }

  // Lease keeper: renew while the handler runs and surface lease loss.
  const leaseKeeper = startIdempotencyLeaseRenewal(
    redis.client,
    redisKey,
    ownerToken,
    {
      lockTtlMs,
      onLeaseLost: (leaseErr) => {
        idempotencyMetrics.leaseLostTotal.inc();
        logger.error(
          "Idempotency lease lost while mutation handler was running",
          {
            key: rawKey,
            reason: leaseErr.message,
          },
        );
      },
    },
  );

  const releaseDurableClaim = async () => {
    if (!durableOwned) return;
    await OrderIdempotency.deleteOne({
      _id: durableId,
      claimId,
      status: "IN_PROGRESS",
    }).catch((err) => {
      logger.warn("Failed to release durable idempotency claim", {
        key: rawKey,
        error: err,
      });
    });
  };

  try {
    const result = await handler();
    leaseKeeper.stop();

    if (!leaseKeeper.hasLease()) {
      // Ownership was lost mid-flight. Do not overwrite a potentially
      // conflicting response record; fail closed so the client retries using
      // the durable idempotency record.
      await releaseDurableClaim();
      return reply.status(503).send({
        message:
          "Idempotency lease was lost during processing; retry with the same Idempotency-Key",
        statusCode: 503,
      });
    }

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
        retentionTtlSec,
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

    if (durableOwned) {
      await OrderIdempotency.updateOne(
        { _id: durableId, claimId, status: "IN_PROGRESS" },
        {
          $set: {
            status: "COMPLETED",
            claimId: null,
            response: responsePayload,
            completedAt: new Date(),
          },
        },
      ).catch((err) => {
        logger.error("Failed to persist durable idempotency completion", {
          key: rawKey,
          error: err,
        });
      });
    }

    return reply.status(result.statusCode).send(result.data);
  } catch (error: unknown) {
    leaseKeeper.stop();
    // Release lock so client can legitimately retry the failed mutation
    await releaseIdempotencyLock(redis.client, redisKey, { ownerToken });
    await releaseDurableClaim();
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
