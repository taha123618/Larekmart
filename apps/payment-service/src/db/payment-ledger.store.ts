import crypto from "node:crypto";
import { Pool, type PoolClient } from "pg";
import type {
  CodCollectionRecord,
  ReconciliationInputRecord,
  ReconciliationResultItem,
} from "@repo/types";

export interface ReconcileBatchSummary {
  total: number;
  matched: number;
  underpaid: number;
  overpaid: number;
  missingSettlement: number;
  totalDiscrepancy: number;
}

export interface ReconcileBatchResult {
  items: ReconciliationResultItem[];
  summary: ReconcileBatchSummary;
}

export interface RecordCodCollectionInput {
  orderId: string;
  courierId: string;
  userId?: string;
  sellerId?: string;
  expectedAmount: number;
  collectedAmount: number;
  currency: string;
  receiptReference?: string;
  idempotencyKey?: string;
}

export interface RemitCodCollectionInput {
  orderId: string;
  remittedAmount: number;
  settlementBatchId: string;
  idempotencyKey?: string;
}

export interface PaymentLedgerStore {
  readonly kind: "postgres" | "memory";
  init(): Promise<void>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
  reconcileBatch(
    records: ReconciliationInputRecord[],
    batchIdempotencyKey?: string,
  ): Promise<ReconcileBatchResult>;
  getReconciliationHistory(limit?: number): Promise<ReconciliationResultItem[]>;
  recordCodCollection(
    input: RecordCodCollectionInput,
  ): Promise<CodCollectionRecord>;
  remitCodCollection(
    input: RemitCodCollectionInput,
  ): Promise<CodCollectionRecord>;
  getCodCollection(orderId: string): Promise<CodCollectionRecord | null>;
}

/**
 * Computes a deterministic SHA-256 idempotency key for a reconciliation line item
 * when an explicit caller `Idempotency-Key` is not supplied.
 */
export function buildReconciliationIdempotencyKey(
  rec: ReconciliationInputRecord,
  index: number,
  batchIdempotencyKey?: string,
): string {
  if (batchIdempotencyKey && batchIdempotencyKey.trim().length > 0) {
    return `recon:batch:${batchIdempotencyKey.trim()}:${index}:${rec.orderId}`;
  }
  const canonical = [
    rec.provider,
    rec.orderId,
    rec.providerReference || "",
    rec.currency,
    rec.expectedAmount.toFixed(2),
    rec.settledAmount.toFixed(2),
  ].join("|");
  return `recon:hash:${crypto.createHash("sha256").update(canonical).digest("hex")}`;
}

export function buildCodCollectionIdempotencyKey(
  input: RecordCodCollectionInput,
): string {
  if (input.idempotencyKey && input.idempotencyKey.trim().length > 0) {
    return input.idempotencyKey.trim();
  }
  const canonical = [
    input.orderId,
    input.courierId,
    input.expectedAmount.toFixed(2),
    input.collectedAmount.toFixed(2),
    input.currency,
    input.receiptReference || "",
  ].join("|");
  return `cod:collect:${crypto.createHash("sha256").update(canonical).digest("hex")}`;
}

export function buildCodRemittanceIdempotencyKey(
  input: RemitCodCollectionInput,
): string {
  if (input.idempotencyKey && input.idempotencyKey.trim().length > 0) {
    return input.idempotencyKey.trim();
  }
  return `cod:remit:${input.orderId}:${input.settlementBatchId}`;
}

function evaluateReconciliationItem(
  rec: ReconciliationInputRecord,
  nowIso: string,
): ReconciliationResultItem {
  const diff = Number((rec.settledAmount - rec.expectedAmount).toFixed(2));
  let status: ReconciliationResultItem["status"] = "MATCHED";
  if (rec.settledAmount === 0 && rec.expectedAmount > 0) {
    status = "MISSING_SETTLEMENT";
  } else if (diff < -0.01) {
    status = "UNDERPAID";
  } else if (diff > 0.01) {
    status = "OVERPAID";
  }
  return {
    ...rec,
    status,
    discrepancyAmount: diff,
    reconciledAt: nowIso,
  };
}

