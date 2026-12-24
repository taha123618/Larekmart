import type { Request, Response, NextFunction } from "express";
import {
  acquireIdempotencyLock,
  commitIdempotencyResponse,
  releaseIdempotencyLock,
  startIdempotencyLeaseRenewal,
  computeRequestHash,
  isRedisClientUsable,
} from "@repo/redis";
import { stateRedis } from "../utils/redis.js";
import {
  logger,
  idempotencyLeaseLostCounter,
} from "../observability/metrics.js";

/**
 * Middleware that enforces distributed idempotency on state-mutating requests
 * when the client provides an `Idempotency-Key` HTTP header.
 */
export async function idempotencyMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const rawKey = (req.headers["idempotency-key"] ||
    req.headers["Idempotency-Key"]) as string | undefined;

  if (!rawKey || typeof rawKey !== "string" || !rawKey.trim()) {
    return next();
  }

  // Gracefully bypass if State Redis is not operational
  if (!isRedisClientUsable(stateRedis.client)) {
    return next();
  }

  const identity = req.userId || req.guestToken || "anonymous";
  const idempotencyKey = stateRedis.keys.simple(
    `idempotency:${identity}:${rawKey.trim()}`,
  );
  const requestHash = computeRequestHash(req.body ?? {});

  try {
    const lockResult = await acquireIdempotencyLock(
      stateRedis.client,
      idempotencyKey,
      {
        lockTtlMs: 10000,
        retentionTtlSec: 86400,
        requestHash,
      },
    );

    if (lockResult.status === "conflict") {
      res.status(409).json({
        message: lockResult.message,
      });
      return;
    }

    if (lockResult.status === "replayed") {
      res.setHeader("x-idempotent-replay", "true");
      res.status(lockResult.response.statusCode).json(lockResult.response.body);
      return;
    }

    if (lockResult.status === "error") {
      logger.warn(
        "Idempotency lock check encountered Redis error; proceeding non-idempotently",
        {
          idempotencyKey,
          error: lockResult.message,
        },
      );
      return next();
    }

    const ownerToken = lockResult.ownerToken;
    const lockTtlMs = 10000;

    // Keep the session lock alive while the cart mutation runs. Without
    // renewal a handler slower than the 10s lock TTL could be reclaimed by a
    // concurrent retry while this request is still writing cart state.
    const leaseKeeper = startIdempotencyLeaseRenewal(
      stateRedis.client,
      idempotencyKey,
      ownerToken,
      {
        lockTtlMs,
        onLeaseLost: (leaseErr) => {
          idempotencyLeaseLostCounter.inc();
          logger.error(
            "Idempotency lease lost while cart mutation was running",
            leaseErr,
            { idempotencyKey },
          );
        },
      },
    );

    // Intercept response to commit or release idempotency lease
    const originalJson = res.json.bind(res);
    const originalSend = res.send.bind(res);

    let committed = false;

    const commitOrRelease = async (body: unknown) => {
      if (committed) return;
      committed = true;
      leaseKeeper.stop();

      try {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          let parsedBody = body;
          if (typeof body === "string") {
            try {
              parsedBody = JSON.parse(body);
            } catch {
              parsedBody = body;
            }
          }
          await commitIdempotencyResponse(
            stateRedis.client,
            idempotencyKey,
            {
              statusCode: res.statusCode,
              body: parsedBody,
            },
            { ownerToken, requestHash },
          );
        } else {
          await releaseIdempotencyLock(stateRedis.client, idempotencyKey, {
            ownerToken,
          });
        }
      } catch (err) {
        logger.error(
          "Failed to commit/release idempotency lock",
          err as Error,
          {
            idempotencyKey,
          },
        );
      }
    };

    const sendResponse = (
      body: unknown,
      send: (body: unknown) => Response,
    ): Response => {
      if (!leaseKeeper.hasLease()) {
        // Ownership was lost mid-flight: fail closed instead of letting two
        // requests believe their mutation was committed exclusively.
        leaseKeeper.stop();
        committed = true;
        res.status(503);
        return send({
          message:
            "Idempotency lease was lost during processing; retry with the same Idempotency-Key",
          statusCode: 503,
        });
      }
      void commitOrRelease(body);
      return send(body);
    };

    res.json = function (body: unknown): Response {
      return sendResponse(body, originalJson);
    };

    res.send = function (body: unknown): Response {
      return sendResponse(body, originalSend);
    };

    // If the client aborts before a response is sent, stop renewing and release
    // the lock so a retry is not blocked until the TTL expires.
    res.once("close", () => {
      if (committed) return;
      committed = true;
      leaseKeeper.stop();
      void releaseIdempotencyLock(stateRedis.client, idempotencyKey, {
        ownerToken,
      }).catch((err) => {
        logger.warn("Failed to release idempotency lock after response close", {
          idempotencyKey,
          error: err,
        });
      });
    });

    next();
  } catch (err) {
    logger.error("Unexpected error in idempotency middleware", err as Error, {
      idempotencyKey,
    });
    next();
  }
}
