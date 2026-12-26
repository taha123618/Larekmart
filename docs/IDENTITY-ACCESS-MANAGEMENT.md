# Identity and Access Management (IAM) Architecture

This document defines how human identities, service identities, and privileged access are
authenticated, authorized, and governed in Larekmart. It separates **controls implemented
in this repository** from **identity-provider configuration** (Clerk, GitHub, AWS) and
explicitly records gaps so they are not assumed.

- **Related:** [SECURITY.md](./SECURITY.md), [THREAT-MODEL.md](./THREAT-MODEL.md),
  [VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md](./VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md),
  [DEVSECOPS-RUNBOOKS.md](./DEVSECOPS-RUNBOOKS.md), [adr/0008-zero-trust-workload-identity.md](./adr/0008-zero-trust-workload-identity.md)

---

## 1. Identity Architecture

Larekmart does not run its own identity store or password database.

| Principal              | Authenticated by                                 | Credential                                   | Token/session verification                                              |
| ---------------------- | ------------------------------------------------ | -------------------------------------------- | ----------------------------------------------------------------------- |
| Customer (storefront)  | Clerk (OIDC/OAuth2, managed session)             | Clerk session JWT                            | API Gateway `getAuth()` (`apps/api-gateway/src/auth/token-verifier.ts`) |
| Seller / merchant      | Clerk + seller metadata / delegations            | Clerk session JWT with `seller` claims       | Gateway + `SellerGuard` in seller/payout services                       |
| Admin / Super Admin    | Clerk with `metadata.role` / `isSuperAdmin`      | Clerk session JWT                            | Gateway `requireAdmin`; service-level role checks                       |
| Delegated admin        | Clerk + `admin_delegations` in `seller-service`  | Clerk JWT + delegated scope claim/header     | `x-user-can-manage-sellers`, `manage_sellers` permission                |
| Internal M2M (gateway) | Shared gateway transport secret                  | `x-internal-secret` (constant-time compare)  | `@repo/types` safe timing compare in every service                      |
| Workload → cloud       | AWS IRSA (OIDC federation)                       | Short-lived STS token                        | EKS OIDC provider; ServiceAccount annotation                            |
| Workload → secrets     | EKS ServiceAccount → Vault Kubernetes auth / AWS | Short-lived Vault token / AWS session        | External Secrets Operator (`ClusterSecretStore`)                        |
| CI/CD → cloud/registry | GitHub Actions OIDC                              | Ephemeral OIDC token; keyless Cosign signing | `permissions:` pinning + OIDC trust                                     |

**JWT verification facts (implemented):**

- Standard path: `@clerk/fastify` `getAuth(request)` extracts the verified session and
  claims (`auth-middleware.ts`).
- Direct bearer-token verification in services that do not sit behind the gateway proxy
  (e.g. WebSockets, Python ML services, Go services) validates signatures against
  `CLERK_JWT_KEY` (RS256) and enforces `exp`/`nbf`; `CLERK_JWT_HMAC_KEY` (HS256) is a test
  fixture only and is never derived from the Clerk secret key (`docs/SECURITY.md § 1`).
- Local dev identity bypass flags (`ANALYTIC_DEV_AUTH_BYPASS`, `NOTIFICATION_DEV_AUTH_BYPASS`,
  `RECOMMENDATION_DEV_AUTH_BYPASS`, `FRAUD_DEV_AUTH_BYPASS`) are disabled in production.
- Production startup validators reject placeholder/missing `CLERK_SECRET_KEY` and
  `INTERNAL_SERVICE_SECRET` (`validateClerkSecretKey`, `validateInternalServiceSecret`).

---

## 2. Authentication Controls

### 2.1 Human authentication

