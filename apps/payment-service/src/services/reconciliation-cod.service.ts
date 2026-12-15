import type {
  ReconciliationInputRecord,
  ReconciliationResultItem,
  CodCollectionStatus,
  CodCollectionRecord,
} from "@repo/types";
import {
  getPaymentLedgerStore,
  type ReconcileBatchResult,
  type RecordCodCollectionInput,
  type RemitCodCollectionInput,
} from "../db/payment-ledger.store.js";

export type {
  ReconciliationInputRecord,
  ReconciliationResultItem,
  CodCollectionStatus,
  CodCollectionRecord,
  ReconcileBatchResult,
  RecordCodCollectionInput,
  RemitCodCollectionInput,
};
export type CodStatus = CodCollectionStatus;

export function validateReconcileBatch(body: unknown): {
  success: boolean;
  data?: { records: ReconciliationInputRecord[] };
  error?: string;
} {
  const b = body as { records?: unknown[] } | null;
  if (!b || !Array.isArray(b.records) || b.records.length === 0) {
    return { success: false, error: "records must be a non-empty array" };
  }
  const records: ReconciliationInputRecord[] = [];
  for (const r of b.records) {
    const rec = r as Record<string, unknown>;
    if (
      !rec?.orderId ||
      typeof rec.expectedAmount !== "number" ||
      typeof rec.settledAmount !== "number"
    ) {
      return {
        success: false,
        error:
          "Each record requires orderId, expectedAmount, and settledAmount",
      };
    }
    records.push({
      orderId: String(rec.orderId),
      expectedAmount: rec.expectedAmount,
      settledAmount: rec.settledAmount,
      currency: String(rec.currency || "PKR"),
      provider: String(rec.provider || "STRIPE"),
      providerReference: String(rec.providerReference || ""),
    });
  }
  return { success: true, data: { records } };
}

export async function reconcilePaymentBatch(
  records: ReconciliationInputRecord[],
  batchIdempotencyKey?: string,
): Promise<ReconcileBatchResult> {
  return await getPaymentLedgerStore().reconcileBatch(
    records,
    batchIdempotencyKey,
  );
}

export async function getReconciliationHistory(
  limit = 100,
): Promise<ReconciliationResultItem[]> {
  return await getPaymentLedgerStore().getReconciliationHistory(limit);
}

export async function recordCodCollection(
  input: RecordCodCollectionInput,
): Promise<CodCollectionRecord> {
  return await getPaymentLedgerStore().recordCodCollection(input);
}

export async function remitCodCollection(
  input: RemitCodCollectionInput,
): Promise<CodCollectionRecord> {
  return await getPaymentLedgerStore().remitCodCollection(input);
}

export async function getCodCollection(
  orderId: string,
): Promise<CodCollectionRecord | null> {
  return await getPaymentLedgerStore().getCodCollection(orderId);
}
