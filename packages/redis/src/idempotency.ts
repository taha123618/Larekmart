import { createHash, randomUUID } from "node:crypto";
import type { RedisClient } from "./types.js";

export type IdempotencyState = "IN_PROGRESS" | "COMPLETED";

export interface IdempotentResponse {
  statusCode: number;
  body: unknown;
  headers?: Record<string, string>;
}

export interface StoredIdempotencyRecord {
  state: IdempotencyState;
  createdAt: number;
  completedAt?: number;
  response?: IdempotentResponse;
  /** Unique ownership token generated on lock acquisition. */
  token?: string;
  /** SHA-256 hash of the request payload bound to this key. */
  requestHash?: string;
  /** Wall-clock time (epoch ms) of the most recent owner-fenced lease renewal. */
  renewedAt?: number;
  /** Wall-clock lease expiry (epoch ms) implied by the last renewal. */
  leaseExpiresAt?: number;
}

/**
 * Thrown (or surfaced via callbacks) when an in-progress idempotency lease is
 * lost before the mutation finishes. Callers must treat the exclusive ownership
 * guarantee as invalid and stop assuming the lock still protects the operation.
 */
export class IdempotencyLeaseLostError extends Error {
  public readonly key: string;
  public readonly ownerToken: string;

  constructor(key: string, ownerToken: string, message?: string) {
    super(
      message ??
      `Idempotency lease lost for key "${key}" (owner token no longer valid)`,
    );
    this.name = "IdempotencyLeaseLostError";
    this.key = key;
    this.ownerToken = ownerToken;
  }
}

export type AcquireLockResult =
  | { status: "acquired"; ownerToken: string }
  | { status: "conflict"; message: string }
  | { status: "replayed"; response: IdempotentResponse }
  | { status: "error"; message: string };

export const DEFAULT_LOCK_TTL_MS = 10000; // 10 seconds strict auto-expiry threshold
export const DEFAULT_RETENTION_TTL_SEC = 86400; // 24 hours

export interface IdempotencyOptions {
  /** Lock TTL in milliseconds for in-progress operations (default: 10,000ms / 10s strict threshold) */
  lockTtlMs?: number;
  /** Retention TTL in seconds for completed responses (default: 86,400s / 24 hours) */
  retentionTtlSec?: number;
  /** Ownership token from a successful acquire. Required on real Redis for fencing. */
  ownerToken?: string;
  /** Hash of the request payload. A reused key with a different payload is rejected. */
  requestHash?: string;
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
  return `{${entries.join(",")}}`;
}

/**
 * Computes a deterministic SHA-256 hash of a request payload so an
 * Idempotency-Key cannot be reused with a different body.
 */
export function computeRequestHash(payload: unknown): string {
  return createHash("sha256").update(stableStringify(payload)).digest("hex");
}

/**
 * Atomically reclaims a corrupt/unparseable idempotency record. Only overwrites
 * the key when its current value cannot be decoded as JSON.
 *
 * KEYS[1]: lock key
 * ARGV[1]: new in-progress payload JSON
 * ARGV[2]: lock TTL in ms
 *
 * Returns 1 if reclaimed, 0 otherwise.
 */
const RECLAIM_CORRUPT_LOCK_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return 1
end
local ok = pcall(cjson.decode, raw)
if not ok then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return 1
end
return 0
`;

/**
 * Atomically reclaims an in-progress lock only if its Redis lease has actually
 * lapsed at the moment of execution. Prevents two concurrent callers from both
 * reclaiming the same stale lock (TOCTOU race).
 *
 * The Redis `PTTL` is the single source of truth for lease validity. A positive
 * PTTL means the lease is still live — including when a long-running owner has
 * renewed it with `RENEW_LEASE_LUA`, which extends the TTL without touching
 * `createdAt`. Only a missing/expired (<= 0) or non-expiring (-1) lease may be
 * reclaimed.
 *
 * KEYS[1]: lock key
 * ARGV[1]: new in-progress payload JSON
 * ARGV[2]: lock TTL in ms
 * ARGV[3]: current epoch ms (retained for script compatibility)
 *
 * Returns 1 if reclaimed/acquired, 0 if another live lock or completed record exists.
 */
const RECLAIM_STALE_LOCK_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return 1
end
local ok, rec = pcall(cjson.decode, raw)
if not ok then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return 1
end
if rec.state == 'COMPLETED' then
  return 0
end
local pttl = redis.call('PTTL', KEYS[1])
-- PTTL > 0 => live (possibly renewed) lease. PTTL == -1 => key without expiry.
-- PTTL <= 0 covers -1 and -2 (key vanished between GET and PTTL).
if pttl <= 0 then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return 1
end
return 0
`;

