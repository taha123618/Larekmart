/**
 * Dynamic Feature Flagging Handle for API Gateway
 *
 * Backed by `@repo/redis` with OpenFeature-compatible evaluation semantics,
 * sub-millisecond local caching, and distributed pub/sub cache invalidation.
 */

import {
  createFeatureFlagEngine,
  isClusterClient,
  type FeatureFlagEngine,
} from "@repo/redis";
import { redis } from "./redis.js";
import { logger } from "../observability/logger.js";

let subscriberClient: typeof redis.client | undefined;
if (
  process.env.NODE_ENV !== "test" &&
  typeof redis.client?.duplicate === "function"
) {
  // Redis and Cluster take different `duplicate` arguments, so branch on the
  // topology instead of casting.
  const subscriberOptions = { enableOfflineQueue: false, lazyConnect: false };
  subscriberClient = isClusterClient(redis.client)
    ? redis.client.duplicate(undefined, subscriberOptions)
    : redis.client.duplicate(subscriberOptions);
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
