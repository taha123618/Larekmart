import { Redis } from "ioredis";
import type {
  RedisClientConfig,
  RedisLogger,
  RedisSentinelNode,
} from "./types.js";

/**
 * Parses a comma-separated Sentinel address list (`host:port,host:port`).
 * Accepts optional `redis://` / `rediss://` scheme prefixes and throws on any
 * malformed entry so a typo fails fast at startup instead of silently falling
 * back to a single node.
 */
export function parseRedisSentinelUrls(
  raw: string | null | undefined,
): RedisSentinelNode[] {
  if (!raw) return [];
  const nodes: RedisSentinelNode[] = [];
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const withoutScheme = trimmed.replace(/^rediss?:\/\//, "");
    const [host, portPart, ...rest] = withoutScheme.split(":");
    const port = Number(portPart);
    if (
      !host ||
      rest.length > 0 ||
      !Number.isInteger(port) ||
      port <= 0 ||
      port > 65535
    ) {
      throw new Error(`Invalid Redis Sentinel address: "${trimmed}"`);
    }
    nodes.push({ host, port });
  }
  return nodes;
}

/**
 * Resolves the State Redis connection config from environment variables,
 * preferring Sentinel HA (`REDIS_STATE_SENTINELS` + `REDIS_STATE_SENTINEL_NAME`)
 * over a direct URL.
 */
export function resolveStateRedisConfig(
  env: Record<string, string | undefined> = process.env,
): RedisClientConfig {
  const url = env.REDIS_STATE_URL ?? env.REDIS_URL ?? "redis://localhost:6379";
  const sentinels = parseRedisSentinelUrls(env.REDIS_STATE_SENTINELS);
  if (sentinels.length === 0) return { url };
  return {
    url,
    sentinels,
    sentinelName: env.REDIS_STATE_SENTINEL_NAME ?? "mymaster",
    sentinelPassword: env.REDIS_STATE_SENTINEL_PASSWORD,
  };
}

/**
 * Per-process singleton map so each unique URL gets exactly one connection.
 * Services that need separate logical databases should pass different URLs.
 */
const clients = new Map<string, Redis>();

/**
 * Creates (or returns an existing) ioredis client for the given `url`.
 *
 * Behaviour:
 * - **Lazy connect** is disabled — the client begins connecting immediately.
 * - Event listeners surface errors as warnings so they never crash the process.
 * - Exponential backoff capped at `maxRetryDelayMs` (default 2 s).
 * - After `maxRetries` attempts (default 5) the retry strategy returns null,
 *   which causes ioredis to stop retrying; the process keeps running.
 *
 * @param config  - Connection options.
 * @param logger  - Optional structured logger; falls back to `console`.
 */
export function createRedisClient(
  config: RedisClientConfig,
  logger?: RedisLogger,
): Redis {
  const existing = clients.get(config.url);
  if (existing) return existing;

  const log = logger ?? console;
  // Default to persistent reconnection (Infinity) so brief Redis restarts or failovers
  // never permanently disconnect a pod; callers may still pass a finite maxRetries.
  const maxRetries = config.maxRetries ?? Number.POSITIVE_INFINITY;
  const maxDelay = config.maxRetryDelayMs ?? 5000;
  const prefix = config.serviceName ? `[${config.serviceName}] ` : "";

  const client = config.sentinels?.length
    ? new Redis({
        sentinels: config.sentinels,
        name: config.sentinelName ?? "mymaster",
        sentinelPassword: config.sentinelPassword,
        lazyConnect: false,
        maxRetriesPerRequest: 2,
        enableReadyCheck: true,
        retryStrategy(times: number) {
          if (Number.isFinite(maxRetries) && times > maxRetries) {
            log.warn(
              `${prefix}Redis Sentinel retry limit (${maxRetries}) reached; stopping reconnect`,
              { url: config.url, attempts: times },
            );
            return null;
          }
          const delay = Math.min(times * 200, maxDelay);
          if (times <= 5 || times % 10 === 0) {
            log.warn(`${prefix}Redis Sentinel reconnecting in ${delay}ms`, {
              attempt: times,
            });
          }
          return delay;
        },
      })
    : new Redis(config.url, {
        lazyConnect: false,
        maxRetriesPerRequest: 2,
        enableReadyCheck: true,
        retryStrategy(times: number) {
          if (Number.isFinite(maxRetries) && times > maxRetries) {
            log.warn(
              `${prefix}Redis retry limit (${maxRetries}) reached; stopping reconnect`,
              {
                url: config.url,
                attempts: times,
              },
            );
            return null;
          }
          const delay = Math.min(times * 200, maxDelay);
          if (times <= 5 || times % 10 === 0) {
            log.warn(`${prefix}Redis reconnecting in ${delay}ms`, {
              attempt: times,
            });
          }
          return delay;
        },
      });

  client.on("connect", () => {
    log.info(`${prefix}Redis connected`, { url: config.url });
  });

  client.on("ready", () => {
    log.info(`${prefix}Redis client ready`);
  });

  client.on("error", (err: Error) => {
    log.warn(`${prefix}Redis error (service continues in degraded mode)`, {
      error: err.message,
    });
  });

  client.on("close", () => {
    log.warn(`${prefix}Redis connection closed`);
  });

  client.on("reconnecting", (delay: number) => {
    log.warn(`${prefix}Redis reconnecting`, { delayMs: delay });
  });

  clients.set(config.url, client);
  return client;
}

/**
 * Gracefully quits the Redis client for the given URL and removes it from
 * the internal singleton map.  Safe to call even if the client was never created.
 *
 * @param url     - The same URL passed to `createRedisClient`.
 * @param logger  - Optional structured logger.
 */
export async function closeRedisClient(
  url: string,
  logger?: RedisLogger,
): Promise<void> {
  const client = clients.get(url);
  if (!client) return;

  const log = logger ?? console;

  try {
    await client.quit();
    log.info("Redis client disconnected", { url });
  } catch (error) {
    log.error("Error disconnecting Redis client", {
      url,
      error: (error as Error).message,
    });
  } finally {
    clients.delete(url);
  }
}

/**
 * Closes all open Redis connections managed by this package.
 * Useful for graceful shutdown when multiple clients are active.
 */
export async function closeAllRedisClients(
  logger?: RedisLogger,
): Promise<void> {
  const log = logger ?? console;
  const urls = [...clients.keys()];

  await Promise.allSettled(
    urls.map(async (url) => {
      try {
        await clients.get(url)!.quit();
        log.info("Redis client closed", { url });
      } catch (error) {
        log.error("Error closing Redis client", {
          url,
          error: (error as Error).message,
        });
      } finally {
        clients.delete(url);
      }
    }),
  );
}

/**
 * Sends a PING to the Redis server.  Returns `true` if the server responds
 * with PONG, `false` on any error.  Never throws.
 *
 * @param client  - An ioredis client instance (from `createRedisClient`).
 */
export async function checkRedisConnection(client: Redis): Promise<boolean> {
  try {
    const result = await client.ping();
    return result === "PONG";
  } catch {
    return false;
  }
}

/**
 * Returns true when an ioredis client is ready or still establishing its initial
 * connection. Commands issued while `wait`, `connecting` or `connect` queue
 * inside ioredis and resolve once connected, so correctness-critical paths
 * (idempotency locks, distributed locks) must not skip Redis merely because the
 * first handshake has not completed yet.
 */
export function isRedisClientUsable(
  client: Pick<Redis, "status"> | null | undefined,
): boolean {
  if (!client) return false;
  return ["ready", "connect", "connecting", "wait"].includes(client.status);
}