| Control                        | Where it is enforced                             | Status                                                                                             |
| ------------------------------ | ------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Password storage & hashing     | Clerk (Larekmart stores no passwords)            | Delegated to Clerk                                                                                 |
| MFA / 2FA                      | Clerk dashboard account policy                   | **IdP configuration** — not enforceable in repo; required for admin/seller accounts (checklist §6) |
| SSO (SAML / OIDC federation)   | Clerk enterprise connections                     | **Available via IdP**, not configured in repo; evaluate for workforce/admin access                 |
| Passwordless / social login    | Clerk                                            | Supported by Clerk; enable per product policy                                                      |
| Session lifetime & JWT expiry  | Clerk session policy + verifiers enforcing `exp` | Enforced at verification time; configure short session lifetime in Clerk                           |
| Session revocation             | Clerk Admin API (incident runbook §8)            | Runbook step; tested in tabletop only                                                              |
| Account enumeration protection | Generic `401`/`403` messages in gateway          | Implemented (`authorization.ts`); DAST phase 8                                                     |
| MFA recovery / support flow    | Clerk + support-service verification             | Operational process — document in IdP runbook                                                      |

### 2.2 Service and workload authentication

- **Gateway transport secret** (`INTERNAL_SERVICE_SECRET`): proves a request transited the
  API Gateway. Compared via `crypto.timingSafeEqual` on SHA-256 digests (Node) and
  `crypto/subtle.ConstantTimeCompare` (Go). It is transport authentication and **never**
  grants administrative user authority (`docs/SECURITY.md § 3`, SEC-15).
- **Cloud identity:** pod-level AWS access uses IRSA ServiceAccounts
  (`infrastructure/kubernetes/base/rbac/service-accounts.yaml`) with least-privilege roles;
  `automountServiceAccountToken: false` is enforced by Kustomize patch and Kyverno.
- **Database credentials:** currently long-lived per-environment passwords stored in
  Vault/AWS Secrets Manager and synced by ESO. Dynamic, lease-based credentials
  (`database/creds/...`) are prepared as an opt-in rollout in
  [VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md](./VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md).
- **Service-to-service:** mTLS workload identity is proposed in
  [ADR 0008](./adr/0008-zero-trust-workload-identity.md) with an opt-in ambient pilot; it
  is not enforced by default. NetworkPolicies and constant-time secret checks are the
  current controls.
- **CI/CD:** GitHub Actions authenticates to GHCR/cloud via OIDC; Cosign signing is
  keyless (no long-lived signing keys). Workflows pin third-party Actions to commit SHAs.

---

## 3. Authorization Model (RBAC + ABAC)

### 3.1 Roles and route matrix

Role resolution order in the gateway (`token-verifier.ts`): `super_admin` > `admin` >
`seller` > `customer` (default).

| Route group                           | Anonymous | Customer | Seller | Admin / Super Admin | Internal M2M |
| ------------------------------------- | :-------: | :------: | :----: | :-----------------: | :----------: |
| `public.routes.ts`                    |    Yes    |   Yes    |  Yes   |         Yes         |      —       |
| `authenticated.routes.ts`             |    No     |   Yes    |  Yes   |         Yes         |      —       |
| `/api/v1/sellers/*/payouts`           |    No     |    No    |  Yes   |         Yes         |      —       |
| `admin.routes.ts` (`/api/v1/admin/*`) |    No     |    No    |   No   |         Yes         |      —       |
| `/api/v1/internal/*`                  |    No     |    No    |   No   |         No          | Yes (secret) |

Route files live in `apps/api-gateway/src/routing/`. Guards are `requireAuth`,
`requireAdmin`, and `requireSeller` in `apps/api-gateway/src/auth/authorization.ts`.

### 3.2 Attribute-based (ownership / scope) controls

Role checks are necessary but not sufficient; services enforce object-level scope:

- **Customer self-scope:** `user-service` `/me` endpoints derive identity solely from the
  verified `request.userId`; `order-service` checks `order.userId === request.userId`.
- **Seller ownership:** product mutations require `product.sellerId === req.userId`
  (SEC-02); seller payouts require seller role/claim via `SellerGuard` (SEC-25).
- **Delegated administration:** `super_admin` may delegate scoped `manage_sellers`
  permissions stored in `admin_delegations` (`seller-service`); downstream services accept
  `x-user-can-manage-sellers: true` only when injected by the trusted gateway.
