/**
 * Central storefront site metadata shared by root layout, robots.ts and sitemap.ts.
 */

export const SITE_NAME = "Larekmart";
export const SITE_TITLE = "Larekmart — Modern Global Marketplace";
export const SITE_DESCRIPTION =
  "Shop millions of trending products with buyer protection, fast delivery, and secure payments.";
export const SITE_KEYWORDS = [
  "online marketplace",
  "ecommerce",
  "global shopping",
  "buyer protection",
  "fast delivery",
  "secure payments",
  "Larekmart",
];
export const SITE_OG_IMAGE = "/featured.png";

/**
 * Public origin of the storefront. Used for canonical URLs, Open Graph,
 * robots.txt and sitemap.xml. Configure via NEXT_PUBLIC_SITE_URL or SITE_URL.
 */
export const getSiteUrl = (): string =>
  (
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.SITE_URL ||
    "https://larekmart.com"
  ).replace(/\/+$/, "");
