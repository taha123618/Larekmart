---
name: security
description: Use when touching authentication, authorization, route guards, secrets/environment variables, Stripe webhooks, or any user-supplied input entering a service or database.
---

# Security Standards & Guidelines

This document specifies the mandatory cybersecurity standards and implementation patterns across all Larekmart frontends, microservices, and shared packages.

---

## 1. Authentication & Authorization (Clerk & RBAC)

- **Authentication is delegated to Clerk**: Never hand-roll authentication.
- **Roles in Clerk Claims**: `sessionClaims.metadata.role` is `"user" | "seller" | "admin"` (typed as `CustomJwtSessionClaims` in `@repo/types`).
- **Backend Guards (by framework)**:
  - **Express**: Use `shouldBeUser`, `shouldBeAdmin`, or `shouldBeSellerOrAdmin` (e.g. `apps/product-service`).
  - **Fastify**: Use `preHandler: shouldBeUser | shouldBeAdmin`, or `requireSellerStaffOrAdmin` (`apps/seller-service`).
  - **Hono**: Use `createMiddleware` in `apps/payment-service/src/middleware` or `apps/inventory-service`.
  - **Koa**: Use `requireAdminOrInternal` in `apps/shipping-service/src/middleware/auth.middleware.ts`.
- **Status Codes**: Return `401 Unauthorized` for missing/invalid tokens, and `403 Forbidden` for authenticated requests lacking necessary privileges.
- **Admin Privilege Escalation Protection**:
  - The `/api/claim-admin` endpoint in `apps/admin` is fail-closed: disabled unless `ALLOW_ADMIN_CLAIM === "true"` AND `ADMIN_REGISTRATION_SECRET` is set. Do not reintroduce NODE_ENV-based gating — a missing env var must never enable self-promotion.
  - When enabled, every request requires the `x-admin-claim-secret` header, compared in constant time against `ADMIN_REGISTRATION_SECRET`.
  - Admin UI route middleware (`apps/admin/src/middleware.ts`) strictly requires `sessionClaims?.metadata?.role === "admin"`.
- **Super Admin Governance & Delegated Administration**:
  - Global platform controls (`PATCH /api/v1/admin/system-settings` for `isSellerEnabled`) and delegation management (`POST/DELETE /api/v1/admin/delegations`) are strictly restricted to Super Administrators (`role === "super_admin"` or `claims.isSuperAdmin === true`).
  - Manage Admins can be granted the `manage_sellers` delegation scope in `admin_delegations`. When present, `api-gateway` injects `x-user-can-manage-sellers: true` downstream, authorizing them to review vendors and update seller statuses without granting global Super Admin privileges.
- **Onboarding Rate Limiting (SEC-05)**:
  - Seller and vendor onboarding endpoints (`/api/v1/sellers/*`, `/api/v1/vendors/*`, `/onboarding`) enforce an explicit `ONBOARDING` rate limiting policy (10 requests per minute) in `api-gateway` to prevent credential stuffing, automated merchant dossier spam, and KYB flood attacks.
