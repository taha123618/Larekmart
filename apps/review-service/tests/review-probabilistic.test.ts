import assert from "node:assert/strict";
import { reviewCache } from "../src/cache/review-cache.js";
import { reviewService } from "../src/services/review.service.js";
import { summaryService } from "../src/services/summary.service.js";
import { reviewRepository } from "../src/repositories/review.repository.js";
import { voteRepository } from "../src/repositories/vote.repository.js";
import { reportRepository } from "../src/repositories/report.repository.js";
import { redis } from "../src/utils/redis.js";

export async function runReviewProbabilisticTests() {
  console.log(
    "\n=== Review Service CuckooFilter & HyperLogLog Test Suite ===\n",
  );

  const originalPfadd = redis.client.pfadd;
  const originalPfcount = redis.client.pfcount;
  const originalGetReviewById = reviewRepository.getReviewById;
  const originalCastVote = voteRepository.castVote;
  const originalCreateReport = reportRepository.createReport;
  const originalHasUserReported = reportRepository.hasUserReported;
  const originalFlagReview = reportRepository.flagReviewIfThresholdReached;
  const originalGetReportCount = reportRepository.getReportCount;

  const hllStore = new Map<string, Set<string>>();

  try {
    // Mock Redis HyperLogLog commands for deterministic, Redis-independent unit testing
    (redis.client as any).pfadd = async (key: string, ...items: string[]) => {
      let set = hllStore.get(key);
      if (!set) {
        set = new Set<string>();
        hllStore.set(key, set);
      }
      const before = set.size;
      for (const item of items) {
        set.add(item);
      }
      return set.size > before ? 1 : 0;
    };

    (redis.client as any).pfcount = async (...keys: string[]) => {
      const union = new Set<string>();
      for (const key of keys) {
        const set = hllStore.get(key);
        if (set) {
          for (const item of set) {
            union.add(item);
          }
        }
      }
      return union.size;
    };

    // 1. Direct CuckooFilter vote add / mightContain / delete
    console.log("1. Testing CuckooFilter vote tracking & deletion...");
    const r1 = "rev_cuckoo_1";
    const u1 = "usr_cuckoo_1";
    assert.equal(reviewCache.hasRecentVote(r1, u1), false);
    assert.equal(reviewCache.recordVote(r1, u1), true);
    assert.equal(reviewCache.hasRecentVote(r1, u1), true);
    assert.equal(reviewCache.removeVote(r1, u1), true);
    assert.equal(reviewCache.hasRecentVote(r1, u1), false);
    console.log("  ✓ CuckooFilter vote add, lookup, and delete verified");

    // 2. ReviewService.voteReview lifecycle (add -> remove -> re-add -> switch)
    console.log(
      "\n2. Testing ReviewService.voteReview CuckooFilter & HLL wiring...",
    );
    const productId = "prod_hll_vote_1";
    const reviewId = "rev_vote_flow_1";
    const voterId = "usr_voter_flow_1";

    (reviewRepository as any).getReviewById = async () => ({
      id: reviewId,
      productId,
      userId: "usr_author_other",
      status: "APPROVED",
      helpfulCount: 1,
      unhelpfulCount: 0,
    });

    let nextVoteAction: "added" | "removed" | "switched" = "added";
    (voteRepository as any).castVote = async (
      _rId: string,
      _uId: string,
      voteType: "HELPFUL" | "UNHELPFUL",
    ) => ({ action: nextVoteAction, voteType });

    await reviewService.voteReview(reviewId, voterId, "HELPFUL");
    assert.equal(
      reviewCache.hasRecentVote(reviewId, voterId),
      true,
      "Vote add must populate CuckooFilter",
    );
    assert.equal(
      await reviewCache.getUniqueVoterCount(productId),
      1,
      "Vote add must track unique voter in HyperLogLog",
    );

    nextVoteAction = "removed";
    await reviewService.voteReview(reviewId, voterId, "HELPFUL");
    assert.equal(
      reviewCache.hasRecentVote(reviewId, voterId),
      false,
      "Vote removal must delete (reviewId, userId) from CuckooFilter",
    );

    nextVoteAction = "added";
    await reviewService.voteReview(reviewId, voterId, "HELPFUL");
    assert.equal(
      reviewCache.hasRecentVote(reviewId, voterId),
      true,
      "Re-voting must re-add (reviewId, userId) to CuckooFilter",
    );

    nextVoteAction = "switched";
    await reviewService.voteReview(reviewId, voterId, "UNHELPFUL");
    assert.equal(
      reviewCache.hasRecentVote(reviewId, voterId),
      true,
      "Switching vote must keep (reviewId, userId) in CuckooFilter",
    );
    console.log("  ✓ voteReview CuckooFilter add/delete/switch & HLL verified");

    // 3. ReviewService.reportReview duplicate detection & false-positive guard
    console.log(
      "\n3. Testing ReviewService.reportReview CuckooFilter fast-detect...",
    );
    const reportReviewId = "rev_report_flow_1";
    const reporterId = "usr_reporter_1";
    let dbHasReportedCalls = 0;
    let dbCreateReportCalls = 0;
    let dbReported = false;

    (reviewRepository as any).getReviewById = async () => ({
      id: reportReviewId,
      productId,
      userId: "usr_author_other",
      status: "APPROVED",
    });
    (reportRepository as any).hasUserReported = async () => {
      dbHasReportedCalls++;
      return dbReported;
    };
    (reportRepository as any).createReport = async () => {
      dbCreateReportCalls++;
      dbReported = true;
      return {
        id: "rep_1",
        reviewId: reportReviewId,
        userId: reporterId,
        reason: "SPAM",
        createdAt: new Date(),
      };
    };
    (reportRepository as any).flagReviewIfThresholdReached = async () => false;
    (reportRepository as any).getReportCount = async () => 1;

    // First report: CuckooFilter negative -> skips DB hasUserReported check
    await reviewService.reportReview(reportReviewId, reporterId, "SPAM");
    assert.equal(dbHasReportedCalls, 0, "Fast path must skip DB check");
    assert.equal(dbCreateReportCalls, 1);
    assert.equal(reviewCache.hasRecentReport(reportReviewId, reporterId), true);

    // Second report: CuckooFilter positive -> confirms in DB and rejects
    await assert.rejects(
      () => reviewService.reportReview(reportReviewId, reporterId, "SPAM"),
      /already reported/,
    );
    assert.equal(dbHasReportedCalls, 1);
    assert.equal(dbCreateReportCalls, 1);

    // False-positive guard: CuckooFilter positive, DB says false -> allows report
    const fpReviewId = "rev_report_fp_1";
    const fpUserId = "usr_report_fp_1";
    reviewCache.recordReport(fpReviewId, fpUserId);
    dbReported = false;
    await reviewService.reportReview(fpReviewId, fpUserId, "OFF_TOPIC");
    assert.equal(dbHasReportedCalls, 2);
    assert.equal(dbCreateReportCalls, 2);
    console.log(
      "  ✓ reportReview CuckooFilter fast-detect & DB confirmation verified",
    );

    // 4. HyperLogLog unique reviewers/voters/participants per product
    console.log(
      "\n4. Testing HyperLogLog unique reviewers & voters per product...",
    );
    const hllProduct = "prod_hll_stats_99";
    await reviewCache.trackUniqueReviewer(hllProduct, "user_A");
    await reviewCache.trackUniqueReviewer(hllProduct, "user_A"); // duplicate
    await reviewCache.trackUniqueReviewer(hllProduct, "user_B");

    await reviewCache.trackUniqueVoter(hllProduct, "user_B"); // overlaps with reviewer
    await reviewCache.trackUniqueVoter(hllProduct, "user_C");
    await reviewCache.trackUniqueVoter(hllProduct, "user_D");

    const stats = await summaryService.getProductEngagementStats(hllProduct);
    assert.equal(stats.productId, hllProduct);
    assert.equal(stats.uniqueReviewers, 2);
    assert.equal(stats.uniqueVoters, 3);
    assert.equal(stats.uniqueParticipants, 4); // union: A, B, C, D
    console.log(
      "  ✓ HyperLogLog unique reviewers (2), voters (3), union (4) verified",
    );
  } finally {
    (redis.client as any).pfadd = originalPfadd;
    (redis.client as any).pfcount = originalPfcount;
    (reviewRepository as any).getReviewById = originalGetReviewById;
    (voteRepository as any).castVote = originalCastVote;
    (reportRepository as any).createReport = originalCreateReport;
    (reportRepository as any).hasUserReported = originalHasUserReported;
    (reportRepository as any).flagReviewIfThresholdReached = originalFlagReview;
    (reportRepository as any).getReportCount = originalGetReportCount;

    try {
      await redis.close();
    } catch {
      // Ignored during teardown
    }
  }
}
