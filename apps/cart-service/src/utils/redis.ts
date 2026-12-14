/**
 * Cart-service Redis handle.
 *
 * Everything Redis-related for this service is declared here once, through
 * `@repo/redis`'s per-service facade: the connection, the `cart:v1:` key
 * namespace, the health probe, and shutdown.
 *
 * - `redis.client` — pass to the package's cache helpers
 * - `redis.keys`   — compose keys (`redis.keys.simple(...)`)
 * - `redis.ping()` — health checks
 * - `redis.close()` — shutdown
 */
import {
  createCacheRedisService,
  createStateRedisService,
} from "@repo/redis";
import type { RedisService } from "@repo/redis";
import { logger } from "../observability/metrics.js";

/** Connection URLs. Cache Redis handles volatile cart caches; State Redis handles locks & idempotency. */
export const REDIS_URL =
  process.env.REDIS_CACHE_URL ??
  process.env.REDIS_URL ??
  "redis://localhost:6379";

export const REDIS_STATE_URL =
  process.env.REDIS_STATE_URL ?? REDIS_URL;

/** Cache Redis handle for cart-service. */
export const redis: RedisService = createCacheRedisService({
  url: REDIS_URL,
  keyPrefix: process.env.REDIS_KEY_PREFIX ?? "cart:v1:",
  serviceName: "cart-service",
  logger,
});

/** Dedicated noeviction State Redis handle for cart merge locks, expiration leader locks & idempotency. */
export const stateRedis: RedisService = createStateRedisService({
  url: REDIS_STATE_URL,
  keyPrefix: process.env.REDIS_KEY_PREFIX ?? "cart:v1:",
  serviceName: "cart-service-state",
  logger,
});
