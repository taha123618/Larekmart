import type { FastifyRequest, FastifyReply } from "fastify";
import {
  acquireIdempotencyLock,
  commitIdempotencyResponse,
  releaseIdempotencyLock,
  computeRequestHash,
  type IdempotentResponse,
} from "@repo/redis";
import { stateRedis } from "../utils/redis.js";

export interface IdempotencyHandlerOptions {
  prefix?: string;
  lockTtlMs?: number;
  retentionTtlSec?: number;
}

/**
 * Executes a state-mutating Fastify handler within an atomic distributed idempotency envelope.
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
    const result = await handler();
    return reply.status(result.statusCode).send(result.data);
  }

  // Gracefully pass through if State Redis is disconnected
  if (
    stateRedis.client.status !== "ready" &&
    stateRedis.client.status !== "connect"
  ) {
    const result = await handler();
    return reply.status(result.statusCode).send(result.data);
  }

  const prefix = options.prefix ?? "pricing:idemp:";
  const redisKey = stateRedis.keys.simple(`${prefix}${rawKey.trim()}`);
  const requestHash = computeRequestHash(request.body ?? {});

  const lockResult = await acquireIdempotencyLock(stateRedis.client, redisKey, {
    lockTtlMs: options.lockTtlMs ?? 10000,
    retentionTtlSec: options.retentionTtlSec ?? 86400,
    requestHash,
  });

  if (lockResult.status === "replayed") {
    return reply
      .header("Idempotent-Replayed", "true")
      .header("x-idempotent-replay", "true")
      .status(lockResult.response.statusCode)
      .send(lockResult.response.body);
  }

  if (lockResult.status === "conflict") {
    return reply.status(409).send({
      message: lockResult.message,
      statusCode: 409,
      idempotencyKey: rawKey,
    });
  }

  if (lockResult.status === "error") {
    return reply.status(503).send({
      message: "Idempotency service unavailable, please retry",
      statusCode: 503,
    });
  }

  const ownerToken = lockResult.ownerToken;
  try {
    const result = await handler();

    if (result.statusCode >= 200 && result.statusCode < 300) {
      const responsePayload: IdempotentResponse = {
        statusCode: result.statusCode,
        body: result.data,
      };

      await commitIdempotencyResponse(
        stateRedis.client,
        redisKey,
        responsePayload,
        {
          retentionTtlSec: options.retentionTtlSec ?? 86400,
          ownerToken,
          requestHash,
        },
      );
    } else {
      await releaseIdempotencyLock(stateRedis.client, redisKey, {
        ownerToken,
      });
    }

    return reply.status(result.statusCode).send(result.data);
  } catch (error: unknown) {
    await releaseIdempotencyLock(stateRedis.client, redisKey, { ownerToken });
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
    const message =
      error instanceof Error ? error.message : "Internal processing error";
    return reply.status(400).send({ message });
  }
}
