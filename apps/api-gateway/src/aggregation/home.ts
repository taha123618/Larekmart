import type { FastifyPluginAsync } from "fastify";
import { services } from "../gateway/service-registry.js";
import { logger } from "../observability/logger.js";
import { GATEWAY_HEADERS } from "@repo/types";
import { env } from "../config/env.js";
import { singleFlight } from "../resilience/singleflight.js";
import { circuitBreaker } from "../resilience/circuit-breaker.js";

const CATALOG_TIMEOUT_MS = Number(process.env.HOME_CATALOG_TIMEOUT_MS || 2000);
const RECOMMENDATION_TIMEOUT_MS = Number(
  process.env.HOME_RECOMMENDATION_TIMEOUT_MS || 1200,
);

interface AggregationFetchResult {
  data: any;
  degraded: boolean;
}

/**
 * Fetches an upstream aggregation dependency with strict timeout,
 * circuit-breaker fast-fail (<1ms when OPEN), and latency feedback so a slow or
 * degraded recommendation/catalog dependency never stalls `/api/v1/home`.
 */
export async function fetchAggregationUpstream(
  serviceName: string,
  url: string,
  timeoutMs: number,
  headers: HeadersInit,
): Promise<AggregationFetchResult> {
  if (!circuitBreaker.isAvailable(serviceName)) {
    return { data: null, degraded: true };
  }

  const startMs = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers,
    });
    const latencyMs = performance.now() - startMs;

    if (!res.ok) {
      if (res.status >= 500 || res.status === 429) {
        circuitBreaker.recordFailure(serviceName, latencyMs);
      }
      return { data: null, degraded: true };
    }

    const data = await res.json();
    circuitBreaker.recordSuccess(serviceName, latencyMs);
    return { data, degraded: false };
  } catch {
    const latencyMs = performance.now() - startMs;
    circuitBreaker.recordFailure(serviceName, latencyMs);
    return { data: null, degraded: true };
  } finally {
    clearTimeout(timer);
  }
}

export const homeAggregationRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get("/api/v1/home", async (request, reply) => {
    const requestId =
      (request.headers[GATEWAY_HEADERS.REQUEST_ID] as string) ||
      String(request.id);

    const outboundHeaders: Record<string, string> = {
      [GATEWAY_HEADERS.REQUEST_ID]: requestId,
      [GATEWAY_HEADERS.INTERNAL_SECRET]: env.INTERNAL_SERVICE_SECRET,
      "Content-Type": "application/json",
    };

    const userId = request.authUserId;
    if (userId) {
      outboundHeaders[GATEWAY_HEADERS.USER_ID] = userId;
      if (request.userRole) {
        outboundHeaders[GATEWAY_HEADERS.USER_ROLE] = request.userRole;
      }
    }

    // Concurrent read aggregation with SingleFlight coalescing + CircuitBreaker fast-fail
    const [featuredProductsResult, categoriesResult, recommendationsResult] =
      await Promise.allSettled([
        singleFlight.do(
          "home:catalog:featured",
          () =>
            fetchAggregationUpstream(
              "catalog-service",
              `${services.catalog.url}/api/v1/catalog/featured`,
              CATALOG_TIMEOUT_MS,
              outboundHeaders,
            ),
          { label: "home-featured", timeoutMs: CATALOG_TIMEOUT_MS + 300 },
        ),
        singleFlight.do(
          "home:catalog:categories",
          () =>
            fetchAggregationUpstream(
              "catalog-service",
              `${services.catalog.url}/api/v1/catalog/categories`,
              CATALOG_TIMEOUT_MS,
              outboundHeaders,
            ),
          { label: "home-categories", timeoutMs: CATALOG_TIMEOUT_MS + 300 },
        ),
        userId
          ? singleFlight.do(
              `home:recommendations:user:${userId}`,
              () =>
                fetchAggregationUpstream(
                  "recommendation-service",
                  `${services.recommendation.url}/api/v1/recommendations/personalized?userId=${encodeURIComponent(userId)}`,
                  RECOMMENDATION_TIMEOUT_MS,
                  outboundHeaders,
                ),
              {
                label: "home-personalized-recommendations",
                timeoutMs: RECOMMENDATION_TIMEOUT_MS + 300,
              },
            )
          : singleFlight.do(
              "home:recommendations:trending",
              () =>
                fetchAggregationUpstream(
                  "recommendation-service",
                  `${services.recommendation.url}/api/v1/recommendations/trending`,
                  RECOMMENDATION_TIMEOUT_MS,
                  outboundHeaders,
                ),
              {
                label: "home-trending-recommendations",
                timeoutMs: RECOMMENDATION_TIMEOUT_MS + 300,
              },
            ),
      ]);

    const degradedServices = new Set<string>();

    const featuredRaw =
      featuredProductsResult.status === "fulfilled"
        ? featuredProductsResult.value
        : { data: null, degraded: true };
    if (featuredRaw.degraded) degradedServices.add("catalog-service");

    const categoriesRaw =
      categoriesResult.status === "fulfilled"
        ? categoriesResult.value
        : { data: null, degraded: true };
    if (categoriesRaw.degraded) degradedServices.add("catalog-service");

    const recommendationsRaw =
      recommendationsResult.status === "fulfilled"
        ? recommendationsResult.value
        : { data: null, degraded: true };
    if (recommendationsRaw.degraded)
      degradedServices.add("recommendation-service");

    const featured = featuredRaw.data
      ? Array.isArray(featuredRaw.data)
        ? featuredRaw.data
        : featuredRaw.data.items || []
      : [];

    const categories = categoriesRaw.data
      ? Array.isArray(categoriesRaw.data)
        ? categoriesRaw.data
        : categoriesRaw.data.items || []
      : [];

    const recommendations = recommendationsRaw.data
      ? Array.isArray(recommendationsRaw.data)
        ? recommendationsRaw.data
        : recommendationsRaw.data.items || []
      : [];

    const degradedList = Array.from(degradedServices);
    if (degradedList.length > 0) {
      reply.header("X-Degraded-Services", degradedList.join(","));
    }

    logger.info("Home aggregation served", {
      requestId,
      featuredCount: Array.isArray(featured) ? featured.length : 0,
      categoriesCount: Array.isArray(categories) ? categories.length : 0,
      recommendationsCount: Array.isArray(recommendations)
        ? recommendations.length
        : 0,
      degradedServices: degradedList,
    });

    return reply.status(200).send({
      featured,
      categories,
      recommendations,
      degradedServices: degradedList,
      timestamp: new Date().toISOString(),
      requestId,
    });
  });
};