function summarizeReconciliation(
  items: ReconciliationResultItem[],
): ReconcileBatchSummary {
  return {
    total: items.length,
    matched: items.filter((i) => i.status === "MATCHED").length,
    underpaid: items.filter((i) => i.status === "UNDERPAID").length,
    overpaid: items.filter((i) => i.status === "OVERPAID").length,
    missingSettlement: items.filter((i) => i.status === "MISSING_SETTLEMENT")
      .length,
    totalDiscrepancy: Number(
      items.reduce((acc, i) => acc + i.discrepancyAmount, 0).toFixed(2),
    ),
  };
}

function mapReconciliationRow(row: any): ReconciliationResultItem {
  return {
    orderId: String(row.order_id),
    expectedAmount: Number(row.expected_amount),
    settledAmount: Number(row.settled_amount),
    currency: String(row.currency),
    provider: String(row.provider),
    providerReference: String(row.provider_reference ?? ""),
    status: row.status as ReconciliationResultItem["status"],
    discrepancyAmount: Number(row.discrepancy_amount),
    reconciledAt:
      row.reconciled_at instanceof Date
        ? row.reconciled_at.toISOString()
        : String(row.reconciled_at),
  };
}

function mapCodRow(row: any): CodCollectionRecord {
  return {
    orderId: String(row.order_id),
    courierId: String(row.courier_id),
    userId: row.user_id ?? undefined,
    sellerId: row.seller_id ?? undefined,
    expectedAmount: Number(row.expected_amount),
    collectedAmount: Number(row.collected_amount),
    remittedAmount: Number(row.remitted_amount),
    currency: String(row.currency),
    status: row.status as CodCollectionRecord["status"],
    collectedAt:
      row.collected_at instanceof Date
        ? row.collected_at.toISOString()
        : String(row.collected_at),
    remittedAt: row.remitted_at
      ? row.remitted_at instanceof Date
        ? row.remitted_at.toISOString()
        : String(row.remitted_at)
      : undefined,
    receiptReference: row.receipt_reference ?? undefined,
  };
}

