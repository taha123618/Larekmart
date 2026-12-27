import type { RedisClient } from "./types.js";
import {
  checkRedisConnection,
  closeRedisClient,
  createRedisClient,
  resolveCacheRedisConfig,
  resolveStateRedisConfig,
} from "./client.js";
import { createKeyBuilder } from "./key-builder.js";
import type { KeyBuilder } from "./key-builder.js";
import type { RedisLogger, RedisSentinelNode } from "./types.js";

/**
 * Options for `createRedisService`.
 *
 * `url` and `keyPrefix` are required: every service must state which Redis it
 * talks to and which namespace its keys live in, so a misconfigured service
 * cannot write into another one's keyspace.
 */
export interface RedisServiceOptions {
  /** Full Redis connection URL, e.g. `"redis://localhost:6379"`. */
  url: string;
  /**
   * Service key namespace, e.g. `"product:v1:"`. A missing trailing `":"` is
   * added automatically.
   */
  keyPrefix: string;
  /** Service / caller name used in log messages, e.g. `"product-service"`. */
  serviceName: string;
  /** Optional structured logger; falls back to `console`. */
  logger?: RedisLogger;
  /** Maximum reconnect attempts before giving up. Defaults to 5. */
  maxRetries?: number;
  /** Maximum backoff delay in ms between reconnect attempts. Defaults to 2000. */
  maxRetryDelayMs?: number;
  /** Optional Sentinel nodes for HA failover (State Redis). */
  sentinels?: RedisSentinelNode[];
  /**
   * Optional Redis Cluster seed nodes (Cache Redis). When set, the client is an
   * ioredis `Cluster` and `url` is only the lifecycle id. Keys that must be
   * read/written together need a shared `{hashTag}`.
   */
  clusterNodes?: RedisSentinelNode[];
  /** Sentinel master group name. Defaults to "mymaster". */
  sentinelName?: string;
  /** Optional password for Sentinel itself. */
  sentinelPassword?: string;
}

/**
 * Everything a service needs from Redis, in one object.
 */
export interface RedisService {
  /** The underlying ioredis client, for the package helpers or raw commands. */
  readonly client: RedisClient;
  /** Key builder bound to this service's prefix. */
  readonly keys: KeyBuilder;
  /** PING probe; never throws. */
  ping(): Promise<boolean>;
  /** Gracefully closes this service's connection. */
  close(): Promise<void>;
}

/**
 * Creates the Redis handle for one service: connection, namespaced key builder,
 * health probe, and shutdown, all bound to the same URL and prefix.
 *
 * This is the intended entry point for services — it means a service only
 * declares its configuration instead of repeating the singleton wiring:
 *
 * ```ts
 * // src/utils/redis.ts
 * export const redis = createRedisService({
 *   url: config.redis.url,
 *   keyPrefix: config.redis.keyPrefix,
 *   serviceName: "product-service",
 *   logger,
 * });
 * ```
 *
 * Consumers then use `redis.client` with the cache helpers, `redis.keys` to
 * build keys, `redis.ping()` for health checks, and `redis.close()` on shutdown.
 *
 * The connection is created eagerly (ioredis starts connecting immediately) and
 * is shared per URL within the process, so calling this twice with the same URL
 * reuses one connection.
 */
export function createRedisService(options: RedisServiceOptions): RedisService {
  const {
    url,
    keyPrefix,
    serviceName,
    logger,
    maxRetries,
    maxRetryDelayMs,
    sentinels,
    sentinelName,
    sentinelPassword,
    clusterNodes,
  } = options;

  const client = createRedisClient(
    {
      url,
      serviceName,
      maxRetries,
      maxRetryDelayMs,
      sentinels,
      sentinelName,
      sentinelPassword,
      clusterNodes,
    },
    logger,
  );

  return {
    client,
    keys: createKeyBuilder(keyPrefix),
    ping: () => checkRedisConnection(client),
    close: () => closeRedisClient(url, logger),
  };
}

/**
 * Creates a dedicated State Redis service handle (e.g. for inventory stock gatekeeper,
 * idempotency locks, and Saga distributed state) configured with `noeviction`.
 * Prefers Sentinel HA (`REDIS_STATE_SENTINELS` + `REDIS_STATE_SENTINEL_NAME`),
 * falling back to REDIS_STATE_URL, then REDIS_URL, then "redis://localhost:6379".
 */
export function createStateRedisService(
  options: Omit<RedisServiceOptions, "url" | "sentinels" | "sentinelName"> & {
    url?: string;
    sentinels?: RedisSentinelNode[];
    sentinelName?: string;
  },
): RedisService {
  const fromEnv = resolveStateRedisConfig();
  const url = options.url ?? fromEnv.url;
  const sentinels = options.sentinels ?? fromEnv.sentinels;
  const sentinelName = options.sentinelName ?? fromEnv.sentinelName;
  return createRedisService({
    ...options,
    url,
    sentinels,
    sentinelName,
  });
}

/**
 * Creates a dedicated Cache Redis service handle (e.g. for API Gateway rate limits,
 * catalog/product read caches, and search query buffers) configured with `allkeys-lru`.
 * Falls back to REDIS_CACHE_URL, then REDIS_URL, then "redis://localhost:6379".
 */
export function createCacheRedisService(
  options: Omit<RedisServiceOptions, "url"> & { url?: string },
): RedisService {
  const fromEnv = resolveCacheRedisConfig();
  const url = options.url ?? fromEnv.url;
  // An explicit url keeps the caller on single-node mode; only the env path
  // may switch this service to Redis Cluster via REDIS_CLUSTER_NODES.
  const clusterNodes =
    options.clusterNodes ?? (options.url ? undefined : fromEnv.clusterNodes);
  return createRedisService({
    ...options,
    url,
    clusterNodes,
  });
}