/**
 * Commits a completed response only when the caller still owns the lock.
 *
 * KEYS[1]: lock key
 * ARGV[1]: completed payload JSON
 * ARGV[2]: owner token
 * ARGV[3]: retention TTL in seconds
 *
 * Returns 1 if committed, 0 if ownership was lost or record already completed.
 */
const COMMIT_OWNED_LOCK_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return 0
end
local ok, rec = pcall(cjson.decode, raw)
if not ok then
  return 0
end
if rec.state ~= 'IN_PROGRESS' then
  return 0
end
if rec.token ~= ARGV[2] then
  return 0
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[3])
return 1
`;

/**
 * Releases a lock only when the caller still owns it.
 *
 * KEYS[1]: lock key
 * ARGV[1]: owner token
 *
 * Returns 1 if deleted, 0 otherwise.
 */
const RELEASE_OWNED_LOCK_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return 0
end
local ok, rec = pcall(cjson.decode, raw)
if not ok then
  return 0
end
if rec.token == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return 1
end
return 0
`;

function supportsEval(client: RedisClient): boolean {
  return typeof (client as unknown as { eval?: unknown }).eval === "function";
}

/**
 * Attempts to atomically acquire an idempotency lock in Redis for a given key.
 *
 * - Returns `status: "acquired"` with a unique `ownerToken` if this is the first
 *   execution attempt or if a previous in-flight attempt timed out / crashed.
 * - Returns `status: "replayed"` with the cached response if previously completed.
 * - Returns `status: "conflict"` if an identical mutation is actively in-flight within its strict TTL.
 * - Returns `status: "error"` if Redis is unreachable.
 */
