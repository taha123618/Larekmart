# Search Engine Stack Comparison: OpenSearch vs. Typesense vs. Elasticsearch

## Overview

This document evaluates **OpenSearch**, **Typesense**, and **Elasticsearch** for **Larekmart**, a 28-service e-commerce marketplace.

---

## Current Search & Audit Architecture in Larekmart

- **`packages/opensearch` (`@repo/opensearch`, `@opensearch-project/opensearch` `^3.6.0`)**: Central shared package providing product query builders (`multi_match` boosting, faceted/range/stock filters, sorting), edge-ngram autocomplete queries, **384-dimensional semantic k-NN vector search**, and **DLQ audit index mappings** (`searchDlqRecords`).
- **`apps/search-service` (Fastify 5, `:8006`)**: Owns OpenSearch index writes (`products-v1` index, `products` alias) via Kafka (`product.created`, `product.updated`), paired with Redis (`CountMinSketch` query frequency, `BloomFilter` suggestion guards, and `search:v1:*` caching).
- **`apps/product-service` (Express 5, `:8000`)**: Uses `@repo/opensearch` strictly for read queries (`GET /products/search`).
- **Infrastructure (`docker-compose.yml`)**: Runs `larekmart-opensearch` (`./docker/opensearch`, `opensearch_data` volume).

---

## Evaluation Matrix

| Dimension                                            | 1. OpenSearch (Selected)                                                                                               | 2. Typesense                                                                                                                                    | 3. Elasticsearch                                                                                                                                                |
| :--------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Fit with Larekmart**                               | **Native** — already implemented in `@repo/opensearch`, `search-service`, `product-service`, and `docker-compose.yml`. | **None** — requires rewriting `@repo/opensearch`, `search-service`, DLQ audit search, and Docker/K8s manifests.                                 | **Partial** — API-similar to OpenSearch, but requires swapping `@opensearch-project/opensearch` for `@elastic/elasticsearch` and rewriting k-NN/index mappings. |
| **License & Cost**                                   | **Apache 2.0 (100% open source)** — free clustering, security plugin, RBAC, and k-NN with no commercial lock-in.       | **GPLv3 (open source)** — free self-hosted, or paid Typesense Cloud.                                                                            | **Dual (SSPL / Elastic License / AGPL)** — free basic tier, with licensing/commercial restrictions on enterprise features.                                      |
| **Multi-Seller Faceted Catalog (`products-v1`)**     | **Excellent** — deep nested/term aggregations, dynamic price/stock filters, and `multi_match` boosting already built.  | **Very Good** — fast faceting and filtering, tuned for storefront catalogs.                                                                     | **Excellent** — virtually identical Lucene aggregation and `multi_match` capabilities to OpenSearch.                                                            |
| **384-Dim Semantic k-NN Vector Search**              | **Built-in & free** — HNSW/FAISS/NMSLIB k-NN already implemented in `@repo/opensearch`.                                | **Supported** — built-in vector search, though schema/query DSL must be rewritten.                                                              | **Built-in** — strong dense-vector/HNSW support, similar to OpenSearch.                                                                                         |
| **DLQ Audit & Forensic Search (`searchDlqRecords`)** | **Excellent** — handles high-volume event/DLQ JSON logs, time-range queries, and aggregations in the same cluster.     | **Poor fit** — not built for log/DLQ analytics; OpenSearch/Loki/ClickHouse would still be required.                                             | **Excellent** — built for log/audit analytics, at the same JVM cost as OpenSearch.                                                                              |
| **Typo Tolerance & Storefront Typeahead**            | **Good (requires tuning)** — relies on edge-ngram (`@repo/opensearch`), fuzziness, and Redis/Bloom caching.            | **Best out-of-the-box** — C++ RAM-first engine gives sub-10ms typo-tolerant instant search with minimal tuning.                                 | **Good (requires tuning)** — same Lucene edge-ngram/fuzzy trade-offs as OpenSearch.                                                                             |
| **Memory, Infra & Scaling Model**                    | **Disk-backed Lucene + JVM** — higher baseline RAM (~1–2 GB+ per node), scales economically as SKUs and DLQ logs grow. | **RAM-first C++** — tiny idle footprint (~100–300 MB), but **all indexed fields stay in RAM**, increasing cost at large multi-seller SKU scale. | **Disk-backed Lucene + JVM** — similar RAM/CPU footprint to OpenSearch, with heavier licensing/enterprise tiering.                                              |

---

## Verdict

### Winner: OpenSearch (Primary Search & Audit Engine)

For a 28-service marketplace with multi-seller faceted catalogs, 384-dim semantic vector search, and OpenSearch-backed DLQ auditing, **OpenSearch** is the best fit because:

1. **Zero rewrite & full feature coverage**: `@repo/opensearch`, `search-service`, `product-service`, and `docker-compose.yml` already use OpenSearch for both catalog/k-NN vector search and DLQ audit indexing.
2. **Apache 2.0 freedom**: No SSPL/commercial feature gating for security, RBAC, or k-NN vector search in production clusters.
3. **Better unit economics at scale**: Disk-backed Lucene segments scale more economically than RAM-resident indexes as multi-seller SKUs and DLQ audit documents grow.

### Why Not Elasticsearch?

Switching from OpenSearch to Elasticsearch provides almost identical Lucene capabilities and the same JVM memory cost, while adding migration effort (client SDK + k-NN mapping changes) and stricter licensing/enterprise tiering with no architectural gain.

### When Would Typesense Make Sense?

Only as an **optional, RAM-backed instant-search sidecar** purely for storefront typeahead while keeping **OpenSearch** for faceted catalog search, 384-dim k-NN vector search, and backend/DLQ workloads.

See [ADR 0007](../adr/0007-search-engine-opensearch-vs-typesense.md) for the formal decision record.
