-- ==============================================================================
-- Larekmart - ClickHouse Native Analytical Ingestion Engine Initialization
-- Provides:
--   1. Analytics Database and Columnar Tables (MergeTree)
--   2. Daily Continuous Aggregate Rollup Table (SummingMergeTree)
--
-- Privacy note: ClickHouse has NO direct Kafka engine tables. All analytics
-- ingestion flows through analytic-service, which pseudonymizes user
-- identifiers (keyed HMAC-SHA256 `psn_` tokens) and strips PII before writing.
-- ==============================================================================

CREATE DATABASE IF NOT EXISTS analytics_db;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Primary Compressed Columnar Storage (MergeTree)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS analytics_db.analytics_events (
    id         UUID DEFAULT generateUUIDv4(),
    event_type LowCardinality(String),
    user_id    String DEFAULT '',
    entity_id  String DEFAULT '',
    amount     Float64 DEFAULT 0.0,
    metadata   String DEFAULT '{}',
    timestamp  DateTime64(3, 'UTC') DEFAULT now64(),
    created_at DateTime DEFAULT now()
) ENGINE = ReplacingMergeTree()
PARTITION BY toYYYYMM(timestamp)
ORDER BY (event_type, timestamp, id)
SETTINGS index_granularity = 8192,
         parts_to_delay_insert = 300,
         parts_to_throw_insert = 600,
         max_parts_in_total = 1000;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Daily Continuous Aggregate Rollup Table (SummingMergeTree)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS analytics_db.analytics_daily_summary (
    date          Date,
    event_type    LowCardinality(String),
    total_events  UInt64,
    total_revenue Float64
) ENGINE = SummingMergeTree((total_events, total_revenue))
PARTITION BY toYYYYMM(date)
ORDER BY (date, event_type);

