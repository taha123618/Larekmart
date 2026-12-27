import type { Cluster, Redis } from "ioredis";

/** A Sentinel node address used for HA primary discovery. */
export interface RedisSentinelNode {
  host: string;
  port: number;
}

/**
 * Client returned by `createRedisClient`.
 *
 * A cluster deployment returns an ioredis `Cluster`; single-node and Sentinel
 * deployments return a `Redis`. Both support the same commands, so helpers
 * accept this union. Multi-key commands must stay inside one hash slot on a
 * cluster — use the `{tenant:warehouse}` tags from `key-builder.ts`.
 */
export type RedisClient = Redis | Cluster;

/**
 * Minimal typed surface for Redis connection event subscription.
 *
 * `Redis` and `Cluster` each declare their own generic `.on()` overloads, and
 * TypeScript cannot call a method on a union of incompatible overload sets
 * (TS2349) under older `@types/node` EventEmitter typings. This interface
 * exposes only the lifecycle events the platform listens to so callers remain
 * type-safe without narrowing the client.
 */
export interface RedisEventSource {
  on(event: "connect" | "ready" | "close", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "reconnecting", listener: (delayMs: number) => void): unknown;
  on(
    event: "message",
    listener: (channel: string, message: string) => void,
  ): unknown;
}

/**
 * Configuration accepted by `createRedisClient`.
 *
 * Note there is intentionally no `keyPrefix` option here: keys are composed by
 * the service with `createKeyBuilder`, which keeps this factory a plain
 * connection factory and makes every key a service writes greppable in one
 * place. See `packages/redis/AGENTS.md`.
 */
export interface RedisClientConfig {
  /**
   * Full Redis connection URL, e.g. "redis://localhost:6379".
   *
   * Use the path segment to pick a logical database when a service needs one:
   * `redis://localhost:6379/2`. Services should not share a database unless
   * they also share a key prefix.
   */
  url: string;
  /**
   * Optional Sentinel nodes. When present, the client discovers the current
   * primary through Sentinel and fails over automatically during a rollout or
   * node failure. `url` remains the stable logical identifier for lifecycle
   * management (close/closeAll).
   */
  sentinels?: RedisSentinelNode[];
  /** Sentinel master group name (defaults to "mymaster"). */
  sentinelName?: string;
  /** Optional password for Sentinel itself (ACL/requirepass). */
  sentinelPassword?: string;
  /**
   * Redis Cluster seed nodes. When present the client is an ioredis `Cluster`
   * and discovers the full slot map from these nodes. Takes precedence over
   * `sentinels` and `url` for the connection; `url` stays the lifecycle id.
   */
  clusterNodes?: RedisSentinelNode[];
  /**
   * Maximum number of reconnect attempts before the client gives up.
   * Defaults to 5. Pass `Infinity` to retry forever.
   */
  maxRetries?: number;
  /**
   * Maximum backoff delay in ms between reconnect attempts. Defaults to 2000.
   */
  maxRetryDelayMs?: number;
  /**
   * Service / caller name used in log messages (e.g. "search-service").
   */
  serviceName?: string;
}

/**
 * A minimal structured logger interface compatible with @repo/monitoring's Logger
 * and with the built-in console object so callers can pass either.
 */
export interface RedisLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  debug?(message: string, meta?: Record<string, unknown>): void;
}

/**
 * Options for the sliding-window rate limiter helper.
 */
export interface RateLimitOptions {
  /** Redis key for this rate-limit bucket. */
  key: string;
  /** Maximum allowed requests inside the window. */
  maxRequests: number;
  /** Window size in seconds. */
  windowSeconds: number;
}

/**
 * Result returned by `checkRateLimit`.
 */
export interface RateLimitResult {
  /** Whether the caller is within the allowed limit. */
  allowed: boolean;
  /** Current request count in the window (including this request). */
  current: number;
  /** Maximum requests allowed in the window. */
  limit: number;
  /** Remaining requests before the limit is hit. */
  remaining: number;
  /** Seconds until the window resets. */
  resetIn: number;
}
