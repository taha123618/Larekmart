/**
 * payment.service.ts — Client service for multi-provider payment intents (Stripe, JazzCash, EasyPaisa, COD)
 * and Cash-on-Delivery (COD) status tracking via API Gateway.
 */

import { fetchWithTimeout } from "@/lib/fetch-with-timeout";
import type {
  SupportedPaymentProvider,
  PaymentIntentResult,
  CodCollectionRecord,
} from "@repo/types";
import { getApiGatewayUrl } from "./gateway.service";

const PAYMENTS_BASE = `${getApiGatewayUrl()}/api/v1/payments`;

export type ClientPaymentProvider = SupportedPaymentProvider;
export type PaymentIntentResponse = PaymentIntentResult;
export type CodCollectionStatus = CodCollectionRecord;

function getHeaders(authToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (authToken) {
    headers["Authorization"] = `Bearer ${authToken}`;
  }
  return headers;
}

export async function createProviderPaymentIntent(
  payload: {
    provider: ClientPaymentProvider;
    orderId: string;
    amount: number;
    currency?: string;
    metadata?: Record<string, string>;
  },
  authToken?: string,
): Promise<PaymentIntentResponse> {
  const res = await fetchWithTimeout(`${PAYMENTS_BASE}/providers/intent`, {
    method: "POST",
    headers: getHeaders(authToken),
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      (err as { message?: string }).message ||
        "Failed to initialize payment intent",
    );
  }
  return res.json();
}

export async function fetchClientCodOrderStatus(
  orderId: string,
  authToken?: string,
): Promise<CodCollectionStatus | null> {
  const res = await fetchWithTimeout(
    `${PAYMENTS_BASE}/cod/${encodeURIComponent(orderId)}`,
    {
      headers: getHeaders(authToken),
      cache: "no-store",
    },
  );
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error("Failed to fetch COD order status");
  }
  const data = (await res.json()) as { record?: CodCollectionStatus };
  return data.record ?? null;
}
