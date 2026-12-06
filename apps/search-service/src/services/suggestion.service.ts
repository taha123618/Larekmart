import { getOpenSearchClient } from "../opensearch/client.js";
import { buildAutocompleteQuery } from "@repo/opensearch";
import { BloomFilter, CountMinSketch } from "@repo/redis";
import {
  getCachedSuggestions,
  setCachedSuggestions,
} from "../cache/suggestion-cache.js";
import { config } from "../config/config.js";
import { logger, searchMetrics } from "../observability/metrics.js";
import type {
  SuggestionItem,
  SuggestionQuery,
  SuggestionResponse,
} from "@repo/types";
import type { OpenSearchSearchResponse } from "@repo/opensearch";

export const queryFrequencySketch = new CountMinSketch({
  epsilon: 0.002,
  delta: 0.01,
});
export const knownSuggestionBloom = new BloomFilter({
  expectedItems: 100_000,
  falsePositiveRate: 0.01,
});

export function getQueryFrequencyEstimate(query: string): number {
  const normalized = query.trim().toLowerCase();
  return normalized ? queryFrequencySketch.estimate(normalized) : 0;
}

export class SuggestionService {
  async getSuggestions(params: SuggestionQuery): Promise<SuggestionResponse> {
    const startTime = Date.now();
    const normalizedQuery = (params.q || "").trim().toLowerCase();
    if (normalizedQuery) {
      queryFrequencySketch.increment(normalizedQuery);
    }

    // 1. Check Redis Cache
    const cached = await getCachedSuggestions(params);
    if (cached) {
      return cached;
    }

    // 2. Query OpenSearch
    const client = getOpenSearchClient();
    const queryDsl = buildAutocompleteQuery(params);

    try {
      searchMetrics.opensearchRequestsTotal.inc({
        operation: "suggestions",
        status: "start",
      });
      const response = await client.search({
        index: config.opensearch.aliasName,
        body: queryDsl,
      });
      searchMetrics.opensearchRequestsTotal.inc({
        operation: "suggestions",
        status: "success",
      });

      const rawBody =
        response.body as unknown as OpenSearchSearchResponse<SuggestionItem>;
      const hits = rawBody.hits?.hits ?? [];

      // Deduplicate by product id so each suggestion maps to a single product.
      const seen = new Set<string>();
      const suggestions: SuggestionItem[] = [];

      for (const hit of hits) {
        const item = hit._source;
        if (!item?.id || seen.has(item.id)) continue;
        seen.add(item.id);
        knownSuggestionBloom.add(String(item.id));
        suggestions.push(item);
        if (suggestions.length >= params.limit) break;
      }

      const took = Date.now() - startTime;
      const result: SuggestionResponse = {
        data: suggestions,
        took,
        fromCache: false,
      };

      // 3. Cache suggestions
      await setCachedSuggestions(params, result);

      return result;
    } catch (error: any) {
      logger.error("Error executing autocomplete in OpenSearch", error, {
        params,
      });
      return {
        data: [],
        took: Date.now() - startTime,
        fromCache: false,
      };
    }
  }
}

export const suggestionService = new SuggestionService();