- **Internal Service Verification & API Gateway Perimeter**:
  - Direct HTTP calls between microservices are prohibited for business flows (use Kafka).
  - All public traffic enters through the centralized API Gateway (`apps/api-gateway`). The Gateway unconditionally strips client-supplied internal headers (`x-user-id`, `x-user-role`, `x-internal-secret`, `x-user-is-seller`, `x-user-is-super-admin`, `x-user-can-manage-sellers`) _prior_ to injecting upstream headers to prevent identity spoofing and header injection.
  - The Gateway injects verified Clerk claims downstream (`x-user-id`, `x-user-role`, `x-user-is-seller`, `x-user-is-super-admin`, `x-user-can-manage-sellers`) along with `x-internal-secret`.
  - Downstream services verify `x-internal-secret` against `INTERNAL_SERVICE_SECRET` using constant-time SHA-256 digest comparison (`safeTimingCompare` via `crypto.timingSafeEqual`).
  - **Decoupling Gateway Authenticity from User Authorization**: An internal service secret validates that the request originated from the trusted API Gateway; it **must never** automatically grant administrative permissions to a regular user. Administrative routes must verify `role === "admin"`, `role === "super_admin"`, or `isSuperAdmin`.
  - **Fail-Closed Direct JWT Verification**: Services accepting direct Bearer tokens (shipping, returns, notification WebSockets) must verify Clerk's **RS256** signature against `CLERK_JWT_KEY` (PEM public key/certificate) and enforce `exp` (and `nbf` when present). Decoding a base64url payload without verifying the signature is strictly forbidden and must fail closed (HTTP 401/403) when keys are missing or invalid.
  - **Never use `CLERK_SECRET_KEY` as an HMAC key.** Clerk session tokens are RS256, not HS256, signed with that secret. Symmetric verification is only permitted through an explicit `CLERK_JWT_HMAC_KEY` fixture for tests/local harnesses — never a production default.
  - **Go services**: `analytic-service` and `notification-service` must use the shared `verifyClerkToken` pattern (RS256 + `exp`/`nbf`), reject non-RS256 `alg`, and fail closed when `CLERK_JWT_KEY` is absent. Identity from `X-User-ID`/`?user_id=` is local-dev only and requires an explicit `*_DEV_AUTH_BYPASS=true` flag.
  - **Python services**: `recommendation-service` must not decode unverified JWTs or HMAC with the Clerk secret. Identity arrives via verified gateway headers; local `X-User-ID` bypass requires `RECOMMENDATION_DEV_AUTH_BYPASS=true` and a non-production `APP_ENV`.
  - **Production Deployment Integrity & Remediation (SEC-15 – SEC-18)**:
  - Refer to [docs/plans/security-audit-and-remediation-report.md](../../../docs/plans/security-audit-and-remediation-report.md) for the complete audit remediation specifications.
  - **SEC-15 (Admin Privilege Decoupling)**: Microservice endpoints verifying `x-internal-secret` must never elevate a regular proxied user (`x-user-role !== "admin"`) to admin status. Gateway transport secrets authenticate the hop, not the user.
  - **SEC-16 (Pre-hashed Constant-Time Comparison)**: Always pre-hash incoming secret strings with SHA-256 before `crypto.timingSafeEqual(Buffer.from(sha256(expected)), Buffer.from(sha256(incoming)))` to prevent early length-mismatch leakage and buffer allocation errors.
  - **SEC-17 (Fail-Closed Startup Environment Guards)**: Services fail startup in production if `INTERNAL_SERVICE_SECRET` or `CLERK_JWT_KEY` are using placeholder/development values.
  - **SEC-18 (CORS & Strict Defensive Headers)**: CORS dynamically reflects verified allowlisted origins from `CORS_ORIGIN`, `CLIENT_URL`, `ADMIN_URL`, and `SELLER_URL` via `resolveCorsOrigins`. Wildcards (`*`) with credentials are strictly forbidden.
  - **SEC-28 (Seller Protected Field Mutation Guard)**: In `seller-service`, non-admin callers cannot mutate lifecycle columns (`status`, `primaryUserId`) via `PATCH /api/v1/sellers/:id` or storefront endpoints. Any attempt rejects with `403 FORBIDDEN_ADMIN_FIELD`. Storefront activation is blocked if the parent seller account is `SUSPENDED`.
  - **SEC-29 (Staff Administration Privilege Escalation Prevention)**: In `seller-service`, staff creation, role modification, and deletion are gated behind `requireStaffManagementPermission` (`primaryUserId === req.userId`, admin, or manager with `manage_staff`). Non-owners cannot assign `role: "OWNER"`.
  - **SEC-30 (Vendor Guard Perimeter Authenticity)**: In `vendor-service`, `VendorMemberGuard` verifies `isInternalService(request)` before trusting `role === "admin"`. `VendorsController` enforces `@UseGuards(AuthGuard)` at class level.
  - **SEC-31 (Socket.IO Handshake Cryptographic Verification)**: Across `chat-service` and `support-service`, WebSocket connections must cryptographically verify Clerk Bearer tokens (`verifySocketJwtToken`) with clock skew checks (`exp`, `nbf`). In production, unverified client-supplied `auth.userId` or `auth.role` properties are strictly rejected.
  - **SEC-32 (Nuxt 3 SSR Session Cryptographic Verification)**: In `apps/seller/app/server/api/auth/session.get.ts`, server-side session extraction validates Clerk RS256/HS256 signatures with clock tolerance and fails closed in production, eliminating forged base64 token spoofing.
