import { createGauge, createMetricsRegistry } from "@repo/monitoring";

/**
 * Commission-service Prometheus registry. Polling-outbox metrics emitted by
 * `@repo/kafka` land in the shared registry and are appended automatically by
 * `metrics.toPrometheus()`.
 */
export const metrics = createMetricsRegistry("commission-service");

const uptimeGauge = createGauge(
  metrics,
  "process_uptime_seconds",
  "Process uptime in seconds",
);
const heapGauge = createGauge(
  metrics,
  "process_heap_bytes",
  "Process heap memory usage in bytes",
);

/** Refreshes process gauges before a scrape so `/metrics` reports live values. */
export function refreshProcessMetrics(): void {
  uptimeGauge.set(process.uptime());
  heapGauge.set(process.memoryUsage().heapUsed);
}
