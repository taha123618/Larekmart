import { summaryRepository } from "../repositories/summary.repository.js";
import { reviewCache } from "../cache/review-cache.js";
import { publishRatingSummaryUpdated } from "../publishers/review.publisher.js";
import type { ProductRatingSummary } from "@repo/types";

export class SummaryService {
  private inFlightSummaries = new Map<string, Promise<ProductRatingSummary>>();

  async getProductRatingSummary(
    productId: string,
  ): Promise<ProductRatingSummary> {
    const cached = await reviewCache.getSummary(productId);
    if (cached) {
      return cached;
    }

    // SingleFlight coalescing: coalesce concurrent requests for the same productId
    const inFlight = this.inFlightSummaries.get(productId);
    if (inFlight) {
      return await inFlight;
    }

    const promise = (async () => {
      try {
        const summary = await summaryRepository.getSummary(productId);
        await reviewCache.setSummary(productId, summary);
        return summary;
      } finally {
        this.inFlightSummaries.delete(productId);
      }
    })();

    this.inFlightSummaries.set(productId, promise);
    return await promise;
  }

  async recalculateAndPublish(
    productId: string,
  ): Promise<ProductRatingSummary> {
    const summary = await summaryRepository.recalculateSummary(productId);
    await reviewCache.setSummary(productId, summary);

    await publishRatingSummaryUpdated({
      productId: summary.productId,
      averageRating: summary.averageRating,
      reviewCount: summary.reviewCount,
      distribution: {
        1: summary.oneStarCount,
        2: summary.twoStarCount,
        3: summary.threeStarCount,
        4: summary.fourStarCount,
        5: summary.fiveStarCount,
      },
      verifiedCount: summary.verifiedCount,
      updatedAt: summary.lastCalculatedAt.toISOString(),
    });

    return summary;
  }

  async getAllSummaries(page = 1, limit = 20) {
    return await summaryRepository.getAllSummaries(page, limit);
  }

  async getProductEngagementStats(productId: string): Promise<{
    productId: string;
    uniqueReviewers: number;
    uniqueVoters: number;
    uniqueParticipants: number;
  }> {
    const [uniqueReviewers, uniqueVoters, uniqueParticipants] =
      await Promise.all([
        reviewCache.getUniqueReviewerCount(productId),
        reviewCache.getUniqueVoterCount(productId),
        reviewCache.getUniqueParticipantCount(productId),
      ]);

    return {
      productId,
      uniqueReviewers,
      uniqueVoters,
      uniqueParticipants,
    };
  }

  async recalculateAll() {
    return await summaryRepository.recalculateAll();
  }
}

export const summaryService = new SummaryService();