- Production deployments must fail startup if `INTERNAL_SERVICE_SECRET` equals the development placeholder. `validateInternalServiceSecret` rejects placeholder/change-me/example/dummy values.
  - **Gateway rate limiting**: key on verified `authUserId`, then a SHA-256 hash of the bearer token, then the trusted client IP. Never trust a client-supplied `x-user-id`/`X-Forwarded-For` directly. Set `TRUST_PROXY` to the real hop count (`false` when directly exposed, `1` behind a trusted ingress).

---

## 2. Broken Object-Level Authorization (IDOR Prevention)

- **Mandatory Ownership Checks**:
  - Never allow a user to read, update, or delete resources belonging to another user simply by specifying an ID.
  - In `order-service`, `GET /orders/:id` verifies:
    ```typescript
    if (order.userId !== request.userId && request.userRole !== "admin") {
      return reply
        .status(403)
        .send({ message: "Forbidden: You do not have access to this order" });
    }
    ```
  - In `cart-service`, operations must strictly bind to the authenticated `userId` from the verified session or an unguessable guest session UUID.
  - In `seller-service`, operations on `/api/v1/sellers/:sellerId` strictly verify that the caller is the seller primary user, an authorized staff member with required granular permissions, or an admin.
  - In `payout-service`, seller endpoints (`/api/v1/sellers/me/balance`, `/api/v1/sellers/me/payouts`, `/api/v1/sellers/me/statements`) strictly scope disbursements and ledger balances to the caller's verified `sellerId`.
  - In `product-service` (SEC-02), marketplace products carry an indexed `sellerId` column. On creation (`POST /products`), `sellerId` is stamped with `req.userId`. On update (`PUT /products/:id`) and deletion (`DELETE /products/:id`), ownership is strictly enforced: `product.sellerId === req.userId` (or admin). Non-owner sellers are rejected with `403 Forbidden`.
  - In query lookups across user-facing endpoints (orders, carts, wishlists, reviews, returns, profiles), queries must scope by `userId` (SEC-01) rather than accepting unverified user identifiers from query parameters.
  - Administrative endpoints (e.g. `GET /admin/stats`, `GET /admin/recent` in `cart-service`, `GET /api/v1/admin/sellers` in `seller-service`, `GET /api/v1/admin/commissions/reports` in `commission-service`, `GET /api/v1/admin/payouts` in `payout-service`) must be gated with `requireAdmin`.

### Double-Entry Accounting & Financial Security (`payout-service` & `commission-service`)

- **Append-Only Double-Entry Journal**: Balances are calculated dynamically from `ledger_entries` (`SUM(credits) - SUM(debits)`). A mutable column is never treated as the authoritative financial source of truth.
- **Zero-Sum Ledger Balance Invariant**: Every posted financial transaction strictly enforces `SUM(debit) == SUM(credit)` zero-sum across accounts within serializable database transactions.
- **Provider Authoritative Confirmation**: Payout records remain in `PROCESSING` until confirmed via provider callback or reconciliation batch.
- **Rule Version Auditing**: `commission-service` stamps immutable `commission_rule_versions` so subsequent commission adjustments never retroactively corrupt settled order payouts.

---

## 3. SQL Injection Prevention & Database Security

- **Parameterized Queries Everywhere**:
  - Never concatenate user-supplied input into raw SQL queries or strings.
  - In `apps/analytic-service`, dynamic ranges in Go `pgxpool.Pool` queries are strictly parameterized:
    ```sql
    -- SECURE
    SELECT ... WHERE date >= CURRENT_DATE - ($1 * INTERVAL '1 day')
    ```
  - Always validate, parse, and clamp numeric parameters (e.g., `daysInt := min(max(1, days), 365)`).
- **ORM / Query Builder Safety**:
  - Use Prisma and Mongoose typed client methods (`findUnique`, `update`, `create`).
  - Do not use raw `$where` clauses in Mongoose or unparameterized `$queryRawUnsafe` in Prisma.

---

## 4. Cryptography & Timing-Safe Verification

- **Carrier & Webhook Verification**:
  - Webhook signatures (e.g., shipping carrier tracking updates) MUST be validated using constant-time comparison to prevent timing attacks:

    ```typescript
    import crypto from "node:crypto";

    const expectedBuf = Buffer.from(expectedSignature, "utf8");
    const incomingBuf = Buffer.from(incomingSignature, "utf8");
    if (
      expectedBuf.length !== incomingBuf.length ||
      !crypto.timingSafeEqual(expectedBuf, incomingBuf)
    ) {
      throw new Error("Invalid signature");
    }
    ```

