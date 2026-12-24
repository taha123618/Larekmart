import type {
  HistogramSnapshot,
  MetricLabels,
  MetricRecord,
  MetricsSnapshot,
} from "@repo/types";

function labelsToKey(labels: MetricLabels): string {
  const keys = Object.keys(labels).sort();
  if (keys.length === 0) return "";
  return keys.map((k) => `${k}=${labels[k]}`).join(",");
}

const MAX_SERIES_PER_METRIC = 500;

const UUID_SEGMENT_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OBJECT_ID_SEGMENT_RE = /^[0-9a-f]{24}$/i;
const NUMERIC_SEGMENT_RE = /^\d+$/;
const PREFIXED_ID_SEGMENT_RE =
  /^(usr|ord|pay|prod|cat|vnd|sel|inv|res|tkt|conv|msg|ret|shp|cs|pi|evt|po|comm|ob|tax)_[a-zA-Z0-9_-]{3,}$/;

/**
 * Normalizes a raw HTTP path/URL into a bounded low-cardinality Prometheus
 * `route` label so raw UUIDs, MongoDB ObjectIds, numeric IDs, prefixed entity
 * IDs, or query strings can never cause Prometheus TSDB cardinality explosions.
 */
export function normalizeMetricRoute(rawRoute: string): string {
  const pathOnly = (rawRoute || "/").split("?")[0]?.split("#")[0] || "/";
  const segments = pathOnly.split("/").filter(Boolean);
  if (segments.length === 0) return "/";

  const MAX_SEGMENTS = 5;
  const normalized = segments.slice(0, MAX_SEGMENTS).map((segment) => {
    if (
      UUID_SEGMENT_RE.test(segment) ||
      OBJECT_ID_SEGMENT_RE.test(segment) ||
      NUMERIC_SEGMENT_RE.test(segment) ||
      PREFIXED_ID_SEGMENT_RE.test(segment)
    ) {
      return ":id";
    }
    return segment;
  });

  const suffix = segments.length > MAX_SEGMENTS ? "/*" : "";
  return `/${normalized.join("/")}${suffix}`;
}

function escapePrometheusLabelValue(value: string | number | boolean): string {
  return String(value)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n");
}

function formatPrometheusLabels(labels: MetricLabels): string {
  const entries = Object.entries(labels).filter(
    (entry): entry is [string, string | number | boolean] =>
      entry[1] !== undefined,
  );
  if (entries.length === 0) return "";
  return entries
    .map(([k, v]) => `${k}="${escapePrometheusLabelValue(v)}"`)
    .join(",");
}

class Histogram {
  private values: number[] = [];
  private writeIndex = 0;
  private totalCount = 0;
  private totalSum = 0;
  private maxSamples: number;

  constructor(maxSamples: number = 1000) {
    this.maxSamples = maxSamples;
  }

  public record(val: number): void {
    this.totalCount++;
    this.totalSum += val;
    if (this.values.length < this.maxSamples) {
      this.values.push(val);
    } else {
      this.values[this.writeIndex] = val;
      this.writeIndex = (this.writeIndex + 1) % this.maxSamples;
    }
  }

  public getSnapshot(name: string, labels: MetricLabels): HistogramSnapshot {
    if (this.values.length === 0) {
      return {
        name,
        count: 0,
        sum: 0,
        min: 0,
        max: 0,
        avg: 0,
        p50: 0,
        p90: 0,
        p95: 0,
        p99: 0,
        labels,
      };
    }

    const sorted = [...this.values].sort((a, b) => a - b);
    const sampleCount = sorted.length;
    const min = sorted[0] ?? 0;
    const max = sorted[sampleCount - 1] ?? 0;
    const avg = this.totalCount > 0 ? this.totalSum / this.totalCount : 0;

    const percentile = (p: number): number => {
      const idx = Math.min(
        Math.floor((p / 100) * sampleCount),
        sampleCount - 1,
      );
      return sorted[idx] ?? 0;
    };

    return {
      name,
      count: this.totalCount,
      sum: this.totalSum,
      min,
      max,
      avg: Math.round(avg * 100) / 100,
      p50: percentile(50),
      p90: percentile(90),
      p95: percentile(95),
      p99: percentile(99),
      labels,
    };
  }

  public reset(): void {
    this.values = [];
    this.writeIndex = 0;
    this.totalCount = 0;
    this.totalSum = 0;
  }
}

export class MetricsRegistry {
  public readonly serviceName: string;
  private readonly maxSeriesPerMetric: number;
  private readonly seriesCountByName: Map<string, number> = new Map();
  private counters: Map<
    string,
    { value: number; labels: MetricLabels; help?: string }
  > = new Map();
  private gauges: Map<
    string,
    { value: number; labels: MetricLabels; help?: string }
  > = new Map();
  private histograms: Map<
    string,
    { histogram: Histogram; labels: MetricLabels; help?: string }
  > = new Map();

