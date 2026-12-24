import {
  createRedisClient,
  createTenantWarehouseHashTag,
  DEFAULT_TENANT_ID,
} from "@repo/redis";

/**
 * Quota-based stock allocation across physically independent Redis shards.
 *
 * Each shard owns a local quota counter for a SKU and performs its deduction
 * with a single-key Lua script. A coordinator distributes the requested
 * quantity across shards, records per-shard claims for compensation, and rolls
 * back every newly acquired allocation when the total quota is insufficient.
 *
 * This is deliberately separate from the single-instance sub-bucket gatekeeper:
 * sub-buckets spread Redis CPU load on one shard, while quota shards spread both
 * CPU and memory across separate Redis primary endpoints.
 */

export interface QuotaItemKey {
  productId: number;
  variantId: string;
  warehouseId: string;
  tenantId?: string;
}

export interface QuotaShardConfig {
  id: string;
  store: QuotaShardStore;
  weight?: number;
}

export type QuotaClaimStatus =
  | "CLAIMED"
  | "ALREADY_CLAIMED"
  | "INSUFFICIENT"
  | "CONFLICT"
  | "UNINITIALIZED";

export interface QuotaClaimOutcome {
  status: QuotaClaimStatus;
  quantity: number;
  available: number;
}

export interface QuotaShardStore {
  claim(params: {
    quotaKey: string;
    claimKey: string;
    quantity: number;
    ttlSeconds: number;
    fingerprint: string;
  }): Promise<QuotaClaimOutcome>;
  rollback(params: { quotaKey: string; claimKey: string }): Promise<number>;
  finalize(params: { claimKey: string }): Promise<void>;
  getAvailable(quotaKey: string): Promise<number>;
  setQuota(quotaKey: string, quantity: number): Promise<void>;
  increment(quotaKey: string, quantity: number): Promise<number>;
}

export type QuotaPrecheckResult =
  | { success: true; remainingQuantity: number; alreadyClaimed: boolean }
  | {
      success: false;
      reason: "INSUFFICIENT_STOCK";
      availableQuantity: number;
    }
  | { success: false; reason: "ITEM_NOT_FOUND" }
  | {
      success: false;
      reason: "RESERVATION_CONFLICT";
      message: string;
    };

export function buildQuotaKey(
  itemKey: QuotaItemKey,
  shardId: string,
): string {
  const tag = createTenantWarehouseHashTag(
    itemKey.warehouseId,
    itemKey.tenantId ?? DEFAULT_TENANT_ID,
  );
  return `stock:quota:${tag}:${itemKey.productId}:${itemKey.variantId}:${shardId}`;
}

export function buildQuotaClaimKey(
  itemKey: QuotaItemKey,
  shardId: string,
  referenceId: string,
): string {
  return `${buildQuotaKey(itemKey, shardId)}:claim:${referenceId}`;
}

function defaultFingerprint(itemKey: QuotaItemKey, quantity: number): string {
  return `${itemKey.tenantId ?? DEFAULT_TENANT_ID}:${itemKey.warehouseId}:${itemKey.productId}:${itemKey.variantId}:${quantity}`;
}

function stableShardOrder<T>(items: T[], seed: string): T[] {
  if (items.length <= 1) return items;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const offset = Math.abs(hash) % items.length;
  return [...items.slice(offset), ...items.slice(0, offset)];
}

/**
 * Splits an integer total across shards according to relative weights using the
 * largest-remainder method, guaranteeing the sum equals `total` exactly.
 */
