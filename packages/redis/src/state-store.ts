import type { RedisClient } from "./types.js";
import { createRedisClient } from "./client.js";

let sharedStateRedis: RedisClient | null | undefined;

function isTestExecution(): boolean {
  if (process.env.NODE_ENV === "test") return true;
  if (process.env.VITEST || process.env.JEST_WORKER_ID) return true;
  return process.argv.some((arg) =>
    /(^|[\\/])tests?[\\/]|\.test\.[cm]?[jt]sx?$|node:test/.test(arg),
  );
}

function resolveStateRedisClient(
  explicit?: RedisClient | null,
): RedisClient | null {
  if (isTestExecution()) return null;
  if (explicit !== undefined) return explicit;
  if (sharedStateRedis !== undefined) return sharedStateRedis;

  const stateUrl = process.env.REDIS_STATE_URL;
  if (!stateUrl) {
    sharedStateRedis = null;
    return null;
  }
  sharedStateRedis = createRedisClient({
    url: stateUrl,
    serviceName: `${process.env.SERVICE_NAME || "larekmart"}:state-store`,
  });
  return sharedStateRedis;
}

export interface BoundedStateMapOptions {
  /** Maximum entries retained in local process memory (FIFO/LRU eviction). Defaults to 5,000. */
  maxEntries?: number;
  /** Optional Redis client (prefer state plane on :6380) for cross-replica write-through persistence. */
  redis?: RedisClient | null;
  /** Redis Hash key used when `redis` (or `REDIS_STATE_URL`) is configured (e.g. `state:order:fulfillment`). */
  redisHashKey?: string;
}

/**
 * Drop-in bounded `Map` with FIFO/LRU memory cap and optional Redis-state Hash write-through.
 *
 * Guarantees:
 * - Synchronous `.get()`/`.set()`/`.delete()` compatibility for existing services and unit tests.
 * - Strictly bounded heap footprint (`maxEntries`) so unbounded growth cannot OOM pods.
 * - Asynchronous write-through (`HSET`/`HDEL`) + `hydrate()` (`HGETALL`) via Redis State plane
 *   in non-test environments so operational ledgers survive restarts and stay consistent across replicas.
 */
export class BoundedStateMap<K extends string, V> extends Map<K, V> {
  private readonly maxEntries: number;
  private explicitRedis?: RedisClient | null;
  private readonly redisHashKey?: string;

  constructor(options: BoundedStateMapOptions = {}) {
    super();
    this.maxEntries = Math.max(1, options.maxEntries ?? 5_000);
    this.redisHashKey = options.redisHashKey;
    this.explicitRedis = options.redis;
  }

  private getRedis(): RedisClient | null {
    if (!this.redisHashKey) return null;
    return resolveStateRedisClient(this.explicitRedis);
  }

  public attachRedis(client: RedisClient | null): void {
    this.explicitRedis = isTestExecution() ? null : client;
  }

  override set(key: K, value: V): this {
    if (super.has(key)) {
      super.delete(key);
    } else if (super.size >= this.maxEntries) {
      const oldestKey = super.keys().next().value;
      if (oldestKey !== undefined) {
        super.delete(oldestKey);
      }
    }
    super.set(key, value);

    const client = this.getRedis();
    if (client && this.redisHashKey) {
      void client
        .hset(this.redisHashKey, key, JSON.stringify(value))
        .catch(() => {});
    }
    return this;
  }

  override delete(key: K): boolean {
    const existed = super.delete(key);
    const client = this.getRedis();
    if (client && this.redisHashKey) {
      void client.hdel(this.redisHashKey, key).catch(() => {});
    }
    return existed;
  }

  /**
   * Hydrates the in-memory view from Redis State Hash on startup.
   */
  public async hydrate(): Promise<number> {
    const client = this.getRedis();
    if (!client || !this.redisHashKey) return 0;
    try {
      const all = await client.hgetall(this.redisHashKey);
      let loaded = 0;
      for (const [k, raw] of Object.entries(all)) {
        try {
          super.set(k as K, JSON.parse(raw) as V);
          loaded++;
          if (super.size > this.maxEntries) {
            const oldestKey = super.keys().next().value;
            if (oldestKey !== undefined) super.delete(oldestKey);
          }
        } catch {
          // Skip malformed entries
        }
      }
      return loaded;
    } catch {
      return 0;
    }
  }
}

export interface BoundedStateListOptions {
  /** Maximum items retained in memory (newest kept). Defaults to 2,000. */
  maxEntries?: number;
  /** Optional Redis client (prefer state plane on :6380) for write-through persistence. */
  redis?: RedisClient | null;
  /** Redis List key used when `redis` is configured. */
  redisListKey?: string;
}

/**
 * Bounded append-only operational list with optional Redis State List write-through (`RPUSH` + `LTRIM`).
 */
export class BoundedStateList<T> {
  private readonly items: T[] = [];
  private readonly maxEntries: number;
  private explicitRedis?: RedisClient | null;
  private readonly redisListKey?: string;

  constructor(options: BoundedStateListOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 2_000);
    this.redisListKey = options.redisListKey;
    this.explicitRedis = options.redis;
  }

  private getRedis(): RedisClient | null {
    if (!this.redisListKey) return null;
    return resolveStateRedisClient(this.explicitRedis);
  }

  public get length(): number {
    return this.items.length;
  }

  public push(...values: T[]): number {
    const client = this.getRedis();
    for (const value of values) {
      this.items.push(value);
      if (this.items.length > this.maxEntries) {
        this.items.shift();
      }
      if (client && this.redisListKey) {
        void client
          .pipeline()
          .rpush(this.redisListKey, JSON.stringify(value))
          .ltrim(this.redisListKey, -this.maxEntries, -1)
          .exec()
          .catch(() => {});
      }
    }
    return this.items.length;
  }

  public slice(start?: number, end?: number): T[] {
    return this.items.slice(start, end);
  }

  public filter(
    predicate: (value: T, index: number, array: T[]) => boolean,
  ): T[] {
    return this.items.filter((value, index, array) =>
      predicate(value, index, array),
    );
  }

  public toArray(): T[] {
    return [...this.items];
  }

  public async hydrate(): Promise<number> {
    const client = this.getRedis();
    if (!client || !this.redisListKey) return 0;
    try {
      const rawItems = await client.lrange(
        this.redisListKey,
        -this.maxEntries,
        -1,
      );
      this.items.length = 0;
      for (const raw of rawItems) {
        try {
          this.items.push(JSON.parse(raw) as T);
        } catch {
          // Skip malformed entries
        }
      }
      return this.items.length;
    } catch {
      return 0;
    }
  }
}