- **Stripe Webhooks**:
  - Always verify signatures using `stripe.webhooks.constructEvent(rawBody, signature, webhookSecret)` in `payment-service`.
  - Pass the raw request buffer/text, never pre-parsed JSON.

---

## 5. File Uploads & Malware Protection

- **Validation at Client & Server Boundaries (`media-service`)**:
  - **Presigned Upload Architecture**: Clients upload directly to S3/MinIO via presigned PUT URLs with short TTLs. Binary payloads never buffer on application servers.
  - **Magic-Byte Signature Inspection**: Verify file contents using actual magic bytes (`MAGIC_BYTES` for JPEG, PNG, WebP, AVIF, PDF) before finalizing uploads to prevent MIME-confusion attacks.
  - **Path Traversal Sanitization**: `sanitizeFilename` strips directory traversal sequences (`../`), null bytes, and shell metacharacters. Object keys use deterministic server-generated UUID paths.
  - **Category-Based Size Limits**: Enforce strict caps by category (`avatar`, `product-image`, `seller-document`).
  - **Quarantine Workflow**: Invalid or failed files are quarantined (`QUARANTINED` status) and trigger audit events.

---

## 6. CORS & Security Headers

- **Strict CORS Origin Allowlist**:
  - **NEVER** use `origin: true` or `origin: "*"` when `credentials: true` is enabled.
  - Always validate the incoming `Origin` against configured frontends (`CORS_ORIGIN`, `CLIENT_URL`, `ADMIN_URL`). The shared helper `resolveCorsOrigins` in `@repo/types` centralizes this; use it for Fastify/Hono CORS callbacks rather than hardcoding wildcards:

    ```typescript
    import { resolveCorsOrigins } from "@repo/types";

    const allowedOrigins = resolveCorsOrigins(
      process.env.CORS_ORIGIN ||
        `${process.env.CLIENT_URL || "http://localhost:3002"},${process.env.ADMIN_URL || "http://localhost:3003"}`,
    );
    ```

- **HTTP Security Headers**:
  - Ensure all Next.js applications and API services emit standard security headers:
    - `X-Content-Type-Options: nosniff`
    - `X-Frame-Options: DENY`
    - `X-XSS-Protection: 1; mode=block`
    - `Referrer-Policy: strict-origin-when-cross-origin`
    - `Strict-Transport-Security: max-age=31536000; includeSubDomains`

---

## 7. Secrets & Environment Configuration

- Only `.env.example` files are committed. Real `.env*` files are strictly gitignored.
- Never commit secrets, API keys, or private certificates.
- `NEXT_PUBLIC_*` variables are exposed to client-side bundles; never place backend secrets in public env variables.
- Secrets must be loaded via `process.env` or centralized secret managers in staging/production.
- `infrastructure/kubernetes/base/secrets/secret-templates.yaml` is an **External Secrets
  template, not a deployable secret**. Values are `__REQUIRED_EXTERNAL_SECRET__`; the real
  Secret is projected by the external-secrets operator. Never replace the placeholders with
  working defaults.
- Production `NODE_ENV`/`APP_ENV` must be set explicitly (`production`) so startup
  validation and dev-bypass gates actually engage. Setting only one of them is not enough
  for Go services that check both.
- Keep local `.env` files append-only when syncing new keys from `.env.example`; never print, log, or overwrite existing secret values.
- Cell/region routing tables (`CELL_ROUTING_TABLE_PATH`, `REGION_ROUTING_TABLE_PATH`) are gateway-trusted config mounted read-only; client-supplied `x-cell-id` and `x-region` headers are stripped and replaced only with gateway-resolved values. Multi-region data ownership and failover tables are authoritative in `docs/MULTI-REGION-DR.md`.

---

## 8. Dynamic Application Security Testing (DAST) & Continuous Scanning

To defend against automated and manual exploitation, all perimeter and internal API routes are verified through automated Dynamic Application Security Testing (`pnpm test:dast`):

```bash
# Execute DAST test suite against API Gateway perimeter
pnpm test:dast
```

### Verified OWASP API Security Top 10 Attack Vectors