export function splitQuotaByWeight(
  total: number,
  weights: number[],
): number[] {
  const normalizedTotal = Math.max(0, Math.floor(total));
  if (weights.length === 0) return [];
  const safeWeights = weights.map((w) =>
    Number.isFinite(w) && w > 0 ? w : 1,
  );
  const weightSum = safeWeights.reduce((sum, weight) => sum + weight, 0);
  if (normalizedTotal === 0) return safeWeights.map(() => 0);

  const exact = safeWeights.map(
    (weight) => (normalizedTotal * weight) / weightSum,
  );
  const floors = exact.map((value) => Math.floor(value));
  let remainder = normalizedTotal - floors.reduce((sum, value) => sum + value, 0);
  const indexed = exact
    .map((value, index) => ({ index, fraction: value - floors[index]! }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);

  for (let i = 0; i < indexed.length && remainder > 0; i++) {
    floors[indexed[i]!.index]! += 1;
    remainder -= 1;
  }
  return floors;
}

export class QuotaStockAllocator {
  private readonly shards: QuotaShardConfig[];
  private readonly ttlSeconds: number;

  constructor(options: { shards: QuotaShardConfig[]; ttlSeconds?: number }) {
    if (!options.shards.length) {
      throw new Error("QuotaStockAllocator requires at least one shard");
    }
    this.shards = options.shards;
    this.ttlSeconds = Math.max(1, options.ttlSeconds ?? 900);
  }

  private quotaKey(itemKey: QuotaItemKey, shardId: string): string {
    return buildQuotaKey(itemKey, shardId);
  }

  private claimKey(
    itemKey: QuotaItemKey,
    shardId: string,
    referenceId: string,
  ): string {
    return buildQuotaClaimKey(itemKey, shardId, referenceId);
  }

  async precheckAndClaim(params: {
    itemKey: QuotaItemKey;
    quantity: number;
    referenceId: string;
    fingerprint?: string;
    ttlSeconds?: number;
  }): Promise<QuotaPrecheckResult> {
    const { itemKey, referenceId } = params;
    const quantity = Math.floor(params.quantity);
    if (quantity <= 0) {
      return {
        success: false,
        reason: "INSUFFICIENT_STOCK",
        availableQuantity: 0,
      };
    }

    const fingerprint =
      params.fingerprint ?? defaultFingerprint(itemKey, quantity);
    const ttl = Math.min(
      Math.max(1, params.ttlSeconds ?? this.ttlSeconds),
      3300,
    );
    const orderedShards = stableShardOrder(this.shards, referenceId);
    const newClaims: Array<{ shard: QuotaShardConfig; quantity: number }> = [];
    let remaining = quantity;
    let existingApplied = 0;

    for (const shard of orderedShards) {
      if (remaining <= 0) break;
      let outcome: QuotaClaimOutcome;
      try {
        outcome = await shard.store.claim({
          quotaKey: this.quotaKey(itemKey, shard.id),
          claimKey: this.claimKey(itemKey, shard.id, referenceId),
          quantity: remaining,
          ttlSeconds: ttl,
          fingerprint,
        });
      } catch (error) {
        await this.rollbackNewClaims(itemKey, referenceId, newClaims);
        throw error;
      }

      if (outcome.status === "CONFLICT") {
        await this.rollbackNewClaims(itemKey, referenceId, newClaims);
        return {
          success: false,
          reason: "RESERVATION_CONFLICT",
          message:
            "referenceId reused with different reservation attributes",
        };
      }
      if (outcome.status === "CLAIMED" && outcome.quantity > 0) {
        newClaims.push({ shard, quantity: outcome.quantity });
        remaining -= outcome.quantity;
      } else if (
        outcome.status === "ALREADY_CLAIMED" &&
        outcome.quantity > 0
      ) {
        existingApplied += outcome.quantity;
        remaining -= outcome.quantity;
      }
    }

    if (remaining > 0) {
      await this.rollbackNewClaims(itemKey, referenceId, newClaims);
      const availableQuantity = await this.getTotalAvailable(itemKey).catch(
        () => 0,
      );
      return {
        success: false,
        reason: "INSUFFICIENT_STOCK",
        availableQuantity,
      };
    }

    const remainingQuantity = await this.getTotalAvailable(itemKey).catch(
      () => 0,
    );
    return {
      success: true,
      remainingQuantity,
      alreadyClaimed: newClaims.length === 0 && existingApplied > 0,
    };
  }

  private async rollbackNewClaims(
    itemKey: QuotaItemKey,
    referenceId: string,
    claims: Array<{ shard: QuotaShardConfig; quantity: number }>,
  ): Promise<void> {
    await Promise.allSettled(
      claims.map(({ shard }) =>
        shard.store.rollback({
          quotaKey: this.quotaKey(itemKey, shard.id),
          claimKey: this.claimKey(itemKey, shard.id, referenceId),
        }),
      ),
    );
  }

  async rollbackClaim(params: {
    itemKey: QuotaItemKey;
    referenceId: string;
  }): Promise<void> {
    await Promise.allSettled(
      this.shards.map((shard) =>
        shard.store.rollback({
          quotaKey: this.quotaKey(params.itemKey, shard.id),
          claimKey: this.claimKey(
            params.itemKey,
            shard.id,
            params.referenceId,
          ),
        }),
      ),
    );
  }

  async finalizeClaim(params: {
    itemKey: QuotaItemKey;
    referenceId: string;
  }): Promise<void> {
    await Promise.allSettled(
      this.shards.map((shard) =>
        shard.store.finalize({
          claimKey: this.claimKey(
            params.itemKey,
            shard.id,
            params.referenceId,
          ),
        }),
      ),
    );
  }

  async setStockCounter(
    itemKey: QuotaItemKey,
    quantity: number,
  ): Promise<void> {
    const weights = this.shards.map((shard) => shard.weight ?? 1);
    const allocation = splitQuotaByWeight(quantity, weights);
    await Promise.all(
      this.shards.map((shard, index) =>
        shard.store.setQuota(
          this.quotaKey(itemKey, shard.id),
          allocation[index] ?? 0,
        ),
      ),
    );
  }

  async incrementStockCounter(
    itemKey: QuotaItemKey,
    quantity: number,
  ): Promise<void> {
    if (quantity <= 0) return;
    const weights = this.shards.map((shard) => shard.weight ?? 1);
    const allocation = splitQuotaByWeight(quantity, weights);
    await Promise.allSettled(
      this.shards.map((shard, index) =>
        shard.store.increment(
          this.quotaKey(itemKey, shard.id),
          allocation[index] ?? 0,
        ),
      ),
    );
  }

  async getTotalAvailable(itemKey: QuotaItemKey): Promise<number> {
    const values = await Promise.all(
      this.shards.map((shard) =>
        shard.store.getAvailable(this.quotaKey(itemKey, shard.id)),
      ),
    );
    return values.reduce((sum, value) => sum + value, 0);
  }
}

const CLAIM_QUOTA_LUA = `
local existing = redis.call('GET', KEYS[2])
if existing then
  local sep = string.find(existing, ':')
  local qty = tonumber(string.sub(existing, 0, sep - 1)) or 0
  local fp = string.sub(existing, sep + 1)
  local available = tonumber(redis.call('GET', KEYS[1]) or '0')
  if fp ~= ARGV[3] then
    return { 3, qty, available }
  end
  return { 2, qty, available }
end
local available = tonumber(redis.call('GET', KEYS[1]) or '-1')
if available < 0 then
  return { -1, 0, 0 }
end
local requested = tonumber(ARGV[1])
local take = math.min(requested, available)
if take <= 0 then
  return { 0, 0, available }
end
redis.call('DECRBY', KEYS[1], take)
redis.call('SET', KEYS[2], tostring(take) .. ':' .. ARGV[3], 'EX', tonumber(ARGV[2]))
return { 1, take, available - take }
`;

const ROLLBACK_QUOTA_LUA = `
local existing = redis.call('GET', KEYS[2])
if not existing then
  return 0
end
local sep = string.find(existing, ':')
local qty = tonumber(string.sub(existing, 0, sep - 1)) or 0
if qty > 0 then
  if redis.call('EXISTS', KEYS[1]) == 1 then
    redis.call('INCRBY', KEYS[1], qty)
  else
    redis.call('SET', KEYS[1], qty)
  end
end
redis.call('DEL', KEYS[2])
return qty
`;

const INCREMENT_QUOTA_LUA = `
if redis.call('EXISTS', KEYS[1]) == 0 then
  return -1
end
return redis.call('INCRBY', KEYS[1], ARGV[1])
`;

type RedisClient = ReturnType<typeof createRedisClient>;

/**
 * Production shard store backed by one Redis endpoint (standalone or Redis
 * Cluster). Keys for a SKU share the `{tenant:warehouse}` hash tag, so both
 * keys always land in the same slot when the endpoint is a cluster.
 */
export class RedisQuotaShardStore implements QuotaShardStore {
  constructor(private readonly client: RedisClient) {}

  async claim(params: {
    quotaKey: string;
    claimKey: string;
    quantity: number;
    ttlSeconds: number;
    fingerprint: string;
  }): Promise<QuotaClaimOutcome> {
    const raw = (await this.client.eval(
      CLAIM_QUOTA_LUA,
      2,
      params.quotaKey,
      params.claimKey,
      String(params.quantity),
      String(params.ttlSeconds),
      params.fingerprint,
    )) as [number, number, number];

    const [code, quantity, available] = raw.map(Number) as [
      number,
      number,
      number,
    ];
    if (code === 1) {
      return { status: "CLAIMED", quantity, available };
    }
    if (code === 2) {
      return { status: "ALREADY_CLAIMED", quantity, available };
    }
    if (code === 3) {
      return { status: "CONFLICT", quantity, available };
    }
    if (code === -1) {
      return { status: "UNINITIALIZED", quantity: 0, available: 0 };
    }
    return { status: "INSUFFICIENT", quantity: 0, available };
  }

  async rollback(params: {
    quotaKey: string;
    claimKey: string;
  }): Promise<number> {
    const restored = await this.client.eval(
      ROLLBACK_QUOTA_LUA,
      2,
      params.quotaKey,
      params.claimKey,
    );
    return Number(restored) || 0;
  }

  async finalize(params: { claimKey: string }): Promise<void> {
    await this.client.del(params.claimKey);
  }

  async getAvailable(quotaKey: string): Promise<number> {
    const value = await this.client.get(quotaKey);
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  async setQuota(quotaKey: string, quantity: number): Promise<void> {
    await this.client.set(quotaKey, String(Math.max(0, Math.floor(quantity))));
  }

  async increment(quotaKey: string, quantity: number): Promise<number> {
    if (quantity <= 0) return 0;
    const result = await this.client.eval(
      INCREMENT_QUOTA_LUA,
      1,
      quotaKey,
      String(quantity),
    );
    return Number(result) || 0;
  }
}

let cachedAllocator: {
  configKey: string;
  allocator: QuotaStockAllocator;
} | null = null;

/**
 * Lazily builds a quota allocator from `REDIS_STOCK_SHARD_URLS` (comma-separated
 * Redis URLs). Optional `REDIS_STOCK_SHARD_WEIGHTS` may supply matching weights
 * (e.g. `2,1,1`). Returns null when sharding is not configured, preserving the
 * default single-gatekeeper behavior.
 */
export function createQuotaStockAllocatorFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): QuotaStockAllocator | null {
  const urls = (env.REDIS_STOCK_SHARD_URLS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (urls.length === 0) return null;

  const rawWeights = (env.REDIS_STOCK_SHARD_WEIGHTS ?? "")
    .split(",")
    .map((value) => Number(value.trim()));
  const weights = urls.map((_, index) => {
    const value = rawWeights[index];
    return value !== undefined && Number.isFinite(value) && value > 0
      ? value
      : 1;
  });

  const ttlSeconds = Number(env.INVENTORY_QUOTA_CLAIM_TTL_SECONDS ?? 900);
  const shards: QuotaShardConfig[] = urls.map((url, index) => {
    const client = createRedisClient({
      url,
      serviceName: `inventory-service:quota-shard-${index}`,
    });
    return {
      id: `shard-${index}`,
      store: new RedisQuotaShardStore(client),
      weight: weights[index],
    };
  });

  return new QuotaStockAllocator({
    shards,
    ttlSeconds: Number.isFinite(ttlSeconds) ? ttlSeconds : 900,
  });
}

export function getQuotaStockAllocator(): QuotaStockAllocator | null {
  const configKey = [
    process.env.REDIS_STOCK_SHARD_URLS ?? "",
    process.env.REDIS_STOCK_SHARD_WEIGHTS ?? "",
    process.env.INVENTORY_QUOTA_CLAIM_TTL_SECONDS ?? "",
  ].join("|");
  if (cachedAllocator?.configKey === configKey) {
    return cachedAllocator.allocator;
  }
  const allocator = createQuotaStockAllocatorFromEnv(process.env);
  cachedAllocator = allocator ? { configKey, allocator } : null;
  return allocator;
}

export function resetQuotaStockAllocatorForTests(): void {
  cachedAllocator = null;
}
