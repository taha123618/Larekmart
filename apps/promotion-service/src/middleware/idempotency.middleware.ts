import { createMiddleware } from "hono/factory";
import {
  acquireIdempotencyLock,
  commitIdempotencyResponse,
  releaseIdempotencyLock,
  computeRequestHash,
} from "@repo/redis";
import { stateRedis } from "../utils/redis.js";
import { logger } from "../observability/metrics.js";

/**
 * Hono middleware enforcing distributed idempotency on state-mutating routes
 * when an `Idempotency-Key` header is supplied.
 */
export const idempotencyMiddleware = createMiddleware(async (c, next) => {
  const rawKey =
    c.req.header("idempotency-key") || c.req.header("Idempotency-Key");
  if (!rawKey || !rawKey.trim()) {
    return next();
  }

  // Gracefully pass through if State Redis is disconnected
  if (
    stateRedis.client.status !== "ready" &&
    stateRedis.client.status !== "connect"
  ) {
    return next();
  }

  const userId =
    (c.get as any)("userId") || (c.get as any)("guestId") || "anonymous";
  const idempotencyKey = stateRedis.keys.simple(
    `idempotency:${userId}:${rawKey.trim()}`,
  );
  let requestBody: unknown = {};
  try {
    requestBody = await c.req.json();
  } catch {
    requestBody = {};
  }
  const requestHash = computeRequestHash(requestBody);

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
      return c.json(
        {
          message: lockResult.message,
        },
        409,
      );
    }

    if (lockResult.status === "replayed") {
      c.header("x-idempotent-replay", "true");
      return c.json(
        lockResult.response.body,
        lockResult.response.statusCode as any,
      );
    }

    if (lockResult.status === "error") {
      logger.warn(
        "Idempotency lock check encountered Redis error; proceeding",
        {
          idempotencyKey,
          error: lockResult.message,
        },
      );
      return next();
    }

    const ownerToken = lockResult.ownerToken;

    // Proceed with handler execution
    await next();

    // After handler execution, inspect response status
    const status = c.res.status;
    if (status >= 200 && status < 300) {
      try {
        const clonedRes = c.res.clone();
        const body = await clonedRes.json().catch(() => null);
        if (body) {
          await commitIdempotencyResponse(
            stateRedis.client,
            idempotencyKey,
            {
              statusCode: status,
              body,
            },
            { ownerToken, requestHash },
          );
        }
      } catch (err) {
        logger.error("Failed to commit idempotency response", err as Error, {
          idempotencyKey,
        });
      }
    } else {
      await releaseIdempotencyLock(stateRedis.client, idempotencyKey, {
        ownerToken,
      }).catch(() => {});
    }
  } catch (err) {
    logger.error(
      "Unexpected error in promotion idempotency middleware",
      err as Error,
      { idempotencyKey },
    );
    return next();
  }
});
