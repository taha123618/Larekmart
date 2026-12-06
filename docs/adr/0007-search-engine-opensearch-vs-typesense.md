# ADR 0007: Search Engine Selection (OpenSearch vs. Typesense vs. Elasticsearch)

## Status

Accepted

## Context

Larekmart is a 28-service e-commerce marketplace requiring:

- Multi-seller, multi-attribute faceted product search and filtering (`products-v1` index, `products` alias).
- Autocomplete prefix/edge-ngram suggestions (`search-service` with `CountMinSketch` query frequency and `BloomFilter` suggestion guards).
- 384-dimensional k-NN semantic vector search (`@repo/opensearch`).
- Dead-Letter Queue (DLQ) audit indexing and forensic querying (`searchDlqRecords`).

When evaluating **OpenSearch** vs. **Typesense** vs. **Elasticsearch** for this architecture:

- **OpenSearch** is already integrated across `packages/opensearch` (`@repo/opensearch`), `apps/search-service`, `apps/product-service` (read path), and `docker-compose.yml` (`larekmart-opensearch`), under the permissive Apache 2.0 license.
- **Typesense** offers a lighter C++ runtime and fast RAM-first typo-tolerant typeahead, but does not natively cover DLQ/log audit analytics, requires keeping hot indexes in memory (costlier at large multi-seller SKU scale), and would require rewriting `@repo/opensearch`, `search-service`, DLQ audit search, and container manifests.
- **Elasticsearch** offers essentially the same Lucene/JVM capabilities and resource footprint as OpenSearch, but introduces SDK/k-NN migration work (`@elastic/elasticsearch`) and SSPL/commercial licensing constraints with no architectural benefit over OpenSearch.

## Decision

Keep **OpenSearch** (via `@repo/opensearch` and `search-service`) as the primary search, semantic k-NN vector, and DLQ audit engine for Larekmart.

**Elasticsearch** is rejected due to redundant capabilities paired with migration cost and SSPL/commercial licensing restrictions. **Typesense** is not adopted for primary search; the only scenario where Typesense would be reconsidered is as an optional, RAM-backed instant-search sidecar dedicated purely to storefront typeahead while keeping OpenSearch for catalog faceting, vector search, and backend/DLQ workloads.

## Consequences

### Positive

- **Zero migration cost**: Reuses the existing `@repo/opensearch` query builders, k-NN vector search, DLQ audit mappings, and Docker/Kubernetes manifests.
- **Single engine for catalog + audit**: Consolidates full-text product search, semantic k-NN, and DLQ forensic queries into one distributed cluster.
- **Scales for large catalogs**: Disk-backed Lucene segments and distributed sharding scale more economically than RAM-resident indexes as multi-seller SKUs grow.

### Negative

- Higher local JVM memory/startup footprint compared to Typesense.
- Typo tolerance and instant typeahead tuning rely on OpenSearch edge-ngram/fuzzy query tuning and Redis caching (`search:v1:*`, `BloomFilter`, `CountMinSketch`).