- **Support confidentiality:** ticket access is scoped to ticket owner, related seller, or
  admin; internal staff messages are redacted for non-admin callers.
- **Cart guest access:** unguessable cryptographic guest tokens (`x-guest-token`) rather
  than sequential IDs.
- **Internal M2M boundaries:** services allow pure machine-to-machine calls only where
  explicitly designed; a valid internal secret does not promote a proxied user to admin.

### 3.3 Enforcement consistency

Service frameworks implement equivalent guards (detail in `docs/SECURITY.md § 1`):
Express `shouldBeUser`/`shouldBeAdmin`, Fastify `preHandler`, Hono middleware, Koa
`requireAdminOrInternal`, NestJS `AdminOrInternalGuard`/`SellerGuard`/`SupportAuthGuard`,
FastAPI `verify_admin_or_internal` + `safe_timing_compare`, and Go shared RS256 verifier.

---

## 4. Privileged Access Management (PAM)

### 4.1 Workload RBAC (Kubernetes)

- Four application ServiceAccounts only: `larekmart-frontend-sa`, `larekmart-gateway-sa`,
  `larekmart-backend-sa`, `larekmart-worker-sa` (`base/rbac/service-accounts.yaml`).
- A single namespace `Role` grants only `get/list/watch` on `configmaps`; no
  `cluster-admin`, `admin`, or `edit` bindings exist for application workloads.
- `automountServiceAccountToken: false` on every ServiceAccount, Deployment, StatefulSet,
  Job, and CronJob (documented exception: `prometheus-adapter`).
- Kyverno `larekmart-rbac-hardening` (`base/security/kyverno-policies.yaml`) enforces at
  admission:
  - ServiceAccounts in `larekmart` must set `automountServiceAccountToken: false`
    (`default` excluded because the namespace controller creates it).
  - `RoleBinding` in `larekmart` must not reference `cluster-admin`.
  - `Role` in `larekmart` must not grant wildcard verbs or resources.

### 4.2 Human privileged access

- **Production changes:** GitOps (Argo CD) and Terraform only; manual console edits are
  prohibited by policy (SOC 2 change management). Argo CD and Terraform state access must
  be restricted to platform administrators.
- **Cloud admin:** AWS IAM through SSO/federated roles and least privilege; IAM Access
  Analyzer flags external access. Root account usage is break-glass only and requires MFA
  in AWS (verify per account; not in repo).
- **Break-glass procedure:** when an incident requires direct access, use the audited IAM
  role + `kubectl` with a temporary credential, record actor/time in the incident log, and
  rotate any credential touched. See `docs/DEVSECOPS-RUNBOOKS.md § 8` and
  `docs/runbooks/security-incidents.md`.