export const PAYMENT_LEDGER_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS payment_reconciliation_records (
  id BIGSERIAL PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  order_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_reference TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'PKR',
  expected_amount NUMERIC(14, 2) NOT NULL,
  settled_amount NUMERIC(14, 2) NOT NULL,
  discrepancy_amount NUMERIC(14, 2) NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('MATCHED', 'UNDERPAID', 'OVERPAID', 'MISSING_SETTLEMENT')),
  reconciled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_recon_reconciled_at
  ON payment_reconciliation_records (reconciled_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_payment_recon_order_id
  ON payment_reconciliation_records (order_id);

CREATE TABLE IF NOT EXISTS cod_collections (
  order_id TEXT PRIMARY KEY,
  collection_idempotency_key TEXT UNIQUE,
  remittance_idempotency_key TEXT UNIQUE,
  courier_id TEXT NOT NULL,
  user_id TEXT,
  seller_id TEXT,
  expected_amount NUMERIC(14, 2) NOT NULL,
  collected_amount NUMERIC(14, 2) NOT NULL,
  remitted_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'PKR',
  status TEXT NOT NULL CHECK (status IN ('PENDING_COLLECTION', 'COLLECTED_BY_COURIER', 'REMITTED_TO_MARKETPLACE', 'DISPUTED')),
  receipt_reference TEXT,
  settlement_batch_id TEXT,
  collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  remitted_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cod_collections_status
  ON cod_collections (status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_cod_collections_courier_id
  ON cod_collections (courier_id);
`;

export interface PgQueryable {
  query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }>;
}

export interface PgPoolLike extends PgQueryable {
  connect: () => Promise<PoolClient>;
  end: () => Promise<void>;
}

/**
 * Durable PostgreSQL implementation of the COD and Reconciliation Ledger.
 * Safe across container restarts and horizontally scaled Kubernetes pods (`replicas > 1`):
 * - All queries are strictly parameterized (zero string interpolation).
 * - Reconciliation inserts use `ON CONFLICT (idempotency_key) DO NOTHING` with atomic replay.
 * - COD remittances lock the target row (`SELECT ... FOR UPDATE`) inside a transaction so
 *   concurrent retries across pods cannot double-remit or produce split-brain balances.
 */
export class PostgresPaymentLedgerStore implements PaymentLedgerStore {
  public readonly kind = "postgres" as const;
  private readonly pool: PgPoolLike;
  private schemaReady: Promise<void> | null = null;

  constructor(poolOrConnectionString: string | PgPoolLike) {
    if (typeof poolOrConnectionString === "string") {
      this.pool = new Pool({
        connectionString: poolOrConnectionString,
        max: Number(process.env.PG_POOL_MAX || 15),
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
      });
    } else {
      this.pool = poolOrConnectionString;
    }
  }

  public async init(): Promise<void> {
    if (!this.schemaReady) {
      this.schemaReady = this.pool
        .query(PAYMENT_LEDGER_SCHEMA_SQL)
        .then(() => undefined)
        .catch((err) => {
          this.schemaReady = null;
          throw err;
        });
    }
    await this.schemaReady;
  }

  public async ping(): Promise<boolean> {
    const res = await this.pool.query("SELECT 1 AS ok");
    return Boolean(res.rows[0]?.ok === 1);
  }

  public async close(): Promise<void> {
    await this.pool.end();
  }

  private async withTransaction<T>(
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    await this.init();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async reconcileBatch(
    records: ReconciliationInputRecord[],
    batchIdempotencyKey?: string,
  ): Promise<ReconcileBatchResult> {
    const nowIso = new Date().toISOString();
    const items = await this.withTransaction(async (client) => {
      const persisted: ReconciliationResultItem[] = [];

      for (let i = 0; i < records.length; i++) {
        const rec = records[i]!;
        const evaluated = evaluateReconciliationItem(rec, nowIso);
        const idempotencyKey = buildReconciliationIdempotencyKey(
          rec,
          i,
          batchIdempotencyKey,
        );

        const inserted = await client.query(
          `INSERT INTO payment_reconciliation_records (
            idempotency_key,
            order_id,
            provider,
            provider_reference,
            currency,
            expected_amount,
            settled_amount,
            discrepancy_amount,
            status,
            reconciled_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          ON CONFLICT (idempotency_key) DO NOTHING
          RETURNING *`,
          [
            idempotencyKey,
            evaluated.orderId,
            evaluated.provider,
            evaluated.providerReference,
            evaluated.currency,
            evaluated.expectedAmount,
            evaluated.settledAmount,
            evaluated.discrepancyAmount,
            evaluated.status,
            evaluated.reconciledAt,
          ],
        );

        if (inserted.rows.length > 0) {
          persisted.push(mapReconciliationRow(inserted.rows[0]));
        } else {
          const existing = await client.query(
            `SELECT * FROM payment_reconciliation_records WHERE idempotency_key = $1`,
            [idempotencyKey],
          );
          if (existing.rows.length > 0) {
            persisted.push(mapReconciliationRow(existing.rows[0]));
          } else {
            persisted.push(evaluated);
          }
        }
      }

      return persisted;
    });

    return { items, summary: summarizeReconciliation(items) };
  }

  public async getReconciliationHistory(
    limit = 100,
  ): Promise<ReconciliationResultItem[]> {
    await this.init();
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const res = await this.pool.query(
      `SELECT * FROM (
         SELECT * FROM payment_reconciliation_records
         ORDER BY reconciled_at DESC, id DESC
         LIMIT $1
       ) recent
       ORDER BY reconciled_at ASC, id ASC`,
      [safeLimit],
    );
    return res.rows.map(mapReconciliationRow);
  }

  public async recordCodCollection(
    input: RecordCodCollectionInput,
  ): Promise<CodCollectionRecord> {
    const idempotencyKey = buildCodCollectionIdempotencyKey(input);
    const isShort = input.collectedAmount + 0.01 < input.expectedAmount;
    const status: CodCollectionRecord["status"] = isShort
      ? "DISPUTED"
      : "COLLECTED_BY_COURIER";
    const collectedAt = new Date().toISOString();

    return await this.withTransaction(async (client) => {
      // Idempotent replay by collection idempotency key
      const byKey = await client.query(
        `SELECT * FROM cod_collections WHERE collection_idempotency_key = $1`,
        [idempotencyKey],
      );
      if (byKey.rows.length > 0) {
        return mapCodRow(byKey.rows[0]);
      }

      // Guard against overwriting an already-remitted COD settlement
      const byOrder = await client.query(
        `SELECT * FROM cod_collections WHERE order_id = $1 FOR UPDATE`,
        [input.orderId],
      );
      if (
        byOrder.rows.length > 0 &&
        byOrder.rows[0].status === "REMITTED_TO_MARKETPLACE"
      ) {
        throw new Error(
          `COD collection for order ${input.orderId} is already remitted and immutable`,
        );
      }

      const upserted = await client.query(
        `INSERT INTO cod_collections (
          order_id,
          collection_idempotency_key,
          courier_id,
          user_id,
          seller_id,
          expected_amount,
          collected_amount,
          remitted_amount,
          currency,
          status,
          receipt_reference,
          collected_at,
          updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9, $10, $11, NOW())
        ON CONFLICT (order_id) DO UPDATE SET
          collection_idempotency_key = EXCLUDED.collection_idempotency_key,
          courier_id = EXCLUDED.courier_id,
          user_id = COALESCE(EXCLUDED.user_id, cod_collections.user_id),
          seller_id = COALESCE(EXCLUDED.seller_id, cod_collections.seller_id),
          expected_amount = EXCLUDED.expected_amount,
          collected_amount = EXCLUDED.collected_amount,
          currency = EXCLUDED.currency,
          status = EXCLUDED.status,
          receipt_reference = EXCLUDED.receipt_reference,
          collected_at = EXCLUDED.collected_at,
          updated_at = NOW()
        WHERE cod_collections.status <> 'REMITTED_TO_MARKETPLACE'
        RETURNING *`,
        [
          input.orderId,
          idempotencyKey,
          input.courierId,
          input.userId ?? null,
          input.sellerId ?? null,
          input.expectedAmount,
          input.collectedAmount,
          input.currency,
          status,
          input.receiptReference ?? null,
          collectedAt,
        ],
      );

      if (upserted.rows.length === 0) {
        throw new Error(
          `COD collection for order ${input.orderId} is already remitted and immutable`,
        );
      }

      return mapCodRow(upserted.rows[0]);
    });
  }

  public async remitCodCollection(
    input: RemitCodCollectionInput,
  ): Promise<CodCollectionRecord> {
    const idempotencyKey = buildCodRemittanceIdempotencyKey(input);

    return await this.withTransaction(async (client) => {
      // Idempotent replay by remittance idempotency key
      const byKey = await client.query(
        `SELECT * FROM cod_collections WHERE remittance_idempotency_key = $1`,
        [idempotencyKey],
      );
      if (byKey.rows.length > 0) {
        return mapCodRow(byKey.rows[0]);
      }

      // Row-level lock prevents split-brain concurrent remittance across pods
      const existingRes = await client.query(
        `SELECT * FROM cod_collections WHERE order_id = $1 FOR UPDATE`,
        [input.orderId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new Error(`No COD collection found for order ${input.orderId}`);
      }
      if (existing.status === "DISPUTED") {
        throw new Error(
          `Cannot remit disputed COD collection for order ${input.orderId}`,
        );
      }
      if (existing.status === "REMITTED_TO_MARKETPLACE") {
        if (existing.settlement_batch_id === input.settlementBatchId) {
          return mapCodRow(existing);
        }
        throw new Error(
          `COD collection for order ${input.orderId} was already remitted under batch ${existing.settlement_batch_id}`,
        );
      }

      const collectedAmount = Number(existing.collected_amount);
      const nextStatus: CodCollectionRecord["status"] =
        input.remittedAmount + 0.01 < collectedAmount
          ? "DISPUTED"
          : "REMITTED_TO_MARKETPLACE";

      const updated = await client.query(
        `UPDATE cod_collections
         SET remitted_amount = $2,
             remitted_at = NOW(),
             receipt_reference = $3,
             settlement_batch_id = $3,
             remittance_idempotency_key = $4,
             status = $5,
             updated_at = NOW()
         WHERE order_id = $1
         RETURNING *`,
        [
          input.orderId,
          input.remittedAmount,
          input.settlementBatchId,
          idempotencyKey,
          nextStatus,
        ],
      );

      return mapCodRow(updated.rows[0]);
    });
  }

  public async getCodCollection(
    orderId: string,
  ): Promise<CodCollectionRecord | null> {
    await this.init();
    const res = await this.pool.query(
      `SELECT * FROM cod_collections WHERE order_id = $1`,
      [orderId],
    );
    return res.rows.length > 0 ? mapCodRow(res.rows[0]) : null;
  }
}

/**
 * In-memory test store ONLY for offline non-production unit tests when `DATABASE_URL`
 * is unset. Production (`NODE_ENV=production`) ALWAYS fails closed if `DATABASE_URL`
 * is missing. Mirrors the exact same idempotency-key semantics as PostgreSQL.
 */
export class InMemoryPaymentLedgerStore implements PaymentLedgerStore {
  public readonly kind = "memory" as const;
  private readonly reconByKey = new Map<string, ReconciliationResultItem>();
  private readonly reconHistory: ReconciliationResultItem[] = [];
  private readonly codByOrder = new Map<
    string,
    CodCollectionRecord & {
      collectionIdempotencyKey?: string;
      remittanceIdempotencyKey?: string;
      settlementBatchId?: string;
    }
  >();
  private readonly codOrderByCollectKey = new Map<string, string>();
  private readonly codOrderByRemitKey = new Map<string, string>();

  public async init(): Promise<void> {}
  public async ping(): Promise<boolean> {
    return true;
  }
  public async close(): Promise<void> {}

  public async reconcileBatch(
    records: ReconciliationInputRecord[],
    batchIdempotencyKey?: string,
  ): Promise<ReconcileBatchResult> {
    const nowIso = new Date().toISOString();
    const items: ReconciliationResultItem[] = records.map((rec, i) => {
      const key = buildReconciliationIdempotencyKey(
        rec,
        i,
        batchIdempotencyKey,
      );
      const existing = this.reconByKey.get(key);
      if (existing) {
        return existing;
      }
      const item = evaluateReconciliationItem(rec, nowIso);
      this.reconByKey.set(key, item);
      this.reconHistory.push(item);
      return item;
    });
    return { items, summary: summarizeReconciliation(items) };
  }

  public async getReconciliationHistory(
    limit = 100,
  ): Promise<ReconciliationResultItem[]> {
    return this.reconHistory.slice(-Math.max(1, Math.min(500, limit)));
  }

  public async recordCodCollection(
    input: RecordCodCollectionInput,
  ): Promise<CodCollectionRecord> {
    const key = buildCodCollectionIdempotencyKey(input);
    const existingOrderId = this.codOrderByCollectKey.get(key);
    if (existingOrderId) {
      const existing = this.codByOrder.get(existingOrderId);
      if (existing) return this.stripInternal(existing);
    }

    const current = this.codByOrder.get(input.orderId);
    if (current?.status === "REMITTED_TO_MARKETPLACE") {
      throw new Error(
        `COD collection for order ${input.orderId} is already remitted and immutable`,
      );
    }

    const isShort = input.collectedAmount + 0.01 < input.expectedAmount;
    const record = {
      orderId: input.orderId,
      courierId: input.courierId,
      userId: input.userId ?? current?.userId,
      sellerId: input.sellerId ?? current?.sellerId,
      expectedAmount: input.expectedAmount,
      collectedAmount: input.collectedAmount,
      remittedAmount: 0,
      currency: input.currency,
      status: (isShort
        ? "DISPUTED"
        : "COLLECTED_BY_COURIER") as CodCollectionRecord["status"],
      collectedAt: new Date().toISOString(),
      receiptReference: input.receiptReference,
      collectionIdempotencyKey: key,
    };
    this.codByOrder.set(input.orderId, record);
    this.codOrderByCollectKey.set(key, input.orderId);
    return this.stripInternal(record);
  }

  public async remitCodCollection(
    input: RemitCodCollectionInput,
  ): Promise<CodCollectionRecord> {
    const key = buildCodRemittanceIdempotencyKey(input);
    const replayedOrderId = this.codOrderByRemitKey.get(key);
    if (replayedOrderId) {
      const replayed = this.codByOrder.get(replayedOrderId);
      if (replayed) return this.stripInternal(replayed);
    }

    const existing = this.codByOrder.get(input.orderId);
    if (!existing) {
      throw new Error(`No COD collection found for order ${input.orderId}`);
    }
    if (existing.status === "DISPUTED") {
      throw new Error(
        `Cannot remit disputed COD collection for order ${input.orderId}`,
      );
    }
    if (existing.status === "REMITTED_TO_MARKETPLACE") {
      if (existing.settlementBatchId === input.settlementBatchId) {
        return this.stripInternal(existing);
      }
      throw new Error(
        `COD collection for order ${input.orderId} was already remitted under batch ${existing.settlementBatchId}`,
      );
    }

    existing.remittedAmount = input.remittedAmount;
    existing.remittedAt = new Date().toISOString();
    existing.receiptReference = input.settlementBatchId;
    existing.settlementBatchId = input.settlementBatchId;
    existing.remittanceIdempotencyKey = key;
    existing.status =
      input.remittedAmount + 0.01 < existing.collectedAmount
        ? "DISPUTED"
        : "REMITTED_TO_MARKETPLACE";

    this.codByOrder.set(input.orderId, existing);
    this.codOrderByRemitKey.set(key, input.orderId);
    return this.stripInternal(existing);
  }

  public async getCodCollection(
    orderId: string,
  ): Promise<CodCollectionRecord | null> {
    const row = this.codByOrder.get(orderId);
    return row ? this.stripInternal(row) : null;
  }

  private stripInternal(
    row: CodCollectionRecord & {
      collectionIdempotencyKey?: string;
      remittanceIdempotencyKey?: string;
      settlementBatchId?: string;
    },
  ): CodCollectionRecord {
    return {
      orderId: row.orderId,
      courierId: row.courierId,
      userId: row.userId,
      sellerId: row.sellerId,
      expectedAmount: row.expectedAmount,
      collectedAmount: row.collectedAmount,
      remittedAmount: row.remittedAmount,
      currency: row.currency,
      status: row.status,
      collectedAt: row.collectedAt,
      remittedAt: row.remittedAt,
      receiptReference: row.receiptReference,
    };
  }
}

let activeStore: PaymentLedgerStore | null = null;

export function getPaymentLedgerStore(): PaymentLedgerStore {
  if (activeStore) {
    return activeStore;
  }

  const databaseUrl =
    process.env.PAYMENT_DATABASE_URL || process.env.DATABASE_URL;

  if (databaseUrl && databaseUrl.trim().length > 0) {
    activeStore = new PostgresPaymentLedgerStore(databaseUrl.trim());
    return activeStore;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "DATABASE_URL (or PAYMENT_DATABASE_URL) is required in production for durable PostgreSQL COD & reconciliation ledger persistence",
    );
  }

  activeStore = new InMemoryPaymentLedgerStore();
  return activeStore;
}

export function setPaymentLedgerStore(store: PaymentLedgerStore | null): void {
  activeStore = store;
}

export async function initPaymentLedgerStore(): Promise<void> {
  await getPaymentLedgerStore().init();
}

export async function pingPaymentLedgerDb(): Promise<boolean> {
  return await getPaymentLedgerStore().ping();
}

export async function closePaymentLedgerStore(): Promise<void> {
  if (activeStore) {
    const store = activeStore;
    activeStore = null;
    await store.close();
  }
}
