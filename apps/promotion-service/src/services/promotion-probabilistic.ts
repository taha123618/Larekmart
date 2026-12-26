import { CuckooFilter, hllAdd, hllCount, type RedisClient } from "@repo/redis";
import { redis } from "../utils/redis.js";
import { logger } from "../observability/metrics.js";

const DEFAULT_FILTER_EXPECTED_ITEMS = 100_000;
const CAMPAIGN_HLL_PREFIX = "campaign:unique_users";

export interface ProbabilisticFilterStats {
  size: number;
  capacity: number;
  loadFactor: number;
  byteSize: number;
}

/**
 * Probabilistic guard and cardinality tracker for promotion campaigns:
 * - CuckooFilter: fast in-memory detection of duplicate/replayed (campaignId, userId)
 *   coupon validation or redemption attempts, supporting O(1) delete on rollback/release.
 * - HyperLogLog (hllAdd/hllCount): approximate unique users per campaign in ~12 KB fixed Redis memory.
 */
export class CampaignProbabilisticTracker {
  private readonly attemptFilter: CuckooFilter;

  constructor(expectedItems = DEFAULT_FILTER_EXPECTED_ITEMS) {
    this.attemptFilter = new CuckooFilter({
      expectedItems,
      bucketSize: 4,
      fingerprintBits: 12,
    });
  }

  public formatAttemptKey(campaignId: string, userId: string): string {
    return `${campaignId}:${userId}`;
  }

  public getCampaignUniqueUsersKey(campaignId: string): string {
    return redis.keys.simple(`${CAMPAIGN_HLL_PREFIX}:${campaignId}`);
  }

  /**
   * Fast-checks whether `(campaignId, userId)` may already have an active/prior
   * validation or redemption attempt. False means definitely not seen.
   */
  public hasCampaignUserAttempt(campaignId: string, userId: string): boolean {
    if (!campaignId || !userId) return false;
    return this.attemptFilter.mightContain(
      this.formatAttemptKey(campaignId, userId),
    );
  }

  /**
   * Records a `(campaignId, userId)` attempt in the CuckooFilter.
   */
  public recordCampaignUserAttempt(
    campaignId: string,
    userId: string,
  ): boolean {
    if (!campaignId || !userId) return false;
    return this.attemptFilter.add(this.formatAttemptKey(campaignId, userId));
  }

  /**
   * Deletes one `(campaignId, userId)` fingerprint from the CuckooFilter
   * when a reservation is rolled back or released.
   */
  public removeCampaignUserAttempt(
    campaignId: string,
    userId: string,
  ): boolean {
    if (!campaignId || !userId) return false;
    return this.attemptFilter.delete(this.formatAttemptKey(campaignId, userId));
  }

  public clearAttempts(): void {
    this.attemptFilter.clear();
  }

  public getFilterStats(): ProbabilisticFilterStats {
    return {
      size: this.attemptFilter.size,
      capacity: this.attemptFilter.capacity,
      loadFactor: this.attemptFilter.loadFactor,
      byteSize: this.attemptFilter.byteSize,
    };
  }

  /**
   * Adds a user to the campaign's Redis HyperLogLog (~12 KB fixed per campaign).
   */
  public async trackCampaignUniqueUser(
    campaignId: string,
    userId: string,
    client: RedisClient = redis.client,
    ttlSeconds?: number,
  ): Promise<boolean> {
    if (!campaignId || !userId) return false;
    try {
      const key = this.getCampaignUniqueUsersKey(campaignId);
      return await hllAdd(client, key, userId, ttlSeconds);
    } catch (error) {
      logger.warn("Failed to track campaign unique user in HyperLogLog", {
        campaignId,
        error,
      });
      return false;
    }
  }

  /**
   * Returns the approximate unique user count for a campaign from Redis HyperLogLog.
   */
  public async getCampaignUniqueUsers(
    campaignId: string,
    client: RedisClient = redis.client,
  ): Promise<number> {
    if (!campaignId) return 0;
    try {
      const key = this.getCampaignUniqueUsersKey(campaignId);
      return await hllCount(client, key);
    } catch (error) {
      logger.warn("Failed to read campaign unique users from HyperLogLog", {
        campaignId,
        error,
      });
      return 0;
    }
  }

  /**
   * Returns the approximate union of unique users across multiple campaigns.
   */
  public async getCombinedCampaignUniqueUsers(
    campaignIds: string[],
    client: RedisClient = redis.client,
  ): Promise<number> {
    const keys = campaignIds
      .filter(Boolean)
      .map((id) => this.getCampaignUniqueUsersKey(id));
    if (keys.length === 0) return 0;
    try {
      return await hllCount(client, ...keys);
    } catch (error) {
      logger.warn(
        "Failed to read combined campaign unique users from HyperLogLog",
        {
          campaignIds,
          error,
        },
      );
      return 0;
    }
  }
}

export const promotionProbabilistic = new CampaignProbabilisticTracker();
