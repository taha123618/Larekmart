# Search Engine Stack Comparison: OpenSearch vs. Typesense

## Overview

This document evaluates **OpenSearch** vs. **Typesense** for **Larekmart**, a 28-service e-commerce marketplace.

---

## Evaluation Matrix

| Dimension                    | OpenSearch (Selected)                                                                                                                    | Typesense                                                                                                  |
| :--------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------- |
| **Codebase Integration**     | Native via `@repo/opensearch`, `apps/search-service`, `apps/product-service` (reads), and `docker-compose.yml` (`larekmart-opensearch`). | None; requires rewriting `@repo/opensearch`, `search-service`, DLQ audit search, and Docker/K8s manifests. |
| **Catalog & Faceted Search** | Multi-seller faceted filtering, multi-match boosting, and edge-ngram autocomplete (`products-v1` index).                                 | Fast typo-tolerant keyword search and instant typeahead.                                                   |
| **Semantic Vector Search**   | Built-in 384-dimensional k-NN vector search already implemented in `@repo/opensearch`.                                                   | Vector search supported, but requires index/schema migration and re-tuning.                                |
| **DLQ & Audit Workloads**    | Handles both product search and DLQ audit indexing (`searchDlqRecords`) in one engine.                                                   | Not designed for log/DLQ audit analytics; OpenSearch would still be needed.                                |
| **Resource & Scaling Model** | Higher JVM baseline footprint, but disk-backed segments scale economically for large multi-seller SKU catalogs.                          | Lighter C++ binary, but RAM-first index storage increases memory cost at large SKU scale.                  |

---

## Verdict

For a 28-service marketplace with multi-seller faceted catalogs, 384-dim semantic vector search, and OpenSearch-backed DLQ auditing, **OpenSearch** is the better fit—especially since it is already implemented and tested in `@repo/opensearch` and `search-service`.

The only case where **Typesense** makes sense is if you want a lightweight, RAM-backed instant-search sidecar purely for storefront typeahead while keeping OpenSearch for backend/DLQ workloads.

See [ADR 0007](../adr/0007-search-engine-opensearch-vs-typesense.md) for the formal decision record.