  constructor(
    serviceName: string,
    maxSeriesPerMetric: number = MAX_SERIES_PER_METRIC,
  ) {
    this.serviceName = serviceName;
    this.maxSeriesPerMetric = maxSeriesPerMetric;
  }

  private resolveBoundedKey(
    store: Map<string, unknown>,
    name: string,
    labels: MetricLabels,
  ): { key: string; labels: MetricLabels } {
    const key = `${name}#${labelsToKey(labels)}`;
    if (store.has(key)) {
      return { key, labels };
    }
    const existingCount = this.seriesCountByName.get(name) ?? 0;
    if (existingCount >= this.maxSeriesPerMetric) {
      const overflowLabels: MetricLabels = { _overflow: "true" };
      return {
        key: `${name}#${labelsToKey(overflowLabels)}`,
        labels: overflowLabels,
      };
    }
    this.seriesCountByName.set(name, existingCount + 1);
    return { key, labels };
  }

  /**
   * Increments a counter metric by a given value (default 1).
   */
  public increment(
    name: string,
    value: number = 1,
    labels: MetricLabels = {},
    help?: string,
  ): void {
    const bounded = this.resolveBoundedKey(this.counters, name, labels);
    const current = this.counters.get(bounded.key);
    if (current) {
      current.value += value;
    } else {
      this.counters.set(bounded.key, { value, labels: bounded.labels, help });
    }
  }

  /**
   * Sets a gauge metric to an absolute value.
   */
  public setGauge(
    name: string,
    value: number,
    labels: MetricLabels = {},
    help?: string,
  ): void {
    const bounded = this.resolveBoundedKey(this.gauges, name, labels);
    this.gauges.set(bounded.key, { value, labels: bounded.labels, help });
  }

  /**
   * Observes a sample value in a histogram (e.g. response time, payload size).
   */
  public observe(
    name: string,
    value: number,
    labels: MetricLabels = {},
    help?: string,
  ): void {
    const bounded = this.resolveBoundedKey(this.histograms, name, labels);
    let current = this.histograms.get(bounded.key);
    if (!current) {
      current = { histogram: new Histogram(), labels: bounded.labels, help };
      this.histograms.set(bounded.key, current);
    }
    current.histogram.record(value);
  }

  /**
   * Records an HTTP request execution.
   */
  public recordHttpRequest(
    method: string,
    route: string,
    statusCode: number,
    durationMs: number,
  ): void {
    const normalizedRoute = normalizeMetricRoute(route);
    const labels: MetricLabels = {
      method: method.toUpperCase(),
      route: normalizedRoute,
      status: statusCode,
      status_class: `${Math.floor(statusCode / 100)}xx`,
    };

    this.increment(
      "http_requests_total",
      1,
      labels,
      "Total number of HTTP requests",
    );
    this.observe(
      "http_request_duration_ms",
      durationMs,
      labels,
      "HTTP request latency in milliseconds",
    );

    if (statusCode >= 400) {
      this.increment(
        "http_requests_errors_total",
        1,
        labels,
        "Total HTTP error responses",
      );
    }
  }

  /**
   * Records a Kafka message production or consumption.
   */
  public recordKafkaEvent(
    topic: string,
    action: "produce" | "consume",
    durationMs: number,
    success: boolean,
  ): void {
    const labels: MetricLabels = {
      topic,
      action,
      status: success ? "success" : "failure",
    };

    this.increment(
      "kafka_events_total",
      1,
      labels,
      "Total Kafka events processed",
    );
    this.observe(
      "kafka_event_duration_ms",
      durationMs,
      labels,
      "Kafka event processing duration",
    );

    if (!success) {
      this.increment(
        "kafka_event_errors_total",
        1,
        labels,
        "Total Kafka processing failures",
      );
    }
  }

  /**
   * Records a database query execution.
   */
  public recordDbQuery(
    dbType: "postgres" | "mongodb",
    operation: string,
    durationMs: number,
    success: boolean,
  ): void {
    const labels: MetricLabels = {
      db: dbType,
      op: operation,
      status: success ? "success" : "error",
    };

    this.increment(
      "db_queries_total",
      1,
      labels,
      "Total database queries executed",
    );
    this.observe(
      "db_query_duration_ms",
      durationMs,
      labels,
      "Database query latency in milliseconds",
    );
  }

