import assert from "node:assert/strict";
import crypto from "node:crypto";
import { getPaymentProviderAdapter } from "../src/adapters/payment-provider.adapter.js";
import {
  reconcilePaymentBatch,
  getReconciliationHistory,
  recordCodCollection,
  remitCodCollection,
  getCodCollection,
} from "../src/services/reconciliation-cod.service.js";
import {
  PostgresPaymentLedgerStore,
  InMemoryPaymentLedgerStore,
  getPaymentLedgerStore,
  setPaymentLedgerStore,
  type PgPoolLike,
} from "../src/db/payment-ledger.store.js";

console.log("=== payment-service Operations & PostgreSQL Ledger Tests ===");

// Isolate offline unit suite from any local DATABASE_URL
setPaymentLedgerStore(new InMemoryPaymentLedgerStore());

// 1. Multi-provider adapters
const jc = await getPaymentProviderAdapter("JAZZCASH").createPaymentIntent({
  orderId: "ord_jc_1",
  userId: "usr_1",
  amount: 2500,
  currency: "PKR",
});
assert.equal(jc.provider, "JAZZCASH");
assert.equal(jc.status, "REQUIRES_ACTION");
assert.ok(jc.redirectUrl?.includes("ord_jc_1"));

const cod = await getPaymentProviderAdapter("COD").createPaymentIntent({
  orderId: "ord_cod_1",
  userId: "usr_1",
  amount: 1500,
  currency: "PKR",
});
assert.equal(cod.status, "PENDING_COLLECTION");

const jcAdapter = getPaymentProviderAdapter("JAZZCASH");
const samplePayload = JSON.stringify({ orderId: "ord_jc_1", amount: 2500 });
const validSig = crypto
  .createHmac(
    "sha256",
    process.env.JAZZCASH_INTEGRITY_SALT || "test_jazzcash_salt",
  )
  .update(samplePayload)
  .digest("hex");
assert.equal(jcAdapter.verifySignature(samplePayload, validSig), true);
assert.equal(
  jcAdapter.verifySignature(samplePayload, "tampered_signature"),
  false,
);
console.log(
  "  ✔ Multi-provider payment adapters & HMAC verification verified",
);

// 2. Payment reconciliation & idempotent batch deduplication
const sampleBatch = [
  {
    orderId: "ord_1",
    expectedAmount: 1000,
    settledAmount: 1000,
    currency: "PKR",
    provider: "STRIPE",
    providerReference: "pi_1",
  },
  {
    orderId: "ord_2",
    expectedAmount: 2000,
    settledAmount: 1850,
    currency: "PKR",
    provider: "JAZZCASH",
    providerReference: "jc_2",
  },
  {
    orderId: "ord_3",
    expectedAmount: 500,
    settledAmount: 0,
    currency: "PKR",
    provider: "EASYPAISA",
    providerReference: "ep_3",
  },
];

const recon = await reconcilePaymentBatch(sampleBatch, "batch-idemp-key-001");
assert.equal(recon.summary.matched, 1);
assert.equal(recon.summary.underpaid, 1);
assert.equal(recon.summary.missingSettlement, 1);
assert.equal(recon.summary.totalDiscrepancy, -650);

// Replay with same Idempotency-Key must NOT duplicate rows in ledger history
const reconReplay = await reconcilePaymentBatch(
  sampleBatch,
  "batch-idemp-key-001",
);
assert.equal(reconReplay.summary.total, 3);
const historyAfterReplay = await getReconciliationHistory();
assert.equal(
  historyAfterReplay.length,
  3,
  "Idempotent reconciliation replay must not duplicate ledger records",
);
console.log(
  "  ✔ Payment reconciliation discrepancies & idempotent replay verified",
);

// 3. COD collection, idempotent remittance, double-remittance & immutability guards
const collected = await recordCodCollection({
  orderId: "ord_cod_2",
  courierId: "courier_tcs_1",
  expectedAmount: 3200,
  collectedAmount: 3200,
  currency: "PKR",
  idempotencyKey: "cod-collect-key-ord-2",
});
assert.equal(collected.status, "COLLECTED_BY_COURIER");

const remitted = await remitCodCollection({
  orderId: "ord_cod_2",
  remittedAmount: 3200,
  settlementBatchId: "batch_9001",
  idempotencyKey: "cod-remit-key-ord-2",
});
assert.equal(remitted.status, "REMITTED_TO_MARKETPLACE");
assert.equal((await getCodCollection("ord_cod_2"))?.remittedAmount, 3200);

// Replaying the same remittance key returns the existing settled record idempotently
const remittedReplay = await remitCodCollection({
  orderId: "ord_cod_2",
  remittedAmount: 3200,
  settlementBatchId: "batch_9001",
  idempotencyKey: "cod-remit-key-ord-2",
});
assert.equal(remittedReplay.status, "REMITTED_TO_MARKETPLACE");

