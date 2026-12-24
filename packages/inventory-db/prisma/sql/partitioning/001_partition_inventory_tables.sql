-- =============================================================================
-- Operational partitioning for high-volume inventory tables
--
-- Applied OUT-OF-BAND from Prisma Migrate (staged maintenance window) because
-- PostgreSQL requires every UNIQUE/PK constraint on a partitioned table to
-- include the partition key. The Prisma client keeps working unchanged:
--   * inventory_reservations is HASH-partitioned by inventoryItemId, which is
--     already part of both the composite PK and the idempotency UNIQUE index,
--     so global uniqueness semantics are preserved.
--   * inventory_movements and outbox_events are RANGE-partitioned by month,
--     enabling O(1) retention via DROP TABLE partition instead of full-table
--     DELETE scans. Composite PKs are (id, created_at).
--
-- Retention/maintenance:
--   SELECT larekmart_ensure_monthly_partitions('inventory_movements', 3);
--   SELECT larekmart_ensure_monthly_partitions('outbox_events', 3);
--   SELECT larekmart_drop_partitions_before('inventory_movements', now() - interval '12 months');
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION larekmart_ensure_monthly_partitions(
  parent regclass,
  months_ahead integer DEFAULT 2
) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  parent_name text;
  base timestamptz := date_trunc('month', now());
  i integer;
  start_ts timestamptz;
  end_ts timestamptz;
  part_name text;
BEGIN
  SELECT relname INTO parent_name FROM pg_class WHERE oid = parent;
  IF parent_name IS NULL THEN
    RAISE EXCEPTION 'Partitioned parent % does not exist', parent;
  END IF;
  FOR i IN -1 .. months_ahead LOOP
    start_ts := base + make_interval(months => i);
    end_ts := start_ts + interval '1 month';
    part_name := format('%s_%s', parent_name, to_char(start_ts, 'YYYY_MM'));
    IF NOT EXISTS (
      SELECT 1 FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = parent AND c.relname = part_name
    ) THEN
      EXECUTE format(
        'CREATE TABLE IF NOT EXISTS %I PARTITION OF %s FOR VALUES FROM (%L) TO (%L)',
        part_name, parent, start_ts, end_ts
      );
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION larekmart_drop_partitions_before(
  parent regclass,
  cutoff timestamptz
) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  parent_name text;
  child record;
  dropped integer := 0;
  cutoff_month date := date_trunc('month', cutoff)::date;
BEGIN
  SELECT relname INTO parent_name FROM pg_class WHERE oid = parent;
  FOR child IN
    SELECT c.relname
    FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = parent
  LOOP
    -- Partition names end with _YYYY_MM; only drop those fully before cutoff.
    IF child.relname ~ ('^' || parent_name || '_[0-9]{4}_[0-9]{2}$') THEN
      DECLARE
        suffix text := substring(child.relname FROM length(parent_name) + 2);
        part_month date := (substring(suffix, 1, 4) || '-' || substring(suffix, 6, 2) || '-01')::date;
      BEGIN
        IF part_month < cutoff_month THEN
          EXECUTE format('DROP TABLE %I', child.relname);
          dropped := dropped + 1;
        END IF;
      END;
    END IF;
  END LOOP;
  RETURN dropped;
END $$;