- **Gap:** a dedicated PAM/bastion product (Teleport, Boundary, Vault SSH) is not deployed.
  Access relies on cloud IAM, Clerk MFA, and audit trails. A self-hosted bastion plus
  short-lived certificates is a roadmap candidate in [THREAT-MODEL.md § 5](./THREAT-MODEL.md#5-residual-risk-register-and-roadmap).

### 4.3 Secrets and key access

- Per-cell Vault paths restrict each cell to its own credentials; ESO syncs every hour.
- The workload Vault policy (`infrastructure/security/vault/vault-policies/larekmart-workload.hcl`)
  allows only scoped KV reads, database credential reads, and `sys/leases/renew`; admin
  paths are explicitly denied.
- Rotation cadence, force-sync, rollout, and incident rotation live in
  `docs/DEVSECOPS-RUNBOOKS.md § 2`.

---

## 5. Access Governance

| Control                                               | Frequency / trigger                   | Owner               | Evidence                                            |
| ----------------------------------------------------- | ------------------------------------- | ------------------- | --------------------------------------------------- |
| Access review (human)                                 | Quarterly                             | Platform + Security | Review record in compliance log (no tooling)        |
| Access review (ServiceAccounts, IRSA, Vault policies) | Quarterly and on new service          | Platform            | Git history + review record                         |
| Joiner/mover/leaver                                   | On change                             | People + IT         | Clerk deactivation, IAM removal, Vault token revoke |
| Secret rotation                                       | Per schedule and on incident          | Platform            | `DEVSECOPS-RUNBOOKS.md § 2` rotation log            |
| Privileged change approval                            | Every production change               | Change reviewer     | PR review + CI gates + Argo CD history              |
| Audit log review                                      | Continuous alerting + weekly sampling | SecOps              | `audit.security.events`, CloudTrail, Loki           |

### 5.1 Auditability

- **Security events:** `audit.security.events` Kafka topic (365-day retention, PII-free,
  `ipHash` only); first emitter in `user-service` admin status updates.
- **Cloud actions:** CloudTrail multi-region trail with log-file validation to a hardened
  S3 bucket.
- **Application actions:** structured logs at `WARN`/`ERROR` for auth failures,
  authorization rejections, and rate-limit hits; gateway metrics for 401/403/429.
- **Cluster changes:** Kubernetes audit logs and Argo CD drift history (cluster-level;
  ensure audit log retention in EKS control-plane logging).

---

## 6. Conditional Access, Device Trust, and IdP Configuration Checklist

These controls are configured in Clerk/GitHub/AWS, not in this repository. They must be
verified during onboarding and quarterly access review:

- [ ] MFA required for all `admin` and `super_admin` accounts; recommended for sellers.
- [ ] Session lifetime and idle timeout set to the approved policy; JWT `exp` is short.
- [ ] Production admin accounts separated from day-to-day developer identities.
- [ ] Clerk webhook signing secret and Admin API keys stored in Vault/Secrets Manager only.
- [ ] SSO (SAML/OIDC) enabled for workforce access where the IdP supports it.
- [ ] GitHub organization requires 2FA, branch protection applied via
      `scripts/apply-branch-protection.sh`, and production environment requires reviewers.
- [ ] AWS root MFA enabled; no long-lived access keys for humans; IAM Identity Center or
      federated roles used.
- [ ] Device trust / endpoint EDR is evaluated separately (see
      [SECURITY-OPERATIONS-SIEM.md](./SECURITY-OPERATIONS-SIEM.md) tooling matrix).

---

## 7. Identity Threat Detection and Response

| Signal                            | Metric / source                                                      | Alert                                   |
| --------------------------------- | -------------------------------------------------------------------- | --------------------------------------- |
| Authentication failures           | `http_requests_total{status="401"}`; `gateway_auth_failures_total`   | `BruteForceAuthenticationDetected`      |
| Authorization probing (BOLA/BFLA) | `http_requests_total{status="403"}`                                  | `AuthorizationBypassSpike`              |
| Rate limit saturation             | `http_requests_total{status="429"}`; `gateway_rate_limit_hits_total` | `RateLimitThresholdBreached`            |
| Webhook signature failures        | payment webhook 400 rate                                             | `PaymentWebhookSignatureFailureSpike`   |
| Workload token/credential access  | Falco `Kubernetes Service Account Token Accessed`                    | `FalcoCriticalSecurityEvent` (critical) |
| Secret sync failure               | `external_secrets_sync_errors_total`                                 | `SecretStoreSyncFailure`                |

Response procedures: [runbooks/security-incidents.md](./runbooks/security-incidents.md) and
[DEVSECOPS-RUNBOOKS.md § 3](./DEVSECOPS-RUNBOOKS.md#3-security-alert-runbooks).

---

## 8. Open Gaps

1. MFA/SSO enforcement is an IdP setting; there is no in-repo assertion that it is
   enabled. Track completion in the compliance evidence log.
2. No PAM/bastion or short-lived SSH certificate system is deployed.
3. Dynamic database credentials and workload mTLS remain opt-in (evaluation + pilot
   manifests exist; not wired into base Kustomize).
4. No automated access-certification tool; quarterly reviews are manual.
5. Device trust / conditional access is not enforced.
