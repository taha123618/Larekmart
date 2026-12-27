import {
  createCounter,
  createGauge,
  createHistogram,
  createMetricsRegistry,
} from "@repo/monitoring";

/**
 * Service Prometheus registry. Exposed on `GET /metrics` and merged with
 * `@repo/kafka` infrastructure metrics automatically by `toPrometheus()`.
 */
export const serviceMetrics = createMetricsRegistry("support-service");

export const aiRequestsTotal = createCounter(
  serviceMetrics,
  "ai_requests_total",
  "Total AI support requests by provider, intent, and outcome",
);
export const aiRequestDurationMs = createHistogram(
  serviceMetrics,
  "ai_request_duration_ms",
  "AI support request end-to-end latency in milliseconds",
);
export const aiProviderErrorsTotal = createCounter(
  serviceMetrics,
  "ai_provider_errors_total",
  "AI provider request failures by provider",
);
export const aiFallbackTotal = createCounter(
  serviceMetrics,
  "ai_fallback_total",
  "Times the AI assistant fell back to the deterministic knowledge base",
);
export const aiInjectionBlockedTotal = createCounter(
  serviceMetrics,
  "ai_injection_blocked_total",
  "Prompt injection attempts blocked before reaching a model",
);
export const aiTokensTotal = createCounter(
  serviceMetrics,
  "ai_tokens_total",
  "Tokens consumed by AI providers by provider and token type",
);
export const aiEstimatedCostUsdTotal = createCounter(
  serviceMetrics,
  "ai_estimated_cost_usd_total",
  "Estimated AI provider spend in USD by provider",
);
export const aiCacheEventsTotal = createCounter(
  serviceMetrics,
  "ai_cache_events_total",
  "AI response cache lookups by result",
);
export const aiConfiguredProviders = createGauge(
  serviceMetrics,
  "ai_configured_providers",
  "Number of configured AI provider adapters",
);
