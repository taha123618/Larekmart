/**
 * Dynamic Feature Flagging Handle for API Gateway
 *
 * Backed by `@repo/redis` with OpenFeature-compatible evaluation semantics,
 * sub-millisecond local caching, and distributed pub/sub cache invalidation.
 */

import { createFeatureFlagEngine, type FeatureFlagEngine } from "@repo/redis";
import { redis } from "./redis.js";
import { logger } from "../observability/logger.js";

let subscriberClient: typeof redis.client | undefined;
if (
  process.env.NODE_ENV !== "test" &&
  typeof (redis.client as any)?.duplicate === "function"
) {
  subscriberClient = redis.client.duplicate({
    enableOfflineQueue: false,
    lazyConnect: false,
  });
  subscriberClient.on("error", (err: Error) => {
    logger.warn(
      `[FeatureFlags] Redis Pub/Sub subscriber error: ${err.message}`,
    );
  });
}

export const featureFlagEngine: FeatureFlagEngine = createFeatureFlagEngine({
  redis: redis.client,
  subscriberClient,
  keyPrefix: "ff:global:",
  cacheTtlMs: 15_000,
  logger,
});

export async function closeFeatureFlagEngine(): Promise<void> {
  await featureFlagEngine.close();
  if (subscriberClient) {
    try {
      await subscriberClient.quit();
    } catch {
      subscriberClient.disconnect();
    }
    subscriberClient = undefined;
  }
}
