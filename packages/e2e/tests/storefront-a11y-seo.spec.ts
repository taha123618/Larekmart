import { test, expect } from "@playwright/test";

test.describe("Storefront SEO, Accessibility & Resilience", () => {
  test("home page exposes baseline metadata, landmarks, and skip link", async ({
    page,
  }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    // Document metadata
    await expect(page).toHaveTitle(/Larekmart/);
    await expect(page.locator("html")).toHaveAttribute("lang", /.+/);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      /.+/,
    );

    // Open Graph + Twitter cards + PWA manifest
    await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute(
      "content",
      "Larekmart",
    );
    await expect(page.locator('meta[property="og:type"]')).toHaveAttribute(
      "content",
      "website",
    );
    await expect(page.locator('meta[property="og:image"]')).toHaveCount(1);
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
      "content",
      "summary_large_image",
    );
    await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);

    // Landmarks and heading structure
    await expect(page.locator("main#main-content")).toBeVisible();
    await expect(page.locator("h1")).toHaveCount(1);

    // Skip link targets main content and becomes visible when focused
    const skipLink = page.locator('a[href="#main-content"]').first();
    await expect(skipLink).toHaveCount(1);
    await skipLink.focus();
    await expect(skipLink).toBeFocused();
    await expect(skipLink).toBeVisible();
  });

  test("robots.txt exposes crawler directives and sitemap URL", async ({
    request,
  }) => {
    const res = await request.get("/robots.txt");
    expect(res.status()).toBe(200);

    const body = await res.text();
    expect(body).toMatch(/user-agent:\s*\*/i);
    expect(body).toMatch(/disallow:\s*\/account/i);
    expect(body).toMatch(/disallow:\s*\/api\//i);
    expect(body).toMatch(/sitemap:\s*https?:\/\/.+\/sitemap\.xml/i);
    expect(body).toMatch(/host:\s*https?:\/\//i);
  });

  test("sitemap.xml lists core storefront routes", async ({ request }) => {
    const res = await request.get("/sitemap.xml");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"] ?? "").toMatch(/xml/i);

    const body = await res.text();
    expect(body).toContain("<urlset");
    expect(body).toMatch(/<loc>https?:\/\/[^<]+\/<\/loc>/);
    expect(body).toMatch(/<loc>https?:\/\/[^<]+\/products<\/loc>/);
    expect(body).toMatch(/<loc>https?:\/\/[^<]+\/become-a-seller<\/loc>/);
  });

  test("products catalog page exposes page-specific metadata and canonical", async ({
    page,
  }) => {
    await page.goto("/products");
    await page.waitForLoadState("domcontentloaded");

    await expect(page).toHaveTitle(/Browse Products \| Larekmart/);

    const canonical = page.locator('link[rel="canonical"]');
    await expect(canonical).toHaveAttribute("href", /\/products$/);

    await expect(page.locator("main#main-content")).toBeVisible();
    await expect(page.locator("h1")).toContainText(
      /Explore Marketplace Catalog|Collection|Search Results/,
    );
  });

  test("unknown route renders accessible not-found page", async ({ page }) => {
    const response = await page.goto("/this-route-does-not-exist-qa");
    expect(response?.status()).toBe(404);

    await expect(
      page.getByRole("heading", { name: /Page not found/i }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: /Back to Home/i }),
    ).toHaveAttribute("href", "/");
    await expect(
      page.getByRole("link", { name: /Browse Products/i }),
    ).toHaveAttribute("href", "/products");
  });
});
