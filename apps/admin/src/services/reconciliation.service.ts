/**
 * reconciliation.service.ts — Admin service for Order Saga & Financial Reconciliation.
 * Routes through API Gateway admin endpoints (`/api/v1/admin/orders/reconciliation/*`).
 */

import { fetchWithTimeout } from "@/lib/fetch-with-timeout";
import { getApiGatewayUrl } from "./gateway.service";

export interface ReconciliationStatusSnapshot {
  timestamp: string;
  stuckPendingConfirmationOrders: number;
  confirmedMissingOutboxOrders: number;
  stuckRefundRequestedOrders: number;
  expiredEarlyAckClaims: number;
  orphanEarlyAcks: number;
  healthy: boolean;
}

export interface ReconciliationSweepReport {
  timestamp: string;
  repairedConfirmedOutboxCount: number;
  reconciledPendingOrdersCount: number;
  releasedExpiredAckClaimsCount: number;
  repairedStuckRefundsCount: number;
  orphanEarlyAcksDetected: number;
}

const getAdminReconciliationBase = (): string => {
  const apiBase = getApiGatewayUrl();
  return `${apiBase}/api/v1/admin/orders/reconciliation`;
};

function getHeaders(authToken?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (authToken) {
    headers["Authorization"] = `Bearer ${authToken}`;
  }
  return headers;
}

export async function fetchReconciliationStatus(
  authToken?: string | null,
): Promise<ReconciliationStatusSnapshot> {
  const res = await fetchWithTimeout(`${getAdminReconciliationBase()}/status`, {
    method: "GET",
    headers: getHeaders(authToken),
  });

  if (!res.ok) {
    const errorBody = await res.json().catch(() => ({}));
    throw new Error(
      errorBody.message ||
        `Failed to fetch reconciliation status: HTTP ${res.status}`,
    );
  }

  return (await res.json()) as ReconciliationStatusSnapshot;
}

export async function triggerReconciliationSweep(
  authToken?: string | null,
): Promise<ReconciliationSweepReport> {
  const res = await fetchWithTimeout(`${getAdminReconciliationBase()}/sweep`, {
    method: "POST",
    headers: getHeaders(authToken),
  });

  if (!res.ok) {
    const errorBody = await res.json().catch(() => ({}));
    throw new Error(
      errorBody.message ||
        `Failed to trigger reconciliation sweep: HTTP ${res.status}`,
    );
  }

  return (await res.json()) as ReconciliationSweepReport;
}
