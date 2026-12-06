import {
  cacheRead,
  cacheSet,
  cacheDel,
  CuckooFilter,
  hllAdd,
  hllCount,
} from "@repo/redis";
import { redis } from "../utils/redis.js";
import type { ProductRatingSummary } from "@repo/types";

const SUMMARY_TTL_SECONDS = 3600; // 1 hour

export class ReviewCache {
  private readonly voteFilter = new CuckooFilter({
    expectedItems: 100_000,
    bucketSize: 4,
    fingerprintBits: 12,
  });

  private readonly reportFilter = new CuckooFilter({
    expectedItems: 50_000,
    bucketSize: 4,
    fingerprintBits: 12,
  });

  private getSummaryKey(productId: string): string {
    return `summary:${productId}`;
  }

  private getInteractionKey(reviewId: string, userId: string): string {
    return `${reviewId}:${userId}`;
  }

  private getUniqueReviewersKey(productId: string): string {
    return `hll:reviewers:${productId}`;
  }

  private getUniqueVotersKey(productId: string): string {
    return `hll:voters:${productId}`;
  }

  // ── CuckooFilter: Fast Duplicate Vote / Report Detection ─────────────────

  hasRecentVote(reviewId: string, userId: string): boolean {
    return this.voteFilter.mightContain(
      this.getInteractionKey(reviewId, userId),
    );
  }

  recordVote(reviewId: string, userId: string): boolean {
    return this.voteFilter.add(this.getInteractionKey(reviewId, userId));
  }

  removeVote(reviewId: string, userId: string): boolean {
    return this.voteFilter.delete(this.getInteractionKey(reviewId, userId));
  }

  hasRecentReport(reviewId: string, userId: string): boolean {
    return this.reportFilter.mightContain(
      this.getInteractionKey(reviewId, userId),
    );
  }

  recordReport(reviewId: string, userId: string): boolean {
    return this.reportFilter.add(this.getInteractionKey(reviewId, userId));
  }

  removeReport(reviewId: string, userId: string): boolean {
    return this.reportFilter.delete(this.getInteractionKey(reviewId, userId));
  }

  // ── HyperLogLog: Approximate Unique Reviewers / Voters per Product ───────

  async trackUniqueReviewer(
    productId: string,
    userId: string,
  ): Promise<boolean> {
    return await hllAdd(
      redis.client,
      this.getUniqueReviewersKey(productId),
      userId,
    );
  }

  async trackUniqueVoter(productId: string, userId: string): Promise<boolean> {
    return await hllAdd(
      redis.client,
      this.getUniqueVotersKey(productId),
      userId,
    );
  }

  async getUniqueReviewerCount(productId: string): Promise<number> {
    return await hllCount(redis.client, this.getUniqueReviewersKey(productId));
  }

  async getUniqueVoterCount(productId: string): Promise<number> {
    return await hllCount(redis.client, this.getUniqueVotersKey(productId));
  }

  async getUniqueParticipantCount(productId: string): Promise<number> {
    return await hllCount(
      redis.client,
      this.getUniqueReviewersKey(productId),
      this.getUniqueVotersKey(productId),
    );
  }

  // ── Rating Summary Cache ─────────────────────────────────────────────────

  async getSummary(productId: string): Promise<ProductRatingSummary | null> {
    try {
      const key = this.getSummaryKey(productId);
      const res = await cacheRead<ProductRatingSummary>(redis.client, key);
      if (res.status === "hit" && res.value) {
        return res.value;
      }
      return null;
    } catch (err) {
      console.warn("Failed to read rating summary from cache:", err);
      return null;
    }
  }

  async setSummary(
    productId: string,
    summary: ProductRatingSummary,
    ttl = SUMMARY_TTL_SECONDS,
  ): Promise<void> {
    try {
      const key = this.getSummaryKey(productId);
      await cacheSet(redis.client, key, summary, ttl);
    } catch (err) {
      console.warn("Failed to set rating summary in cache:", err);
    }
  }

  async invalidateSummary(productId: string): Promise<void> {
    try {
      const key = this.getSummaryKey(productId);
      await cacheDel(redis.client, key);
    } catch (err) {
      console.warn("Failed to invalidate rating summary in cache:", err);
    }
  }
}

export const reviewCache = new ReviewCache();
