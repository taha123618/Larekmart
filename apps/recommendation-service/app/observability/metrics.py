from prometheus_client import Counter, Histogram, Gauge

# Request metrics
RECOMMENDATION_REQUESTS_TOTAL = Counter(
    "recommendation_requests_total",
    "Total number of recommendation requests",
    ["endpoint", "recommendation_type", "status"],
)

RECOMMENDATION_REQUEST_DURATION_SECONDS = Histogram(
    "recommendation_request_duration_seconds",
    "Duration of recommendation requests in seconds",
    ["endpoint", "recommendation_type"],
    buckets=[0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0],
)

# Cache metrics
RECOMMENDATION_CACHE_HITS_TOTAL = Counter(
    "recommendation_cache_hits_total",
    "Total recommendation cache hits",
    ["cache_type"],
)

RECOMMENDATION_CACHE_MISSES_TOTAL = Counter(
    "recommendation_cache_misses_total",
    "Total recommendation cache misses",
    ["cache_type"],
)

# Generation metrics
RECOMMENDATION_GENERATION_TOTAL = Counter(
    "recommendation_generation_total",
    "Total recommendation generations executed",
    ["strategy", "fallback_used"],
)

RECOMMENDATION_GENERATION_ERRORS_TOTAL = Counter(
    "recommendation_generation_errors_total",
    "Total errors encountered during recommendation generation",
    ["strategy", "error_type"],
)

# Analytics metrics
RECOMMENDATION_IMPRESSIONS_TOTAL = Counter(
    "recommendation_impressions_total",
    "Total recommendation impressions displayed to users",
    ["strategy", "recommendation_type"],
)

RECOMMENDATION_CLICKS_TOTAL = Counter(
    "recommendation_clicks_total",
    "Total recommendation clicks by users",
    ["strategy", "recommendation_type"],
)

RECOMMENDATION_CONVERSIONS_TOTAL = Counter(
    "recommendation_conversions_total",
    "Total conversions from recommended items",
    ["strategy", "recommendation_type"],
)

# Messaging metrics
KAFKA_EVENTS_CONSUMED_TOTAL = Counter(
    "kafka_events_consumed_total",
    "Total Kafka events consumed and processed",
    ["topic", "status"],
)

KAFKA_EVENTS_FAILED_TOTAL = Counter(
    "kafka_events_failed_total",
    "Total Kafka events failed to process",
    ["topic", "error_type"],
)

# ML / Worker metrics
MODEL_TRAINING_DURATION_SECONDS = Histogram(
    "model_training_duration_seconds",
    "Duration of model training jobs in seconds",
    ["model_name"],
    buckets=[1.0, 5.0, 15.0, 30.0, 60.0, 180.0, 600.0],
)

EMBEDDING_GENERATION_DURATION_SECONDS = Histogram(
    "embedding_generation_duration_seconds",
    "Duration of embedding generation in seconds",
    ["provider"],
    buckets=[0.01, 0.05, 0.1, 0.5, 1.0, 2.0, 5.0],
)

ML_RECOMMENDATION_NDCG_AT_K = Gauge(
    "ml_recommendation_ndcg_at_k",
    "Offline NDCG@K evaluation score of the active recommendation model",
    ["model_name", "k"],
)

ML_RECOMMENDATION_CATALOG_COVERAGE = Gauge(
    "ml_recommendation_catalog_coverage",
    "Fraction of catalog items surfaced by the active recommendation model",
    ["model_name"],
)

ML_MODEL_TRAINING_RUNS_TOTAL = Counter(
    "ml_model_training_runs_total",
    "Total number of ML training runs by service and status",
    ["service", "status"],
)

# Standard MLOps metrics (mlops-standards section 8.1)
ML_TRAINING_DURATION_SECONDS = Histogram(
    "ml_training_duration_seconds",
    "Duration of ML training runs in seconds",
    ["service"],
    buckets=[1.0, 5.0, 15.0, 30.0, 60.0, 180.0, 600.0],
)

ML_TRAINING_QUALITY_GATE_PASSED = Gauge(
    "ml_training_quality_gate_passed",
    "Whether the latest training run passed the model quality gate (1 = pass, 0 = fail)",
    ["service"],
)

ML_TRAINING_TOTAL = Counter(
    "ml_training_total",
    "Total number of ML training runs executed",
    ["service"],
)

ML_INFERENCE_LATENCY_SECONDS = Histogram(
    "ml_inference_latency_seconds",
    "Latency of ML inference calls in seconds",
    ["service", "endpoint"],
    buckets=[0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0],
)

ML_INFERENCE_TOTAL = Counter(
    "ml_inference_total",
    "Total number of ML inference calls",
    ["service", "endpoint", "status"],
)

ML_FEATURE_DRIFT_PSI = Gauge(
    "ml_feature_drift_psi",
    "Population Stability Index (PSI) drift score per high-variance feature",
    ["service", "feature"],
)

ML_MODEL_VERSION = Gauge(
    "ml_model_version",
    "Currently active ML model version indicator",
    ["service", "version"],
)

ML_RECOMMENDATION_PRECISION_AT_K = Gauge(
    "ml_recommendation_precision_at_k",
    "Offline Precision@K evaluation score of the active recommendation model",
    ["model_name", "k"],
)

# Outbox metrics (shared names across polyglot services; see packages/kafka/src/outbox.ts)
OUTBOX_EVENTS_FAILED_TOTAL = Counter(
    "outbox_events_failed_total",
    "Total outbox events that failed to publish",
    ["service"],
)

OUTBOX_PENDING_BACKLOG = Gauge(
    "outbox_pending_backlog",
    "Number of pending/processing outbox events awaiting delivery",
    ["service"],
)
