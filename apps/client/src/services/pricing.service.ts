/**
 * pricing.service.ts — Storefront client for pricing-service (:8019) via API Gateway (:8090).
 */

import { fetchWithTimeout } from "@/lib/fetch-with-timeout";
import type {
  PriceRule,
  PriceQuote,
  PriceQuoteRequest,
  BulkPriceQuoteRequest,
  CurrencyRate,
} from "@repo/types";
import { getApiGatewayUrl, buildSafeUrl } from "./gateway.service";

const BASE = `${getApiGatewayUrl()}/api/v1/prices`;

function getHeaders(
  authToken?: string,
  idempotencyKey?: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (authToken) {
    headers["Authorization"] = `Bearer ${authToken}`;
  }
  if (idempotencyKey) {
    headers["Idempotency-Key"] = idempotencyKey;
  }
  return headers;
}

export interface ProductPricingDetails {
  productId: string;
  priceListId: string;
  priceListCode: string;
  basePrice: number;
  originalBasePrice: number;
  originalCurrency: string;
  currency: string;
  exchangeRate: number;
  compareAtPrice: number | null;
  variants: Array<{
    variantId: string;
    price: number;
    currency: string;
    compareAtPrice: number | null;
    sku?: string | null;
  }>;
  rules: PriceRule[];
}

/**
 * Fetch active product base price, variant prices, and volume discount rules with currency conversion
 */
export async function fetchProductPrice(
  productId: string,
  currency = "USD",
  priceListCode?: string,
): Promise<ProductPricingDetails | null> {
  try {
    const url = buildSafeUrl(`${BASE}/products/${productId}`);
    url.searchParams.set("currency", currency);
    if (priceListCode) {
      url.searchParams.set("priceListCode", priceListCode);
    }

    const res = await fetchWithTimeout(url.toString(), {
      cache: "no-store",
    });

    if (!res.ok) {
      return null;
    }

    return await res.json();
  } catch (err) {
    console.warn(
      `[PricingService] Could not fetch pricing for product ${productId}:`,
      err,
    );
    return null;
  }
}

/**
 * Request an authoritative price quote with volume tiers & promotion deduction
 */
export async function fetchPriceQuote(
  input: PriceQuoteRequest,
  authToken?: string,
  idempotencyKey?: string,
): Promise<PriceQuote> {
  const res = await fetchWithTimeout(`${BASE}/quote`, {
    method: "POST",
    headers: getHeaders(authToken, idempotencyKey),
    body: JSON.stringify(input),
    cache: "no-store",
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.message ||
        `Failed to calculate price quote (HTTP ${res.status})`,
    );
  }

  return res.json();
}

/**
 * Request multiple price quotes in a batch
 */
export async function fetchBulkPriceQuote(
  input: BulkPriceQuoteRequest,
  authToken?: string,
  idempotencyKey?: string,
): Promise<PriceQuote[]> {
  const res = await fetchWithTimeout(`${BASE}/bulk-quote`, {
    method: "POST",
    headers: getHeaders(authToken, idempotencyKey),
    body: JSON.stringify(input),
    cache: "no-store",
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.message ||
        `Failed to calculate bulk price quotes (HTTP ${res.status})`,
    );
  }

  const data = await res.json();
  return data.quotes || [];
}

/**
 * Fetch active supported currency exchange rates
 */
export async function fetchCurrencyRates(): Promise<CurrencyRate[]> {
  try {
    const res = await fetchWithTimeout(`${BASE}/currencies`, {
      cache: "no-store",
    });

    if (!res.ok) {
      return [];
    }

    const data = await res.json();
    return data.rates || [];
  } catch (err) {
    console.warn(
      "[PricingService] Could not fetch currency exchange rates:",
      err,
    );
    return [];
  }
}
