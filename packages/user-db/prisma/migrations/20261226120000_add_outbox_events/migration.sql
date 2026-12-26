-- CreateTable
CREATE TABLE IF NOT EXISTS "public"."outbox_events" (
    "id" VARCHAR(64) NOT NULL,
    "topic" VARCHAR(255) NOT NULL,
    "payload" JSONB NOT NULL,
    "headers" JSONB,
    "partition_key" VARCHAR(255),
    "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 10,
    "locked_by" VARCHAR(128),
    "locked_until" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "published_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbox_events_status_created_at_idx" ON "public"."outbox_events"("status", "created_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbox_events_status_locked_until_idx" ON "public"."outbox_events"("status", "locked_until");
