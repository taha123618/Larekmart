/**
 * seller.service.ts — Client service for merchant storefronts & seller operations via API Gateway (:8090).
 */

import { fetchWithTimeout } from "@/lib/fetch-with-timeout";
import type {
  CreateSellerInput,
  SellerStore,
  SellerPolicy,
  SellerStatus,
  StorefrontStatus,
} from "@repo/types";
import { getApiGatewayUrl } from "./gateway.service";

const SELLERS_BASE = `${getApiGatewayUrl()}/api/v1/sellers`;
const STOREFRONTS_BASE = `${getApiGatewayUrl()}/api/v1/storefronts`;

export interface PublicStorefrontResponse {
  store: {
    id: string;
    sellerId: string;
    name: string;
    slug: string;
    headline?: string | null;
    description?: string | null;
    logoMediaId?: string | null;
    bannerMediaId?: string | null;
    vacationMode?: boolean;
    vacationMessage?: string | null;
    status: StorefrontStatus;
  };
  policies: Array<{
    id: string;
    policyType: string;
    title: string;
    content: string;
    version: number;
  }>;
  seller: {
    id: string;
    primaryCurrency: string;
    status: SellerStatus;
    onboardedAt?: string | null;
  };
}

export interface ClientSeller {
  id: string;
  vendorId: string;
  primaryUserId?: string;
  ownerUserId?: string;
  status: SellerStatus;
  primaryCurrency?: string;
  onboardedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
  store?: SellerStore | null;
  policies?: SellerPolicy[];
}

function getHeaders(authToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (authToken) {
    headers["Authorization"] = `Bearer ${authToken}`;
  }
  return headers;
}

/**
 * Public discovery endpoint: Fetch public storefront profile by slug
 */
export async function fetchStorefront(
  slug: string,
): Promise<PublicStorefrontResponse | null> {
  try {
    const res = await fetchWithTimeout(
      `${STOREFRONTS_BASE}/${encodeURIComponent(slug)}`,
      {
        headers: { "Content-Type": "application/json" },
        next: { revalidate: 60 },
      },
    );

    if (res.status === 404) {
      return null;
    }

    if (!res.ok) {
      throw new Error(`Failed to fetch storefront (HTTP ${res.status})`);
    }

    const data = await res.json();
    return data;
  } catch (err) {
    console.warn(`fetchStorefront for slug '${slug}' error:`, err);
    return null;
  }
}

/**
 * Register a new seller storefront account
 */
export async function createSeller(
  input: CreateSellerInput,
  authToken?: string,
): Promise<ClientSeller> {
  const res = await fetchWithTimeout(SELLERS_BASE, {
    method: "POST",
    headers: getHeaders(authToken),
    body: JSON.stringify(input),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.message || `Failed to create seller (HTTP ${res.status})`,
    );
  }
  const data = await res.json();
  return data.seller;
}

/**
 * Retrieve the current authenticated user's seller account
 */
export async function getMySeller(
  authToken?: string,
): Promise<ClientSeller | null> {
  try {
    const res = await fetchWithTimeout(`${SELLERS_BASE}/me`, {
      headers: getHeaders(authToken),
      cache: "no-store",
    });

    if (res.status === 404) {
      return null;
    }

    if (!res.ok) {
      throw new Error(`Failed to fetch seller (HTTP ${res.status})`);
    }

    const data = await res.json();
    if (Array.isArray(data)) {
      if (data.length === 0) return null;
      const first = data[0];
      return {
        id: first.id,
        vendorId: first.vendorId,
        primaryUserId: first.primaryUserId,
        status: first.status,
        createdAt: first.createdAt,
        store: first.storeName
          ? {
              id: first.id,
              sellerId: first.id,
              name: first.storeName,
              slug: first.slug,
              status: first.vacationMode ? "VACATION" : "ACTIVE",
              vacationMode: Boolean(first.vacationMode),
              createdAt: first.createdAt
                ? String(first.createdAt)
                : new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            }
          : null,
      };
    }
    return data.seller || data || null;
  } catch (err) {
    console.warn("getMySeller error:", err);
    return null;
  }
}

/**
 * Update seller store branding, description, or vacation mode
 */
export async function updateSellerStore(
  sellerId: string,
  storeData: Partial<SellerStore>,
  authToken?: string,
): Promise<SellerStore> {
  const res = await fetchWithTimeout(`${SELLERS_BASE}/${sellerId}/storefront`, {
    method: "PATCH",
    headers: getHeaders(authToken),
    body: JSON.stringify(storeData),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.message || `Failed to update store (HTTP ${res.status})`,
    );
  }
  const data = await res.json();
  return data.store || data;
}

export interface ClientSystemSettings {
  id: string;
  isSellerEnabled: boolean;
  isSellerRegistrationOpen: boolean;
  isStorefrontsActive: boolean;
  maintenanceMessage?: string | null;
  updatedAt: string;
  updatedBy?: string | null;
}

/**
 * Public discovery endpoint: Fetch platform-wide marketplace system settings
 */
export async function fetchSystemSettings(): Promise<ClientSystemSettings> {
  try {
    const res = await fetchWithTimeout(
      `${getApiGatewayUrl()}/api/v1/system-settings`,
      {
        headers: { "Content-Type": "application/json" },
        next: { revalidate: 30 },
      },
    );
    if (!res.ok) {
      return {
        id: "marketplace",
        isSellerEnabled: true,
        isSellerRegistrationOpen: true,
        isStorefrontsActive: true,
        maintenanceMessage:
          "Marketplace seller operations are temporarily paused for routine maintenance.",
        updatedAt: new Date().toISOString(),
      };
    }
    return res.json();
  } catch (err) {
    console.warn("fetchSystemSettings error:", err);
    return {
      id: "marketplace",
      isSellerEnabled: true,
      isSellerRegistrationOpen: true,
      isStorefrontsActive: true,
      maintenanceMessage:
        "Marketplace seller operations are temporarily paused for routine maintenance.",
      updatedAt: new Date().toISOString(),
    };
  }
}
