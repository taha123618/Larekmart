/**
 * Order-service observability: one logger and one metrics registry for the whole
 * service, plus the cache counters the order cache reports into.
 *
 * The registry lives here (rather than in `src/index.ts`) so the cache module can
 * increment counters without importing the server bootstrap.
 */
import {
  createCacheMetrics,
  createCounter,
  createLogger,
  createMetricsRegistry,
} from "@repo/monitoring";

const SERVICE_NAME = "order-service";

export const logger = createLogger(SERVICE_NAME);
export const metrics = createMetricsRegistry(SERVICE_NAME);

/**
 * Cache effectiveness counters, exposed at `GET /metrics` as
 * `cache_hits_total` / `cache_misses_total` / `cache_errors_total`, labelled by
 * `cache_type` (`order-chart`).
 *
 * `cache_errors_total` counts reads that failed because Redis was unreachable,
 * so a Redis outage cannot be mistaken for a cold cache. `createCacheMetrics`
 * owns that classification for every service.
 */
export const cacheMetrics = createCacheMetrics(metrics);

/**
 * Idempotency observability counters.
 *
 * `idempotency_lease_lost_total` fires when a Redis lease could not be renewed
 * while the handler was running (the request then fails closed).
 * `idempotency_durable_conflicts_total` counts requests rejected by the durable
 * uniqueness guard, and `idempotency_durable_replays_total` counts responses
 * replayed straight from MongoDB after a Redis restart or cold cache.
 */
export const idempotencyMetrics = {
  leaseLostTotal: createCounter(
    metrics,
    "idempotency_lease_lost_total",
    "Idempotency locks whose Redis lease was lost before completion",
  ),
  durableConflictsTotal: createCounter(
    metrics,
    "idempotency_durable_conflicts_total",
    "Requests rejected by the durable idempotency uniqueness guard",
  ),
  durableReplaysTotal: createCounter(
    metrics,
    "idempotency_durable_replays_total",
    "Responses replayed from the durable idempotency store",
  ),
};