-- ---------------------------------------------------------------------------
-- 1. inventory_movements -> monthly RANGE partitions on createdAt
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  already_partitioned boolean;
  min_month timestamptz;
  max_month timestamptz;
  cur_month timestamptz;
  part_name text;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_partitioned_table pt
    JOIN pg_class c ON c.oid = pt.partrelid
    WHERE c.relname = 'inventory_movements'
  ) INTO already_partitioned;
  IF already_partitioned THEN
    RAISE NOTICE 'inventory_movements already partitioned; skipping';
    RETURN;
  END IF;

  IF to_regclass('inventory_movements') IS NULL THEN
    RAISE NOTICE 'inventory_movements does not exist; skipping';
    RETURN;
  END IF;

  LOCK TABLE inventory_movements IN ACCESS EXCLUSIVE MODE;
  SELECT date_trunc('month', coalesce(min("createdAt"), now())),
         date_trunc('month', coalesce(max("createdAt"), now()))
    INTO min_month, max_month
    FROM inventory_movements;

  CREATE TABLE inventory_movements_partitioned (
    id text NOT NULL,
    "inventoryItemId" text NOT NULL,
    type "InventoryMovementType" NOT NULL,
    quantity integer NOT NULL,
    "referenceType" text,
    "referenceId" text,
    reason text,
    metadata jsonb,
    "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT inventory_movements_partitioned_pkey PRIMARY KEY (id, "createdAt"),
    CONSTRAINT inventory_movements_partitioned_quantity_positive_check CHECK (quantity > 0),
    CONSTRAINT inventory_movements_partitioned_inventoryItemId_fkey
      FOREIGN KEY ("inventoryItemId") REFERENCES inventory_items(id) ON DELETE RESTRICT ON UPDATE CASCADE
  ) PARTITION BY RANGE ("createdAt");

  cur_month := min_month;
  WHILE cur_month <= greatest(max_month, date_trunc('month', now()) + interval '2 months') LOOP
    part_name := 'inventory_movements_' || to_char(cur_month, 'YYYY_MM');
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF inventory_movements_partitioned FOR VALUES FROM (%L) TO (%L)',
      part_name, cur_month, cur_month + interval '1 month'
    );
    cur_month := cur_month + interval '1 month';
  END LOOP;

  INSERT INTO inventory_movements_partitioned SELECT * FROM inventory_movements;
  DROP TABLE inventory_movements;
  ALTER TABLE inventory_movements_partitioned RENAME TO inventory_movements;
  ALTER INDEX inventory_movements_partitioned_pkey RENAME TO inventory_movements_pkey;

  CREATE INDEX IF NOT EXISTS inventory_movements_inventoryItemId_createdAt_idx
    ON inventory_movements ("inventoryItemId", "createdAt");
  CREATE INDEX IF NOT EXISTS inventory_movements_type_createdAt_idx
    ON inventory_movements (type, "createdAt");
  CREATE INDEX IF NOT EXISTS inventory_movements_referenceType_referenceId_idx
    ON inventory_movements ("referenceType", "referenceId");
  CREATE INDEX IF NOT EXISTS inventory_movements_id_idx
    ON inventory_movements (id);
END $$;

-- ---------------------------------------------------------------------------
-- 2. outbox_events -> monthly RANGE partitions on created_at
--    Debezium reads this table; dropping old monthly partitions purges rows
--    that have already been streamed without expensive DELETE scans.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  already_partitioned boolean;
  min_month timestamptz;
  max_month timestamptz;
  cur_month timestamptz;
  part_name text;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_partitioned_table pt
    JOIN pg_class c ON c.oid = pt.partrelid
    WHERE c.relname = 'outbox_events'
  ) INTO already_partitioned;
  IF already_partitioned THEN
    RAISE NOTICE 'outbox_events already partitioned; skipping';
    RETURN;
  END IF;

  IF to_regclass('outbox_events') IS NULL THEN
    RAISE NOTICE 'outbox_events does not exist; skipping';
    RETURN;
  END IF;

  LOCK TABLE outbox_events IN ACCESS EXCLUSIVE MODE;
  SELECT date_trunc('month', coalesce(min(created_at), now())),
         date_trunc('month', coalesce(max(created_at), now()))
    INTO min_month, max_month
    FROM outbox_events;

  CREATE TABLE outbox_events_partitioned (
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    aggregatetype varchar(255) NOT NULL,
    aggregateid varchar(255) NOT NULL,
    type varchar(255) NOT NULL,
    payload jsonb NOT NULL,
    "timestamp" timestamptz(6) NOT NULL DEFAULT now(),
    created_at timestamptz(6) NOT NULL DEFAULT now(),
    CONSTRAINT outbox_events_partitioned_pkey PRIMARY KEY (id, created_at)
  ) PARTITION BY RANGE (created_at);

  cur_month := min_month;
  WHILE cur_month <= greatest(max_month, date_trunc('month', now()) + interval '2 months') LOOP
    part_name := 'outbox_events_' || to_char(cur_month, 'YYYY_MM');
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF outbox_events_partitioned FOR VALUES FROM (%L) TO (%L)',
      part_name, cur_month, cur_month + interval '1 month'
    );
    cur_month := cur_month + interval '1 month';
  END LOOP;

  INSERT INTO outbox_events_partitioned SELECT * FROM outbox_events;
  DROP TABLE outbox_events;
  ALTER TABLE outbox_events_partitioned RENAME TO outbox_events;
  ALTER INDEX outbox_events_partitioned_pkey RENAME TO outbox_events_pkey;

  CREATE INDEX IF NOT EXISTS outbox_events_created_at_idx ON outbox_events (created_at);
  CREATE INDEX IF NOT EXISTS outbox_events_type_idx ON outbox_events (type);
  CREATE INDEX IF NOT EXISTS outbox_events_id_idx ON outbox_events (id);
END $$;

