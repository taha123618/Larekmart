import { BloomFilter, cacheDel, cacheRead, cacheSet } from "@repo/redis";
import { env } from "../config/env.js";
import { cacheMetrics, logger } from "../observability/metrics.js";
import { redis } from "../utils/redis.js";

export { redis };

/**
 * In-memory Bloom filter protecting catalog lookups against repeated negative queries.
 */
export const catalogProductBloom = new BloomFilter({
  expectedItems: 250_000,
  falsePositiveRate: 0.01,
});
let bloomWarmed = false;

export function markCatalogBloomWarmed(warmed: boolean = true): void {
  bloomWarmed = warmed;
}

/** Redis Pub/Sub channel broadcasting new catalog keys across pods. */
export const CATALOG_BLOOM_SYNC_CHANNEL = "catalog:v1:bloom:sync";

let catalogBloomSubClient: ReturnType<typeof redis.client.duplicate> | null =
  null;

/**
 * Subscribes to cross-pod catalog Bloom updates so products projected by one
 * Kafka consumer pod never trigger false-negative 404s on sibling pods.
 */
export async function startCatalogBloomSync(): Promise<void> {
  if (catalogBloomSubClient) return;
  try {
    const sub = redis.client.duplicate();
    sub.on("error", () => {
      // Fail-open if Redis Pub/Sub is unavailable
    });
    sub.on("message", (channel: string, message: string) => {
      if (channel === CATALOG_BLOOM_SYNC_CHANNEL && message) {
        catalogProductBloom.add(message.trim());
      }
    });
    await sub.subscribe(CATALOG_BLOOM_SYNC_CHANNEL);
    catalogBloomSubClient = sub;
  } catch {
    // Best-effort startup
  }
}

/** Gracefully closes the catalog Bloom sync subscriber. */
export async function stopCatalogBloomSync(): Promise<void> {
  if (!catalogBloomSubClient) return;
  const sub = catalogBloomSubClient;
  catalogBloomSubClient = null;
  try {
    await sub.unsubscribe(CATALOG_BLOOM_SYNC_CHANNEL);
    await sub.quit();
  } catch {
    sub.disconnect();
  }
}

export function registerKnownCatalogKey(
  idOrSlug: string,
  options?: { broadcast?: boolean },
): void {
  const key = idOrSlug?.trim();
  if (key) {
    catalogProductBloom.add(key);
    if (options?.broadcast !== false) {
      void redis.client
        .publish(CATALOG_BLOOM_SYNC_CHANNEL, key)
        .catch(() => {});
    }
  }
}

export function mightCatalogKeyExist(idOrSlug: string): boolean {
  if (!bloomWarmed) return true;
  return catalogProductBloom.mightContain(idOrSlug);
}

export const CatalogCacheKeys = {
  productCard: (productId: string) => redis.keys.simple(`product:${productId}`),
  category: (categoryId: string, page: number = 1) =>
    redis.keys.simple(`category:${categoryId}:page:${page}`),
  categoryTree: () => redis.keys.simple("category:tree"),
  brand: (brandId: string) => redis.keys.simple(`brand:${brandId}`),
  collection: (slug: string) => redis.keys.simple(`collection:${slug}`),
  featured: () => redis.keys.simple("curated:featured"),
  newArrivals: () => redis.keys.simple("curated:new-arrivals"),
  bestSellers: () => redis.keys.simple("curated:best-sellers"),
};

export async function getCached<T>(key: string): Promise<T | null> {
  const result = await cacheRead<T>(redis.client, key);
  if (result.status === "hit" && result.value) {
    cacheMetrics.hits.inc({ cache_type: "catalog" });
    return result.value;
  }
  if (result.status === "miss") {
    cacheMetrics.misses.inc({ cache_type: "catalog" });
    return null;
  }
  if (result.status === "error") {
    cacheMetrics.errors.inc({ cache_type: "catalog" });
    return null;
  }
  return null;
}

export async function setCached<T>(
  key: string,
  data: T,
  ttlSeconds: number = env.CATALOG_CACHE_TTL_SECONDS,
): Promise<void> {
  try {
    await cacheSet(redis.client, key, data, ttlSeconds);
  } catch (err) {
    logger.warn("Failed to set catalog cache in Redis", {
      key,
      error: String(err),
    });
  }
}

/**
 * In-flight promise coalescing (SingleFlight) suppressing thundering herds
 * on concurrent cache misses.
 */
export class SingleFlightGroup {
  private calls = new Map<string, Promise<unknown>>();

  public async do<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.calls.get(key) as Promise<T> | undefined;
    if (existing) {
      return existing;
    }

    const promise = fn().finally(() => {
      this.calls.delete(key);
    });

    this.calls.set(key, promise);
    return promise;
  }
}

export const catalogSingleFlight = new SingleFlightGroup();

/**
 * Reads from Redis cache, or executes the fetcher function with SingleFlight
 * in-flight request coalescing to shield downstream databases from cache stampedes.
 */
export async function getCachedOrFetch<T>(
  key: string,
  fetcher: () => Promise<T>,
  ttlSeconds: number = env.CATALOG_CACHE_TTL_SECONDS,
): Promise<T> {
  const cached = await getCached<T>(key);
  if (cached !== null) {
    return cached;
  }

  return catalogSingleFlight.do(key, async () => {
    // Double check cache after acquiring in-flight slot
    const doubleCheck = await getCached<T>(key);
    if (doubleCheck !== null) {
      return doubleCheck;
    }

    const freshData = await fetcher();
    if (freshData !== null && freshData !== undefined) {
      await setCached(key, freshData, ttlSeconds);
    }
    return freshData;
  });
}

export async function invalidateKey(key: string): Promise<void> {
  try {
    await cacheDel(redis.client, key);
  } catch (err) {
    logger.warn("Failed to invalidate cache key in Redis", {
      key,
      error: String(err),
    });
  }
}

export async function invalidateProductCache(
  productId: string,
  categoryId?: string | null,
  brandId?: string | null,
): Promise<void> {
  try {
    const keysToDelete = [
      CatalogCacheKeys.productCard(productId),
      CatalogCacheKeys.featured(),
      CatalogCacheKeys.newArrivals(),
      CatalogCacheKeys.bestSellers(),
    ];

    if (categoryId) {
      keysToDelete.push(CatalogCacheKeys.category(categoryId, 1));
      keysToDelete.push(CatalogCacheKeys.category(categoryId, 2));
    }
    if (brandId) {
      keysToDelete.push(CatalogCacheKeys.brand(brandId));
    }

    for (const key of keysToDelete) {
      await cacheDel(redis.client, key);
    }
  } catch (err) {
    logger.warn("Failed to invalidate product cache", {
      productId,
      error: String(err),
    });
  }
}

export async function invalidateCategoryCache(
  categoryId: string,
): Promise<void> {
  try {
    await cacheDel(redis.client, CatalogCacheKeys.categoryTree());
    await cacheDel(redis.client, CatalogCacheKeys.category(categoryId, 1));
    await cacheDel(redis.client, CatalogCacheKeys.category(categoryId, 2));
  } catch (err) {
    logger.warn("Failed to invalidate category cache", {
      categoryId,
      error: String(err),
    });
  }
}

export async function invalidateCollectionCache(slug: string): Promise<void> {
  try {
    await cacheDel(redis.client, CatalogCacheKeys.collection(slug));
  } catch (err) {
    logger.warn("Failed to invalidate collection cache", {
      slug,
      error: String(err),
    });
  }
}