1. **Broken Object-Level Authorization (BOLA / IDOR)**: Validates that callers cannot access or mutate resources belonging to other tenants/users.
2. **Broken Authentication (Forged & Expired Tokens)**: Injects forged JWTs, manipulated HMAC signatures, and expired tokens; verifies `401 Unauthorized`.
3. **Broken Object Property Level Authorization (Mass Assignment)**: Injects forbidden administrative fields (`role: "admin"`, `isVerified: true`, `status: "APPROVED"`); verifies input sanitization and rejection.
4. **Unrestricted Resource Consumption (DoS Prevention)**: Sends 6MB oversized payloads; verifies that Fastify's 5MB body limit rejects the request with `413 Payload Too Large`.
5. **Broken Function-Level Authorization (Privilege Escalation)**: Regular user bearer tokens attempting administrative paths (`/api/v1/admin/*`) are strictly rejected with `403 Forbidden`.
6. **Unrestricted Access to Sensitive Business Flows**: Feature flag manipulation and canary routing overrides require admin privileges.
7. **Server-Side Request Forgery (SSRF)**: Injects internal metadata IP addresses (`169.254.169.254`, `localhost`, `127.0.0.1`); verifies that webhooks and external HTTP clients reject loopback/link-local destinations.
8. **Security Misconfiguration & Header Defense**: Confirms that every response contains standard defensive headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Strict-Transport-Security`).

---

## 9. Senior Cybersecurity Engineer Standards & Definition of Done

Before merging any code changes or releasing new features, verify that:

- [ ] **100% Parameterized Database Queries**: No unparameterized SQL or raw database string concatenations exist across Prisma, Mongoose, or raw drivers.
- [ ] **Ownership Verification (BOLA/IDOR)**: Routes modifying or reading sensitive data check `userId` ownership or `admin` role.
- [ ] **Zero-Trust Perimeter Sanitization**: API Gateway strips all client-supplied identity headers (`x-user-id`, `x-user-role`, `x-internal-secret`).
- [ ] **Cryptographic Verification**: Direct Bearer tokens are RS256-verified (`CLERK_JWT_KEY`) with `exp`/`nbf` clock tolerance. Clerk secret key is NEVER used as an HMAC key.
- [ ] **Constant-Time Secret Comparison**: Internal service secrets and webhook signatures are compared using `crypto.timingSafeEqual` with pre-hashed SHA-256 buffers.
- [ ] **Privilege Decoupling**: Gateway transport secrets never elevate proxied end-users to administrative roles.
- [ ] **Strict File Upload & Malware Defense**: Direct S3 presigned PUT URLs, magic-byte inspection (`file-type`), size limits, random UUID filenames, and quarantine workflow.
- [ ] **Abuse & Rate Limiting**: New public routes have appropriate rate limiting and input validation schemas. Rate-limit keys never depend on client-supplied identity/forwarding headers.
- [ ] **Strict CORS & Security Headers**: CORS policies use strict allowlists without wildcard origins when cookies/auth headers are present. Standard security headers are emitted on all HTTP responses.
- [ ] **Secrets Hygiene**: No secrets, credentials, or `.env` files are committed. Production secrets are loaded from secret stores (External Secrets Operator).
- [ ] **Security Testing**: `pnpm test:dast` passes 100% of attack categories, and monorepo security tests pass cleanly.
- [ ] **Zero-Trust Socket & Auth Rules (Wave-2 Audit Checkpoints — see `docs/CODEBASE-CONTEXT-INDEX.md`)**:
  - Never grant admin/internal WebSocket room privileges (`ticket:<id>:internal`) from gateway transport header `x-internal-secret` — gate strictly on verified `isAdmin` (`apps/support-service/src/realtime/realtime.service.ts:267`).
  - Never mint local HS256 JWTs without password verification or with hardcoded fallback secrets (`apps/seller-service/src/routes/seller.routes.ts:193-200`), and never trust unverified base64 JWT cookies in frontend route middleware (`apps/seller/app/middleware/seller-access.ts:34-48`).
  - Never pass raw `req.body` directly to Prisma `.update()` (`apps/product-service/src/controllers/product.controller.ts:113-142`) or fall back to client-supplied `item.price`/`exchangeRate` on Stripe error (`apps/payment-service/src/routes/session.route.ts:82-91`).
  - Never broadcast user-private shipment GPS/tracking PII via `BroadcastAll` (`apps/notification-service/internal/consumers/domain_events.go:230-252`).
  - Never bake plaintext DB credentials into container images (`docker/pgbouncer/userlist.txt`) or bypass CI security gates with `continue-on-error: true` / `exit-code: "0"`.
