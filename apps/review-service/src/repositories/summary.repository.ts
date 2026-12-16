import { eq, and, sql, desc } from "drizzle-orm";
import { db } from "../db/connection.js";
import { productRatingSummaries, reviews } from "../db/schema.js";

export class SummaryRepository {
  async getSummary(productId: string) {
    const [summary] = await db
      .select()
      .from(productRatingSummaries)
      .where(eq(productRatingSummaries.productId, productId))
      .limit(1);

    if (!summary) {
      return {
        productId,
        averageRating: 0,
        reviewCount: 0,
        fiveStarCount: 0,
        fourStarCount: 0,
        threeStarCount: 0,
        twoStarCount: 0,
        oneStarCount: 0,
        verifiedCount: 0,
        lastCalculatedAt: new Date(),
      };
    }

    return {
      productId: summary.productId,
      averageRating: parseFloat(summary.averageRating),
      reviewCount: summary.reviewCount,
      fiveStarCount: summary.fiveStarCount,
      fourStarCount: summary.fourStarCount,
      threeStarCount: summary.threeStarCount,
      twoStarCount: summary.twoStarCount,
      oneStarCount: summary.oneStarCount,
      verifiedCount: summary.verifiedCount,
      lastCalculatedAt: summary.lastCalculatedAt,
    };
  }

  async getAllSummaries(page = 1, limit = 20) {
    const offset = (page - 1) * limit;
    const items = await db
      .select()
      .from(productRatingSummaries)
      .orderBy(desc(productRatingSummaries.lastCalculatedAt))
      .limit(limit)
      .offset(offset);

    const [countResult] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(productRatingSummaries);

    const total = countResult?.total ?? 0;
    return {
      items: items.map((s) => ({
        ...s,
        averageRating: parseFloat(s.averageRating),
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async recalculateAll() {
    // Single GROUP BY aggregate across all products (eliminating N+1 per-product queries).
    // Conditional CASE filters ensure products with only non-approved reviews still reset to 0.
    const aggregated = await db
      .select({
        productId: reviews.productId,
        reviewCount: sql<number>`count(case when ${reviews.status} = 'APPROVED' then 1 end)::int`,
        averageRating: sql<number>`coalesce(round(avg(case when ${reviews.status} = 'APPROVED' then ${reviews.rating} end), 2), 0)::float`,
        fiveStarCount: sql<number>`count(case when ${reviews.status} = 'APPROVED' and ${reviews.rating} = 5 then 1 end)::int`,
        fourStarCount: sql<number>`count(case when ${reviews.status} = 'APPROVED' and ${reviews.rating} = 4 then 1 end)::int`,
        threeStarCount: sql<number>`count(case when ${reviews.status} = 'APPROVED' and ${reviews.rating} = 3 then 1 end)::int`,
        twoStarCount: sql<number>`count(case when ${reviews.status} = 'APPROVED' and ${reviews.rating} = 2 then 1 end)::int`,
        oneStarCount: sql<number>`count(case when ${reviews.status} = 'APPROVED' and ${reviews.rating} = 1 then 1 end)::int`,
        verifiedCount: sql<number>`count(case when ${reviews.status} = 'APPROVED' and ${reviews.isVerifiedPurchase} = true then 1 end)::int`,
      })
      .from(reviews)
      .groupBy(reviews.productId);

    const now = new Date();
    const upsertRows = aggregated.map((row) => ({
      productId: row.productId,
      averageRating: (row.averageRating ?? 0).toFixed(2),
      reviewCount: row.reviewCount ?? 0,
      fiveStarCount: row.fiveStarCount ?? 0,
      fourStarCount: row.fourStarCount ?? 0,
      threeStarCount: row.threeStarCount ?? 0,
      twoStarCount: row.twoStarCount ?? 0,
      oneStarCount: row.oneStarCount ?? 0,
      verifiedCount: row.verifiedCount ?? 0,
      lastCalculatedAt: now,
    }));

    // Batched multi-row upserts (500 rows/chunk) stay well under PostgreSQL's parameter ceiling
    const BATCH_SIZE = 500;
    for (let i = 0; i < upsertRows.length; i += BATCH_SIZE) {
      const batch = upsertRows.slice(i, i + BATCH_SIZE);
      await db
        .insert(productRatingSummaries)
        .values(batch)
        .onConflictDoUpdate({
          target: productRatingSummaries.productId,
          set: {
            averageRating: sql`excluded.average_rating`,
            reviewCount: sql`excluded.review_count`,
            fiveStarCount: sql`excluded.five_star_count`,
            fourStarCount: sql`excluded.four_star_count`,
            threeStarCount: sql`excluded.three_star_count`,
            twoStarCount: sql`excluded.two_star_count`,
            oneStarCount: sql`excluded.one_star_count`,
            verifiedCount: sql`excluded.verified_count`,
            lastCalculatedAt: sql`excluded.last_calculated_at`,
          },
        });
    }

    const summaries = upsertRows.map((row) => ({
      ...row,
      averageRating: parseFloat(row.averageRating),
    }));

    return { recalculatedCount: summaries.length, summaries };
  }

  async recalculateSummary(productId: string) {
    // Aggregate over approved reviews for this product
    const [stats] = await db
      .select({
        reviewCount: sql<number>`count(*)::int`,
        averageRating: sql<number>`coalesce(round(avg(${reviews.rating}), 2), 0)::float`,
        fiveStarCount: sql<number>`count(case when ${reviews.rating} = 5 then 1 end)::int`,
        fourStarCount: sql<number>`count(case when ${reviews.rating} = 4 then 1 end)::int`,
        threeStarCount: sql<number>`count(case when ${reviews.rating} = 3 then 1 end)::int`,
        twoStarCount: sql<number>`count(case when ${reviews.rating} = 2 then 1 end)::int`,
        oneStarCount: sql<number>`count(case when ${reviews.rating} = 1 then 1 end)::int`,
        verifiedCount: sql<number>`count(case when ${reviews.isVerifiedPurchase} = true then 1 end)::int`,
      })
      .from(reviews)
      .where(
        and(eq(reviews.productId, productId), eq(reviews.status, "APPROVED")),
      );

    const reviewCount = stats?.reviewCount ?? 0;
    const averageRating = (stats?.averageRating ?? 0).toFixed(2);
    const fiveStarCount = stats?.fiveStarCount ?? 0;
    const fourStarCount = stats?.fourStarCount ?? 0;
    const threeStarCount = stats?.threeStarCount ?? 0;
    const twoStarCount = stats?.twoStarCount ?? 0;
    const oneStarCount = stats?.oneStarCount ?? 0;
    const verifiedCount = stats?.verifiedCount ?? 0;

    await db
      .insert(productRatingSummaries)
      .values({
        productId,
        averageRating,
        reviewCount,
        fiveStarCount,
        fourStarCount,
        threeStarCount,
        twoStarCount,
        oneStarCount,
        verifiedCount,
        lastCalculatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: productRatingSummaries.productId,
        set: {
          averageRating,
          reviewCount,
          fiveStarCount,
          fourStarCount,
          threeStarCount,
          twoStarCount,
          oneStarCount,
          verifiedCount,
          lastCalculatedAt: new Date(),
        },
      });

    return {
      productId,
      averageRating: parseFloat(averageRating),
      reviewCount,
      fiveStarCount,
      fourStarCount,
      threeStarCount,
      twoStarCount,
      oneStarCount,
      verifiedCount,
      lastCalculatedAt: new Date(),
    };
  }
}

export const summaryRepository = new SummaryRepository();