-- ---------------------------------------------------------------------------
-- 3. inventory_reservations -> 16 HASH partitions on inventoryItemId
--    Preserves PK/unique semantics (inventoryItemId is part of both), spreads
--    hot-item write contention, and keeps bounded-batch archival on the
--    (status, expiresAt) index cheap.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  already_partitioned boolean;
  i integer;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_partitioned_table pt
    JOIN pg_class c ON c.oid = pt.partrelid
    WHERE c.relname = 'inventory_reservations'
  ) INTO already_partitioned;
  IF already_partitioned THEN
    RAISE NOTICE 'inventory_reservations already partitioned; skipping';
    RETURN;
  END IF;

  IF to_regclass('inventory_reservations') IS NULL THEN
    RAISE NOTICE 'inventory_reservations does not exist; skipping';
    RETURN;
  END IF;

  LOCK TABLE inventory_reservations IN ACCESS EXCLUSIVE MODE;

  CREATE TABLE inventory_reservations_partitioned (
    id text NOT NULL,
    "userId" text NOT NULL,
    "inventoryItemId" text NOT NULL,
    quantity integer NOT NULL,
    "referenceType" text NOT NULL,
    "referenceId" text NOT NULL,
    status "InventoryReservationStatus" NOT NULL DEFAULT 'RESERVED',
    "expiresAt" timestamp(3) NOT NULL,
    "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp(3) NOT NULL,
    CONSTRAINT inventory_reservations_partitioned_pkey PRIMARY KEY (id, "inventoryItemId"),
    CONSTRAINT inventory_reservations_partitioned_quantity_positive_check CHECK (quantity > 0),
    CONSTRAINT inventory_reservations_partitioned_reference_key
      UNIQUE ("referenceType", "referenceId", "inventoryItemId"),
    CONSTRAINT inventory_reservations_partitioned_inventoryItemId_fkey
      FOREIGN KEY ("inventoryItemId") REFERENCES inventory_items(id) ON DELETE RESTRICT ON UPDATE CASCADE
  ) PARTITION BY HASH ("inventoryItemId");

  FOR i IN 0..15 LOOP
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF inventory_reservations_partitioned FOR VALUES WITH (MODULUS 16, REMAINDER %s)',
      'inventory_reservations_p' || lpad(i::text, 2, '0'), i
    );
  END LOOP;

  INSERT INTO inventory_reservations_partitioned SELECT * FROM inventory_reservations;
  DROP TABLE inventory_reservations;
  ALTER TABLE inventory_reservations_partitioned RENAME TO inventory_reservations;
  ALTER INDEX inventory_reservations_partitioned_pkey RENAME TO inventory_reservations_pkey;

  CREATE UNIQUE INDEX IF NOT EXISTS inventory_reservations_referenceType_referenceId_inventoryI_key
    ON inventory_reservations ("referenceType", "referenceId", "inventoryItemId");
  CREATE INDEX IF NOT EXISTS inventory_reservations_inventoryItemId_status_idx
    ON inventory_reservations ("inventoryItemId", status);
  CREATE INDEX IF NOT EXISTS inventory_reservations_userId_status_idx
    ON inventory_reservations ("userId", status);
  CREATE INDEX IF NOT EXISTS inventory_reservations_expiresAt_status_idx
    ON inventory_reservations ("expiresAt", status);
  CREATE INDEX IF NOT EXISTS inventory_reservations_id_idx
    ON inventory_reservations (id);
END $$;

CREATE TABLE IF NOT EXISTS inventory_reservations_archive (LIKE inventory_reservations INCLUDING DEFAULTS);

CREATE OR REPLACE FUNCTION inventory_archive_terminal_reservations(
  batch_size integer DEFAULT 5000,
  retention interval DEFAULT interval '30 days'
) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  moved integer := 0;
BEGIN
  CREATE TABLE IF NOT EXISTS inventory_reservations_archive (LIKE inventory_reservations INCLUDING DEFAULTS);
  WITH archived AS (
    DELETE FROM inventory_reservations
    WHERE id IN (
      SELECT id FROM inventory_reservations
      WHERE status IN ('RELEASED', 'CONFIRMED', 'EXPIRED')
        AND "expiresAt" < now() - retention
      LIMIT batch_size
    )
    RETURNING *
  )
  INSERT INTO inventory_reservations_archive SELECT * FROM archived;
  GET DIAGNOSTICS moved = ROW_COUNT;
  RETURN moved;
END $$;

COMMENT ON TABLE inventory_reservations IS
  'HASH-partitioned by inventoryItemId (16 partitions); apply ARCHIVAL_BATCH_SIZE batches for terminal rows';
COMMENT ON TABLE inventory_movements IS
  'RANGE-partitioned monthly by createdAt; maintain with larekmart_ensure_monthly_partitions';
COMMENT ON TABLE outbox_events IS
  'RANGE-partitioned monthly by created_at; maintain with larekmart_ensure_monthly_partitions';

COMMIT;
