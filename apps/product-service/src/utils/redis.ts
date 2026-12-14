/**
 * Product-service Redis handle.
 *
 * Everything Redis-related for this service is declared here once, through
 * `@repo/redis`'s per-service facade: the connection, the `product:v1:` key
 * namespace, the health probe, and shutdown.
 *
 * Redis backs read-through caching for the catalog read endpoints only
 * (`src/cache/catalog-cache.ts`). If it is unavailable the service serves every
 * request straight from PostgreSQL.
 *
 * - `redis.client` — pass to the package's cache helpers
 * - `redis.keys`   — compose keys (`redis.keys.namespace(...)`)
 * - `redis.ping()` — health checks
 * - `redis.close()` — shutdown
 */
import {
  createCacheRedisService,
  createStateRedisService,
} from "@repo/redis";
import type { RedisService } from "@repo/redis";
import { logger } from "../observability/metrics.js";

/** Connection URL. Redis is optional — the service degrades without it. */
export const REDIS_URL =
  process.env.REDIS_CACHE_URL ??
  process.env.REDIS_URL ??
  "redis://localhost:6379";

/** Cache Redis handle for product-service catalog read-through caches & Bloom Pub/Sub. */
export const redis: RedisService = createCacheRedisService({
  url: REDIS_URL,
  keyPrefix: process.env.REDIS_KEY_PREFIX ?? "product:v1:",
  serviceName: "product-service",
  logger,
});

/** Dedicated noeviction State Redis handle for outbox relay leader locks. */
export const stateRedis: RedisService = createStateRedisService({
  url: process.env.REDIS_STATE_URL ?? REDIS_URL,
  keyPrefix: process.env.REDIS_KEY_PREFIX ?? "product:v1:",
  serviceName: "product-service-state",
  logger,
});
