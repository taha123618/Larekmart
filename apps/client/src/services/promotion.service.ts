/**
 * promotion.service.ts — Storefront client for promotion-service (:8016) via API Gateway (:8090).
 */

import { fetchWithTimeout } from "@/lib/fetch-with-timeout";
import type {
  Promotion,
  PromotionQuoteInput,
  PromotionQuoteResponse,
  ValidateCouponInput,
  ValidateCouponResponse,
  CreateReservationInput,
  PromotionReservation,
} from "@repo/types";
import { getOrCreateGuestToken } from "./cart.service";
import { getApiGatewayUrl } from "./gateway.service";

const BASE = `${getApiGatewayUrl()}/api/v1/promotions`;

function getHeaders(authToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-guest-token": getOrCreateGuestToken(),
  };

  if (authToken) {
    headers["Authorization"] = `Bearer ${authToken}`;
  }

  return headers;
}

/**
 * Fetch all currently active campaigns and promotions.
 */
export async function fetchActivePromotions(): Promise<Promotion[]> {
  try {
    const res = await fetchWithTimeout(`${BASE}/active`, {
      headers: getHeaders(),
      next: { revalidate: 60 },
    });

    if (!res.ok) {
      throw new Error(`Failed to fetch active promotions (HTTP ${res.status})`);
    }

    const data = await res.json();
    return data.data ?? data.promotions ?? [];
  } catch (err) {
    console.warn("fetchActivePromotions error:", err);
    return [];
  }
}

/**
 * Evaluate promotions and coupons for the current shopping cart.
 */
export async function getPromotionQuote(
  input: PromotionQuoteInput,
  authToken?: string,
): Promise<PromotionQuoteResponse> {
  const res = await fetchWithTimeout(`${BASE}/quote`, {
    method: "POST",
    headers: getHeaders(authToken),
    body: JSON.stringify(input),
    cache: "no-store",
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.message ||
        `Failed to calculate promotion quote (HTTP ${res.status})`,
    );
  }

  const data = await res.json();
  return (data.data || data) as PromotionQuoteResponse;
}

/**
 * Validate a single coupon code with cart items.
 */
export async function validateCouponCode(
  input: ValidateCouponInput,
  authToken?: string,
): Promise<ValidateCouponResponse> {
  const res = await fetchWithTimeout(`${BASE}/validate`, {
    method: "POST",
    headers: getHeaders(authToken),
    body: JSON.stringify(input),
    cache: "no-store",
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.message || `Failed to validate coupon (HTTP ${res.status})`,
    );
  }

  return res.json();
}

/**
 * Reserve a promotion and hold budget during checkout.
 * Enforces distributed idempotency to prevent duplicate budget reservations on retry.
 */
export async function reservePromotion(
  input: CreateReservationInput,
  authToken?: string,
  idempotencyKey?: string,
): Promise<PromotionReservation> {
  const headers = getHeaders(authToken);
  headers["Idempotency-Key"] =
    idempotencyKey ||
    (typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `promo_res_${Date.now()}`);

  const res = await fetchWithTimeout(`${BASE}/reservations`, {
    method: "POST",
    headers,
    body: JSON.stringify(input),
    cache: "no-store",
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.message || `Failed to reserve promotion (HTTP ${res.status})`,
    );
  }

  const data = await res.json();
  return data.data || data.reservation;
}

/**
 * Release a promotion reservation on checkout failure or cancellation.
 */
export async function releasePromotionReservation(
  reservationId: string,
  reason?: string,
  authToken?: string,
): Promise<void> {
  const res = await fetchWithTimeout(
    `${BASE}/reservations/${encodeURIComponent(reservationId)}/release`,
    {
      method: "POST",
      headers: getHeaders(authToken),
      body: JSON.stringify({ reason }),
      cache: "no-store",
    },
  );

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    console.warn(
      `Failed to release promotion reservation: ${errorData.message || res.statusText}`,
    );
  }
}