  /**
   * Returns a point-in-time snapshot of all recorded metrics.
   */
  public getSnapshot(): MetricsSnapshot {
    const timestamp = new Date().toISOString();

    const counters: MetricRecord[] = Array.from(this.counters.entries()).map(
      ([key, data]) => ({
        name: key.split("#")[0] ?? key,
        type: "counter",
        value: data.value,
        labels: data.labels,
        timestamp,
        help: data.help,
      }),
    );

    const gauges: MetricRecord[] = Array.from(this.gauges.entries()).map(
      ([key, data]) => ({
        name: key.split("#")[0] ?? key,
        type: "gauge",
        value: data.value,
        labels: data.labels,
        timestamp,
        help: data.help,
      }),
    );

    const histograms: HistogramSnapshot[] = Array.from(
      this.histograms.entries(),
    ).map(([key, data]) => {
      const name = key.split("#")[0] ?? key;
      return data.histogram.getSnapshot(name, data.labels);
    });

    return {
      service: this.serviceName,
      timestamp,
      counters,
      gauges,
      histograms,
    };
  }

  /**
   * Serializes recorded metrics to the standard Prometheus text exposition format,
   * emitting `# HELP` and `# TYPE` headers strictly ONCE per metric family.
   *
   * Process-wide infrastructure metrics (e.g. Kafka consumer event age) recorded
   * through the shared registry are appended automatically.
   */
  public toPrometheus(): string {
    const own = this.serializeToPrometheus();
    if (this === sharedMetricsRegistry) {
      return own;
    }
    const shared = sharedMetricsRegistry?.serializeToPrometheus() ?? "";
    return shared ? `${own}${shared}` : own;
  }

  private serializeToPrometheus(): string {
    const lines: string[] = [];
    const snapshot = this.getSnapshot();

    // Group counters by metric name so HELP/TYPE appear exactly once per family
    const countersByName = new Map<string, MetricRecord[]>();
    for (const counter of snapshot.counters) {
      const list = countersByName.get(counter.name) ?? [];
      list.push(counter);
      countersByName.set(counter.name, list);
    }
    for (const [name, records] of countersByName) {
      const help = records.find((r) => r.help)?.help;
      if (help) lines.push(`# HELP ${name} ${help}`);
      lines.push(`# TYPE ${name} counter`);
      for (const counter of records) {
        const labelStr = formatPrometheusLabels(counter.labels);
        const formattedLabels = labelStr ? `{${labelStr}}` : "";
        lines.push(`${name}${formattedLabels} ${counter.value}`);
      }
    }

    const gaugesByName = new Map<string, MetricRecord[]>();
    for (const gauge of snapshot.gauges) {
      const list = gaugesByName.get(gauge.name) ?? [];
      list.push(gauge);
      gaugesByName.set(gauge.name, list);
    }
    for (const [name, records] of gaugesByName) {
      const help = records.find((r) => r.help)?.help;
      if (help) lines.push(`# HELP ${name} ${help}`);
      lines.push(`# TYPE ${name} gauge`);
      for (const gauge of records) {
        const labelStr = formatPrometheusLabels(gauge.labels);
        const formattedLabels = labelStr ? `{${labelStr}}` : "";
        lines.push(`${name}${formattedLabels} ${gauge.value}`);
      }
    }

    const histsByName = new Map<string, HistogramSnapshot[]>();
    for (const hist of snapshot.histograms) {
      const list = histsByName.get(hist.name) ?? [];
      list.push(hist);
      histsByName.set(hist.name, list);
    }
    for (const [name, records] of histsByName) {
      lines.push(`# TYPE ${name} summary`);
      for (const hist of records) {
        const labelStr = formatPrometheusLabels(hist.labels);
        const formattedLabels = labelStr ? `{${labelStr}}` : "";
        const baseLabels = labelStr ? `${labelStr},` : "";
        lines.push(`${name}_count${formattedLabels} ${hist.count}`);
        lines.push(`${name}_sum${formattedLabels} ${hist.sum}`);
        lines.push(`${name}{${baseLabels}quantile="0.5"} ${hist.p50}`);
        lines.push(`${name}{${baseLabels}quantile="0.9"} ${hist.p90}`);
        lines.push(`${name}{${baseLabels}quantile="0.99"} ${hist.p99}`);
      }
    }

    return lines.join("\n") + "\n";
  }

  /**
   * Resets all metric accumulators.
   */
  public reset(): void {
    this.counters.clear();
    this.gauges.clear();
    this.histograms.clear();
    this.seriesCountByName.clear();
  }
}

/**
 * Creates a new MetricsRegistry for a service.
 */
export function createMetricsRegistry(serviceName: string): MetricsRegistry {
  return new MetricsRegistry(serviceName);
}

