-- 000002_outbox_events.up.sql
-- Transactional polling outbox for notification-service Kafka producers.
-- Mirrors packages/kafka/src/outbox-sql.ts POSTGRES_OUTBOX_DDL.

CREATE TABLE IF NOT EXISTS outbox_events (
    id VARCHAR(64) PRIMARY KEY,
    topic VARCHAR(255) NOT NULL,
    payload JSONB NOT NULL,
    headers JSONB,
    partition_key VARCHAR(255),
    status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    attempts INT NOT NULL DEFAULT 0,
    max_attempts INT NOT NULL DEFAULT 10,
    locked_by VARCHAR(128),
    locked_until TIMESTAMP WITH TIME ZONE,
    last_error TEXT,
    published_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS outbox_events_status_created_at_idx
    ON outbox_events (status, created_at);
CREATE INDEX IF NOT EXISTS outbox_events_status_locked_until_idx
    ON outbox_events (status, locked_until);
