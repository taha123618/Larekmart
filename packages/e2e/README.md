# @repo/e2e — Shared End-to-End Test Suite

This package provides browser-level automated end-to-end (E2E) testing for Larekmart across Chromium, Firefox, and WebKit using [Playwright](https://playwright.dev/).

## Structure

```text
packages/e2e/
├── src/
│   └── index.ts              # Exported test fixtures & assertions for apps
├── tests/
│   ├── ai-support-chat.spec.ts      # AI support widget streaming (quick suggestion & typed query)
│   ├── cart-persistence.spec.ts    # Guest cart preservation across reloads & sessions
│   ├── customer-checkout.spec.ts   # End-to-end checkout flow with Stripe test card
│   ├── product-search.spec.ts      # Product discovery, category filtering & navigation
│   ├── seller-order-view.spec.ts   # Seller dashboard authentication & order table
│   └── storefront-a11y-seo.spec.ts # SEO metadata, robots/sitemap, skip link & 404 page
├── playwright.config.ts      # Multi-project browser matrix & dev web server config
└── package.json              # Workspace package manifest
```

## Running Tests

From the monorepo root:

```bash
# Run all E2E tests
pnpm e2e

# Run tests via package filter
pnpm --filter @repo/e2e test

# Run tests in headed mode with UI
pnpm --filter @repo/e2e test:ui

# List all discovered tests
pnpm --filter @repo/e2e exec playwright test --list
```

## Environment Variables

See `.env.example` in this package for configuration options:

| Variable                  | Default                 | Purpose                                      |
| ------------------------- | ----------------------- | -------------------------------------------- |
| `PLAYWRIGHT_BASE_URL`     | `http://localhost:3002` | Customer Storefront target URL               |
| `ADMIN_BASE_URL`          | `http://localhost:3003` | Admin Dashboard base URL                     |
| `GATEWAY_BASE_URL`        | `http://localhost:8090` | API Gateway base URL                         |
| `E2E_SUPPORT_SERVICE_URL` | `http://localhost:8025` | Support service health probe for AI chat E2E |
| `SELLER_BASE_URL`         | `http://localhost:3004` | Seller dashboard base URL                    |
| `E2E_ADMIN_URL`           | `http://localhost:3003` | Admin Dashboard target URL                   |
| `E2E_SELLER_URL`          | `http://localhost:3004` | Seller & Merchant Dashboard target URL       |
| `SELLER_TEST_EMAIL`       | _(optional)_            | Test seller account email                    |
| `SELLER_TEST_PASSWORD`    | _(optional)_            | Test seller account password                 |

## Exported Utilities (`@repo/e2e`)

Consumer applications (`apps/client`, `apps/admin`, `apps/seller`) can import shared test helpers from `@repo/e2e`:

```typescript
import { fillStripePayment, assertCartCount, TEST_CONFIG } from "@repo/e2e";
```