/**
 * Process-wide registry for infrastructure packages (e.g. `@repo/kafka`) that
 * do not own an HTTP server but need their metrics exposed on the hosting
 * service's `/metrics` endpoint. Its series are merged into every
 * `MetricsRegistry.toPrometheus()` output.
 */
let sharedMetricsRegistry: MetricsRegistry | undefined;

export function getSharedMetricsRegistry(): MetricsRegistry {
  if (!sharedMetricsRegistry) {
    sharedMetricsRegistry = new MetricsRegistry("shared");
  }
  return sharedMetricsRegistry;
}

/**
 * A counter metric bound to a registry, with a Prometheus-style `.inc()`
 * surface. Create one per metric at module scope so services don't re-wrap
 * `increment()` by hand.
 */
export interface MetricCounter {
  inc(labels?: MetricLabels, value?: number): void;
}

/**
 * Creates a counter bound to `registry`.
 *
 * @param registry - Registry the counter reports into (drives `/metrics`).
 * @param name     - Metric name, e.g. `"cache_hits_total"`.
 * @param help     - Prometheus HELP text.
 */
export function createCounter(
  registry: MetricsRegistry,
  name: string,
  help?: string,
): MetricCounter {
  return {
    inc(labels: MetricLabels = {}, value = 1) {
      registry.increment(name, value, labels, help);
    },
  };
}

/**
 * A gauge metric bound to a registry, with a Prometheus-style `.set()`
 * surface.
 */
export interface MetricGauge {
  set(value: number, labels?: MetricLabels): void;
}

/**
 * Creates a gauge bound to `registry`.
 *
 * @param registry - Registry the gauge reports into (drives `/metrics`).
 * @param name     - Metric name, e.g. `"gateway_circuit_breaker_state"`.
 * @param help     - Prometheus HELP text.
 */
export function createGauge(
  registry: MetricsRegistry,
  name: string,
  help?: string,
): MetricGauge {
  return {
    set(value: number, labels: MetricLabels = {}) {
      registry.setGauge(name, value, labels, help);
    },
  };
}

/**
 * A histogram metric bound to a registry.
 */
export interface MetricHistogram {
  observe(labels: MetricLabels | undefined, value: number): void;
}

/**
 * Outcome of one cache read. Matches `@repo/redis`'s `CacheReadStatus`, so a
 * read result can be handed to `CacheMetrics.record` as-is.
 */
export type CacheReadOutcome = "hit" | "miss" | "error";

/**
 * The cache counters every service reports, plus the rule for classifying a
 * read. Kept here so all services emit identical metric names, labels, and
 * semantics.
 */
export interface CacheMetrics {
  /** Reads served from the cache. */
  hits: MetricCounter;
  /** Reads where nothing usable was cached. */
  misses: MetricCounter;
  /** Reads that failed because the cache was unreachable — **not** misses. */
  errors: MetricCounter;
  /**
   * Counts one read and returns its value only when it was a hit.
   *
   * An unreachable cache is counted as an error instead of a miss: collapsing
   * the two makes an outage look like a 0% hit rate, which is precisely what
   * this counter exists to rule out.
   */
  record<T>(
    result: { status: CacheReadOutcome; value: T | null },
    cacheType: string,
  ): T | null;
}

/**
 * Creates the standard cache hit/miss/error counters for a service.
 *
 * @param registry - Registry the counters report into (drives `/metrics`).
 */
export function createCacheMetrics(registry: MetricsRegistry): CacheMetrics {
  const hits = createCounter(registry, "cache_hits_total", "Total cache hits");
  const misses = createCounter(
    registry,
    "cache_misses_total",
    "Total cache misses",
  );
  const errors = createCounter(
    registry,
    "cache_errors_total",
    "Cache reads that failed because the cache was unreachable",
  );

  return {
    hits,
    misses,
    errors,
    record<T>(
      result: { status: CacheReadOutcome; value: T | null },
      cacheType: string,
    ): T | null {
      const labels: MetricLabels = { cache_type: cacheType };

      if (result.status === "hit" && result.value !== null) {
        hits.inc(labels);
        return result.value;
      }

      if (result.status === "error") {
        errors.inc(labels);
      } else {
        misses.inc(labels);
      }

      return null;
    },
  };
}

/**
 * Creates a histogram bound to `registry`.
 *
 * @param registry - Registry the histogram reports into (drives `/metrics`).
 * @param name     - Metric name, e.g. `"search_request_duration_seconds"`.
 * @param help     - Prometheus HELP text.
 */
export function createHistogram(
  registry: MetricsRegistry,
  name: string,
  help?: string,
): MetricHistogram {
  return {
    observe(labels: MetricLabels | undefined = {}, value: number) {
      registry.observe(name, value, labels, help);
    },
  };
}