// Attempting to double-remit under a DIFFERENT settlement batch MUST reject
await assert.rejects(
  () =>
    remitCodCollection({
      orderId: "ord_cod_2",
      remittedAmount: 3200,
      settlementBatchId: "batch_9999_duplicate",
      idempotencyKey: "cod-remit-key-ord-2-dup",
    }),
  /already remitted/i,
  "Double remittance under a different settlement batch must be rejected",
);

// Attempting to overwrite a remitted COD record with a new collection MUST reject
await assert.rejects(
  () =>
    recordCodCollection({
      orderId: "ord_cod_2",
      courierId: "courier_tcs_1",
      expectedAmount: 3200,
      collectedAmount: 100,
      currency: "PKR",
      idempotencyKey: "cod-collect-overwrite-attempt",
    }),
  /already remitted and immutable/i,
  "Remitted COD collections must remain immutable",
);
console.log(
  "  ✔ COD collection, idempotent remittance, double-remit & immutability guards verified",
);

// 4. PostgresPaymentLedgerStore transactional SQL, FOR UPDATE locking & restart survival
{
  const pgReconTable = new Map<string, any>();
  const pgCodTable = new Map<string, any>();
  const executedSql: string[] = [];
  let seqId = 1;

  const executeMockQuery = async (
    text: string,
    values: unknown[] = [],
  ): Promise<{ rows: any[] }> => {
    const sql = text.trim();
    executedSql.push(sql);

    if (
      sql.startsWith("CREATE TABLE") ||
      sql === "BEGIN" ||
      sql === "COMMIT" ||
      sql === "ROLLBACK"
    ) {
      return { rows: [] };
    }
    if (sql === "SELECT 1 AS ok") {
      return { rows: [{ ok: 1 }] };
    }
    if (sql.startsWith("INSERT INTO payment_reconciliation_records")) {
      const key = String(values[0]);
      if (pgReconTable.has(key)) {
        return { rows: [] };
      }
      const row = {
        id: seqId++,
        idempotency_key: key,
        order_id: values[1],
        provider: values[2],
        provider_reference: values[3],
        currency: values[4],
        expected_amount: values[5],
        settled_amount: values[6],
        discrepancy_amount: values[7],
        status: values[8],
        reconciled_at: values[9],
      };
      pgReconTable.set(key, row);
      return { rows: [row] };
    }
    if (
      sql.startsWith(
        "SELECT * FROM payment_reconciliation_records WHERE idempotency_key",
      )
    ) {
      const existing = pgReconTable.get(String(values[0]));
      return { rows: existing ? [existing] : [] };
    }
    if (
      sql.includes("FROM payment_reconciliation_records") &&
      sql.includes("LIMIT $1")
    ) {
      return {
        rows: Array.from(pgReconTable.values()).slice(-Number(values[0])),
      };
    }
    if (
      sql.startsWith(
        "SELECT * FROM cod_collections WHERE collection_idempotency_key",
      )
    ) {
      const found = Array.from(pgCodTable.values()).find(
        (r) => r.collection_idempotency_key === values[0],
      );
      return { rows: found ? [found] : [] };
    }
    if (
      sql.startsWith(
        "SELECT * FROM cod_collections WHERE remittance_idempotency_key",
      )
    ) {
      const found = Array.from(pgCodTable.values()).find(
        (r) => r.remittance_idempotency_key === values[0],
      );
      return { rows: found ? [found] : [] };
    }
    if (sql.startsWith("SELECT * FROM cod_collections WHERE order_id = $1")) {
      const found = pgCodTable.get(String(values[0]));
      return { rows: found ? [found] : [] };
    }
    if (sql.startsWith("INSERT INTO cod_collections")) {
      const orderId = String(values[0]);
      const existing = pgCodTable.get(orderId);
      if (existing?.status === "REMITTED_TO_MARKETPLACE") {
        return { rows: [] };
      }
      const row = {
        order_id: orderId,
        collection_idempotency_key: values[1],
        remittance_idempotency_key: null,
        courier_id: values[2],
        user_id: values[3],
        seller_id: values[4],
        expected_amount: values[5],
        collected_amount: values[6],
        remitted_amount: 0,
        currency: values[7],
        status: values[8],
        receipt_reference: values[9],
        settlement_batch_id: null,
        collected_at: values[10],
        remitted_at: null,
      };
      pgCodTable.set(orderId, row);
      return { rows: [row] };
    }
    if (sql.startsWith("UPDATE cod_collections")) {
      const orderId = String(values[0]);
      const existing = pgCodTable.get(orderId);
      if (!existing) return { rows: [] };
      const updated = {
        ...existing,
        remitted_amount: values[1],
        remitted_at: new Date().toISOString(),
        receipt_reference: values[2],
        settlement_batch_id: values[2],
        remittance_idempotency_key: values[3],
        status: values[4],
      };
      pgCodTable.set(orderId, updated);
      return { rows: [updated] };
    }
    throw new Error(`Unexpected SQL in mock PG pool: ${sql}`);
  };

  const mockPool: PgPoolLike = {
    query: executeMockQuery,
    connect: async () =>
      ({
        query: executeMockQuery,
        release: () => {},
      }) as any,
    end: async () => {},
  };

  // Pod A writes COD collection + remittance + reconciliation to PostgreSQL
  const podAStore = new PostgresPaymentLedgerStore(mockPool);
  assert.equal(await podAStore.ping(), true);
  await podAStore.recordCodCollection({
    orderId: "ord_pg_pod_1",
    courierId: "courier_leopards_7",
    expectedAmount: 4500,
    collectedAmount: 4500,
    currency: "PKR",
    idempotencyKey: "pg-collect-key-1",
  });
  await podAStore.remitCodCollection({
    orderId: "ord_pg_pod_1",
    remittedAmount: 4500,
    settlementBatchId: "pg_batch_100",
    idempotencyKey: "pg-remit-key-1",
  });
  await podAStore.reconcileBatch(
    [
      {
        orderId: "ord_pg_pod_1",
        expectedAmount: 4500,
        settledAmount: 4500,
        currency: "PKR",
        provider: "COD",
        providerReference: "pg_batch_100",
      },
    ],
    "pg-recon-key-1",
  );

  // Pod B (fresh instance simulating restart / 2nd K8s replica) reads durable state
  const podBStore = new PostgresPaymentLedgerStore(mockPool);
  const survivedCod = await podBStore.getCodCollection("ord_pg_pod_1");
  assert.equal(survivedCod?.status, "REMITTED_TO_MARKETPLACE");
  assert.equal(survivedCod?.remittedAmount, 4500);

  // Pod B replaying the same reconciliation key does not create duplicate rows
  await podBStore.reconcileBatch(
    [
      {
        orderId: "ord_pg_pod_1",
        expectedAmount: 4500,
        settledAmount: 4500,
        currency: "PKR",
        provider: "COD",
        providerReference: "pg_batch_100",
      },
    ],
    "pg-recon-key-1",
  );
  assert.equal(
    (await podBStore.getReconciliationHistory()).length,
    1,
    "PostgreSQL ON CONFLICT (idempotency_key) must prevent duplicate rows across pods",
  );
  assert.ok(
    executedSql.some((s) => s.includes("FOR UPDATE")),
    "PostgreSQL COD remittance must acquire row-level FOR UPDATE lock",
  );
  console.log(
    "  ✔ PostgresPaymentLedgerStore transactional FOR UPDATE locking & cross-pod persistence verified",
  );
}

