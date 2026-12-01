export type SupportedPaymentProvider =
  | "STRIPE"
  | "JAZZCASH"
  | "EASYPAISA"
  | "COD";

export interface PaymentIntentRequest {
  orderId: string;
  userId: string;
  amount: number;
  currency: string;
  metadata?: Record<string, string>;
}

export interface PaymentIntentResult {
  provider: SupportedPaymentProvider;
  providerReference: string;
  status: "REQUIRES_ACTION" | "AUTHORIZED" | "CAPTURED" | "PENDING_COLLECTION";
  redirectUrl?: string;
}

export type CodCollectionStatus =
  | "PENDING_COLLECTION"
  | "COLLECTED_BY_COURIER"
  | "REMITTED_TO_MARKETPLACE"
  | "DISPUTED";

export interface CodCollectionRecord {
  orderId: string;
  courierId: string;
  userId?: string;
  sellerId?: string;
  expectedAmount: number;
  collectedAmount: number;
  remittedAmount: number;
  currency: string;
  status: CodCollectionStatus;
  collectedAt?: string;
  remittedAt?: string;
  receiptReference?: string;
}

export interface ReconciliationInputRecord {
  orderId: string;
  expectedAmount: number;
  settledAmount: number;
  currency: string;
  provider: string;
  providerReference: string;
}

export type ReconciliationItemStatus =
  | "MATCHED"
  | "UNDERPAID"
  | "OVERPAID"
  | "MISSING_SETTLEMENT";

export interface ReconciliationResultItem extends ReconciliationInputRecord {
  status: ReconciliationItemStatus;
  discrepancyAmount: number;
  reconciledAt: string;
}

export interface ReconciliationBatchSummary {
  total: number;
  matched: number;
  underpaid: number;
  overpaid: number;
  missingSettlement: number;
  totalDiscrepancy: number;
}

export interface ReconciliationSummaryResponse {
  count: number;
  items: ReconciliationResultItem[];
}
