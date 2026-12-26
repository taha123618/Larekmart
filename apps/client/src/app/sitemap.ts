import type { MetadataRoute } from "next";
import { getApiGatewayUrl } from "@/services/gateway.service";
import { getSiteUrl } from "@/lib/site-config";

// Regenerate the sitemap at most once per hour.
export const revalidate = 3600;

const STATIC_ROUTES: Array<{
  path: string;
  changeFrequency: MetadataRoute.Sitemap[number]["changeFrequency"];
  priority: number;
}> = [
  { path: "/", changeFrequency: "daily", priority: 1 },
  { path: "/products", changeFrequency: "daily", priority: 0.9 },
  { path: "/become-a-seller", changeFrequency: "monthly", priority: 0.6 },
  { path: "/support", changeFrequency: "monthly", priority: 0.4 },
];

type SitemapProduct = {
  id: number | string;
  slug?: string | null;
  updatedAt?: string | null;
  createdAt?: string | null;
};

async function fetchSitemapProducts(): Promise<SitemapProduct[]> {
  try {
    const gatewayUrl = getApiGatewayUrl();
    const res = await fetch(`${gatewayUrl}/api/v1/products?limit=100`, {
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const items = Array.isArray(data) ? data : data?.products;
    return Array.isArray(items) ? (items as SitemapProduct[]) : [];
  } catch {
    return [];
  }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const siteUrl = getSiteUrl();
  const now = new Date();

  const staticEntries: MetadataRoute.Sitemap = STATIC_ROUTES.map((route) => ({
    url: `${siteUrl}${route.path}`,
    lastModified: now,
    changeFrequency: route.changeFrequency,
    priority: route.priority,
  }));

  const products = await fetchSitemapProducts();
  const productEntries: MetadataRoute.Sitemap = products
    .filter((product) => product?.id !== undefined && product?.id !== null)
    .map((product) => {
      const lastModified = product.updatedAt || product.createdAt;
      return {
        url: `${siteUrl}/products/${encodeURIComponent(String(product.id))}`,
        lastModified: lastModified ? new Date(lastModified) : now,
        changeFrequency: "weekly" as const,
        priority: 0.8,
      };
    });

  return [...staticEntries, ...productEntries];
}