// 5. Production fail-closed verification (adapter secrets + PostgreSQL DATABASE_URL)
const prevNodeEnv = process.env.NODE_ENV;
const prevJcSalt = process.env.JAZZCASH_INTEGRITY_SALT;
const prevEpKey = process.env.EASYPAISA_HASH_KEY;
const prevDbUrl = process.env.DATABASE_URL;
const prevPayDbUrl = process.env.PAYMENT_DATABASE_URL;
try {
  process.env.NODE_ENV = "production";
  delete process.env.JAZZCASH_INTEGRITY_SALT;
  delete process.env.EASYPAISA_HASH_KEY;
  delete process.env.DATABASE_URL;
  delete process.env.PAYMENT_DATABASE_URL;
  setPaymentLedgerStore(null);

  assert.throws(
    () => getPaymentLedgerStore(),
    /DATABASE_URL.*required in production/i,
    "Production payment-service MUST fail closed if DATABASE_URL is missing",
  );
  assert.equal(
    getPaymentProviderAdapter("JAZZCASH").verifySignature(
      samplePayload,
      validSig,
    ),
    false,
  );
  assert.equal(
    getPaymentProviderAdapter("EASYPAISA").verifySignature(
      samplePayload,
      validSig,
    ),
    false,
  );
  console.log(
    "  ✔ Production fail-closed verification (PostgreSQL ledger & adapter signatures) verified",
  );
} finally {
  setPaymentLedgerStore(null);
  process.env.NODE_ENV = prevNodeEnv;
  if (prevJcSalt !== undefined)
    process.env.JAZZCASH_INTEGRITY_SALT = prevJcSalt;
  if (prevEpKey !== undefined) process.env.EASYPAISA_HASH_KEY = prevEpKey;
  if (prevDbUrl !== undefined) process.env.DATABASE_URL = prevDbUrl;
  if (prevPayDbUrl !== undefined)
    process.env.PAYMENT_DATABASE_URL = prevPayDbUrl;
}
