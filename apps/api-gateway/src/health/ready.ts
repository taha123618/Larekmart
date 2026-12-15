import type { FastifyReply, FastifyRequest } from "fastify";
import { redis } from "../utils/redis.js";
import { circuitBreaker } from "../resilience/circuit-breaker.js";

/**
 * Independent readiness probe (`/health/ready`):
 * - Verifies Redis reachability (fails closed with 503 when `REQUIRE_REDIS_READY=true`).
 * - Surfaces any currently OPEN upstream circuit breakers without flapping pod readiness
 *   when a single non-critical downstream service degrades.
 */
export async function readinessHandler(
  _request: FastifyRequest,
  reply: FastifyReply,
) {
  const isRedisOk = await redis.ping().catch(() => false);
  const openCircuits = circuitBreaker.getOpenCircuits();
  const requireRedisReady = process.env.REQUIRE_REDIS_READY === "true";

  const isReady = requireRedisReady ? isRedisOk : true;
  const statusCode = isReady ? 200 : 503;

  return reply.status(statusCode).send({
    status: isReady ? (isRedisOk ? "ready" : "degraded") : "not_ready",
    service: "api-gateway",
    timestamp: new Date().toISOString(),
    checks: {
      configuration: "ok",
      redis: isRedisOk ? "ok" : "degraded",
      openCircuitBreakers: openCircuits,
    },
  });
}