export async function acquireIdempotencyLock(
  client: RedisClient,
  key: string,
  options: IdempotencyOptions = {},
): Promise<AcquireLockResult> {
  const lockTtlMs = options.lockTtlMs ?? DEFAULT_LOCK_TTL_MS;
  const ownerToken = randomUUID();
  const inProgressPayload: StoredIdempotencyRecord = {
    state: "IN_PROGRESS",
    createdAt: Date.now(),
    token: ownerToken,
    ...(options.requestHash ? { requestHash: options.requestHash } : {}),
  };

  try {
    // 1. Atomic SET NX PX to claim in-flight execution with strict auto-expire lease
    const acquired = await client.set(
      key,
      JSON.stringify(inProgressPayload),
      "PX",
      lockTtlMs,
      "NX",
    );

    if (acquired === "OK") {
      return { status: "acquired", ownerToken };
    }

    // 2. Key exists: inspect existing record
    const raw = await client.get(key);
    if (!raw) {
      // Key expired between the SET attempt and GET; retry acquisition
      const retryAcquired = await client.set(
        key,
        JSON.stringify(inProgressPayload),
        "PX",
        lockTtlMs,
        "NX",
      );
      if (retryAcquired === "OK") {
        return { status: "acquired", ownerToken };
      }
      return {
        status: "conflict",
        message: "A mutation with this Idempotency-Key is currently in-flight",
      };
    }

    let parsed: StoredIdempotencyRecord;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Corrupt payload: atomically reclaim only if the record is still
      // unparseable, so two concurrent callers cannot both overwrite it.
      if (supportsEval(client)) {
        const reclaimed = Number(
          await client.eval(
            RECLAIM_CORRUPT_LOCK_LUA,
            1,
            key,
            JSON.stringify(inProgressPayload),
            String(lockTtlMs),
          ),
        );
        if (reclaimed === 1) {
          return { status: "acquired", ownerToken };
        }
        return {
          status: "conflict",
          message:
            "A mutation with this Idempotency-Key is currently in-flight",
        };
      } else {
        await client.set(
          key,
          JSON.stringify(inProgressPayload),
          "PX",
          lockTtlMs,
        );
        return { status: "acquired", ownerToken };
      }
    }

    // 3. Transparent replay for completed mutations
    if (parsed.state === "COMPLETED" && parsed.response) {
      if (
        parsed.requestHash &&
        options.requestHash &&
        parsed.requestHash !== options.requestHash
      ) {
        return {
          status: "conflict",
          message:
            "Idempotency-Key was already used with a different request payload",
        };
      }
      return { status: "replayed", response: parsed.response };
    }

    // 4. In-progress state detected: atomically reclaim only if stale.
    // Real Redis uses a Lua compare-and-set so two concurrent callers cannot
    // both reclaim the same stale lock.
    if (supportsEval(client)) {
      const reclaimed = Number(
        await client.eval(
          RECLAIM_STALE_LOCK_LUA,
          1,
          key,
          JSON.stringify(inProgressPayload),
          String(lockTtlMs),
          String(Date.now()),
        ),
      );
      if (reclaimed === 1) {
        return { status: "acquired", ownerToken };
      }
      return {
        status: "conflict",
        message: "A mutation with this Idempotency-Key is currently in-flight",
      };
    }

    // Fallback for lightweight test doubles without EVAL support.
    // Same rule as the Lua script: a positive PTTL is a live (possibly renewed) lease.
    const pttl = await client.pttl(key);
    const isStale = pttl <= 0;
    if (isStale) {
      const reclaimed = await client.set(
        key,
        JSON.stringify(inProgressPayload),
        "PX",
        lockTtlMs,
      );
      if (reclaimed === "OK") {
        return { status: "acquired", ownerToken };
      }
    }

    return {
      status: "conflict",
      message: "A mutation with this Idempotency-Key is currently in-flight",
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Commits the completed response into Redis with a durable retention TTL.
 * Subsequent calls with the identical key will receive this cached response.
 *
 * When `options.ownerToken` is provided, the commit is fenced: it only succeeds
 * if the caller still owns the in-progress lock.
 */
export async function commitIdempotencyResponse(
  client: RedisClient,
  key: string,
  response: IdempotentResponse,
  options: IdempotencyOptions = {},
): Promise<boolean> {
  const retentionTtlSec = options.retentionTtlSec ?? 86400; // 24 hours
  const completedPayload: StoredIdempotencyRecord = {
    state: "COMPLETED",
    createdAt: Date.now(),
    completedAt: Date.now(),
    response,
    ...(options.ownerToken ? { token: options.ownerToken } : {}),
    ...(options.requestHash ? { requestHash: options.requestHash } : {}),
  };

  try {
    if (options.ownerToken && supportsEval(client)) {
      const committed = Number(
        await client.eval(
          COMMIT_OWNED_LOCK_LUA,
          1,
          key,
          JSON.stringify(completedPayload),
          options.ownerToken,
          String(retentionTtlSec),
        ),
      );
      return committed === 1;
    }

    const res = await client.set(
      key,
      JSON.stringify(completedPayload),
      "EX",
      retentionTtlSec,
    );
    return res === "OK";
  } catch {
    return false;
  }
}

/**
 * Releases the in-progress idempotency lock in Redis (e.g. when a downstream
 * database transaction fails or throws an exception). Allows the client to retry.
 *
 * When `options.ownerToken` is provided, the release is fenced: only the current
 * lock owner can delete the key.
 */
export async function releaseIdempotencyLock(
  client: RedisClient,
  key: string,
  options: IdempotencyOptions = {},
): Promise<boolean> {
  try {
    if (options.ownerToken && supportsEval(client)) {
      const released = Number(
        await client.eval(RELEASE_OWNED_LOCK_LUA, 1, key, options.ownerToken),
      );
      return released === 1;
    }

    const deleted = await client.del(key);
    return deleted > 0;
  } catch {
    return false;
  }
}

/**
 * Renews the lease of an in-progress idempotency lock, but only when the caller
 * still owns it. Prevents a long-running mutation from losing its lease.
 *
 * Atomically extends the Redis TTL and records `renewedAt` / `leaseExpiresAt`
 * on the stored record so operators can audit lease age without relying on the
 * immutable `createdAt` acquisition timestamp.
 *
 * KEYS[1]: lock key
 * ARGV[1]: owner token
 * ARGV[2]: new lock TTL in ms
 * ARGV[3]: current epoch ms
 *
 * Returns 1 if renewed, 0 otherwise.
 */
const RENEW_LEASE_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return 0
end
local ok, rec = pcall(cjson.decode, raw)
if not ok then
  return 0
end
if rec.state ~= 'IN_PROGRESS' then
  return 0
end
if rec.token ~= ARGV[1] then
  return 0
end
local ttlMs = tonumber(ARGV[2])
local now = tonumber(ARGV[3]) or 0
rec.renewedAt = now
rec.leaseExpiresAt = now + ttlMs
redis.call('SET', KEYS[1], cjson.encode(rec), 'PX', ARGV[2])
return 1
`;

/**
 * Renews the in-progress lease TTL for an idempotency key owned by `ownerToken`.
 * Returns true if the lease was renewed, false otherwise (lost ownership or not in progress).
 */
export async function renewIdempotencyLease(
  client: RedisClient,
  key: string,
  ownerToken: string,
  lockTtlMs: number = DEFAULT_LOCK_TTL_MS,
): Promise<boolean> {
  try {
    if (supportsEval(client)) {
      const renewed = Number(
        await client.eval(
          RENEW_LEASE_LUA,
          1,
          key,
          ownerToken,
          String(lockTtlMs),
          String(Date.now()),
        ),
      );
      return renewed === 1;
    }
    // Fallback: owner-fenced renewal for lightweight test doubles without EVAL.
    const raw = await client.get(key);
    if (!raw) return false;
    let parsed: StoredIdempotencyRecord;
    try {
      parsed = JSON.parse(raw) as StoredIdempotencyRecord;
    } catch {
      return false;
    }
    if (parsed.state !== "IN_PROGRESS" || parsed.token !== ownerToken) {
      return false;
    }
    const now = Date.now();
    const updated: StoredIdempotencyRecord = {
      ...parsed,
      renewedAt: now,
      leaseExpiresAt: now + lockTtlMs,
    };
    const res = await client.set(
      key,
      JSON.stringify(updated),
      "PX",
      lockTtlMs,
    );
    return res === "OK";
  } catch {
    return false;
  }
}

export interface LeaseRenewalOptions {
  /** Lock TTL in ms applied on each renewal (default: 10,000ms). */
  lockTtlMs?: number;
  /** Renewal interval in ms (default: max(1000, floor(lockTtlMs / 2))). */
  intervalMs?: number;
  /** Invoked once when the lease can no longer be renewed. */
  onLeaseLost?: (error: IdempotencyLeaseLostError) => void;
}

export interface LeaseRenewalHandle {
  /** Stops the renewal timer (safe to call multiple times). */
  stop(): void;
  /** Whether the caller still believes it holds the lease. */
  hasLease(): boolean;
  /** Number of successive renewal failures observed. */
  failureCount(): number;
}

/**
 * Starts a background, owner-fenced lease renewal loop for an in-progress
 * idempotency lock. When renewal fails (ownership lost, key expired, or Redis
 * unreachable) the lease is marked lost exactly once and `onLeaseLost` fires so
 * the request handler can stop treating its exclusivity guarantee as valid.
 */
export function startIdempotencyLeaseRenewal(
  client: RedisClient,
  key: string,
  ownerToken: string,
  options: LeaseRenewalOptions = {},
): LeaseRenewalHandle {
  const lockTtlMs = options.lockTtlMs ?? DEFAULT_LOCK_TTL_MS;
  const intervalMs =
    options.intervalMs ?? Math.max(1000, Math.floor(lockTtlMs / 2));
  let stopped = false;
  let leaseLost = false;
  let renewing = false;
  let failures = 0;

  const markLost = () => {
    if (leaseLost) return;
    leaseLost = true;
    failures += 1;
    try {
      options.onLeaseLost?.(new IdempotencyLeaseLostError(key, ownerToken));
    } catch {
      // Callback observers must never break the renewal loop cleanup.
    }
    stop();
  };

  const timer = setInterval(() => {
    if (stopped || renewing) return;
    renewing = true;
    void renewIdempotencyLease(client, key, ownerToken, lockTtlMs)
      .then((renewed) => {
        if (!renewed) {
          markLost();
        }
      })
      .finally(() => {
        renewing = false;
      });
  }, intervalMs);

  // Never keep the event loop alive solely for a lease heartbeat.
  if (typeof (timer as { unref?: () => void }).unref === "function") {
    (timer as { unref: () => void }).unref();
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
  }

  return {
    stop,
    hasLease: () => !leaseLost,
    failureCount: () => failures,
  };
}

/**
 * Atomically claims execution of an asynchronous event or message in Redis.
 * Uses atomic SET NX EX to ensure only one consumer process ever processes the event.
 * Returns `true` if the event was successfully claimed (first execution attempt),
 * or `false` if the event was already claimed or processed.
 *
 * @param client - ioredis client instance
 * @param eventId - Unique event identifier (or message deduplication ID)
 * @param ttlSeconds - Retention TTL in seconds (default: 86,400s / 24 hours)
 */
export async function claimEventIdempotency(
  client: RedisClient,
  eventId: string,
  ttlSeconds: number = 86400,
): Promise<boolean> {
  const key = `idempotency:event:${eventId}`;
  const result = await client.set(key, "1", "EX", ttlSeconds, "NX");
  return result === "OK";
}
