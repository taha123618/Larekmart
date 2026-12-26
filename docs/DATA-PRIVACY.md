# Data Privacy & GDPR Controls — Larekmart

This document describes how Larekmart handles personal data: where PII lives, how it is
protected, how data-subject rights are served, and which controls are still open.
It complements `docs/SECURITY.md`, `docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md`, and
`docs/DEVSECOPS-RUNBOOKS.md` (incident response + breach notification).

**Roles**

- **Marketplace operator (Larekmart)**: data controller for customer, seller, and vendor accounts.
- **Sellers / vendors**: independent controllers for data they process through the Seller
  Dashboard; Larekmart is processor for seller-operated storefront data where applicable.
- **Sub-processors**: see §7.

> Statements below are based on the code in this repository and the infrastructure modules.
> Items that require runtime or contractual verification are explicitly marked.

---

## 1. Personal Data Inventory (PII Flows)

| Domain / service                         | Personal data (examples)                                                   | Storage (primary)                         | Notes / handling                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity / auth                          | Email, name, phone, external auth subject id (`authUserId`), session state | Clerk (external) + referenced by services | Authentication is delegated to Clerk. Larekmart verifies Clerk JWTs (RS256) and never stores passwords.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `user-service`                           | Profile, email, phone, `authUserId`, addresses, account status             | PostgreSQL (`user_db`)                    | `DELETE /users/me` → status `DEACTIVATED`, cache invalidation, `user.deletion_requested` event (§5). Self-service export: `GET /api/v1/users/me/export` (§6).                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `order-service`                          | Order history, shipping/billing addresses, contact details                 | MongoDB (`order_db`)                      | Financial/tax retention obligations apply (§6).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `payment-service`                        | Payment references, amounts, Stripe customer/payment ids, webhook metadata | PostgreSQL (payment DB) + Stripe          | Card data (PAN/CVC) is handled by Stripe; Larekmart services must not store raw PAN. Verify per deployment.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `cart-service` / `wishlist-service`      | Cart/wishlist contents linked to user id                                   | MongoDB / PostgreSQL                      | Transient commerce data.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `shipping-service`                       | Recipient name, address, phone, tracking data                              | Shipping DB                               | Needed for fulfilment; shared with carriers (sub-processor).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `review-service`                         | Review author, review text (may contain free-text PII)                     | PostgreSQL                                | Free-text may include PII — treat as personal data.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `support-service`                        | Ticket content, messages, attachments, contact info                        | PostgreSQL (`support_db`)                 | Internal staff notes are redacted from non-admin responses (`tickets.service.ts`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `chat-service`                           | Chat messages, participant ids                                             | Chat DB + realtime channels               | Message content may include PII.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `seller-service` / `vendor-service`      | Business contact, owner identity, KYB/KYC documents (IDs, registration)    | PostgreSQL                                | High-sensitivity business identity data; restrict to admin/seller-owner roles.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `notification-service` / `email-service` | Email address, notification content                                        | Go services + Kafka events                | PII transits Kafka; see §5.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `analytic-service`                       | Behavioral/clickstream events, aggregates                                  | ClickHouse + PostgreSQL fallback          | **Implemented**: keyed HMAC-SHA256 pseudonymization (`psn_` tokens) of user identifiers and recursive PII-key stripping at ingestion and again at the write boundary (`apps/analytic-service/internal/privacy/pseudonymizer.go`); `user.deletion_requested` / `user.deleted` scrub stored rows (`ALTER TABLE ... UPDATE` in ClickHouse, parameterized `UPDATE` in PostgreSQL) for both pseudonymized and legacy raw IDs. Native ClickHouse Kafka-engine ingestion was removed so all events pass through the sanitizer. Live ClickHouse mutation behavior is `runtime-validation-required`. |
| `media-service`                          | Uploaded images/documents (may contain faces/IDs)                          | Object storage (MinIO/S3)                 | Access via signed URLs; bucket access restricted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

---

## 2. Encryption & Data Protection Controls

- **In transit**: TLS at ingress with HSTS; API Gateway to browser traffic over HTTPS. Internal
  Kafka uses SASL/SCRAM + TLS per `docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md` and Kafka
  manifests; mTLS between services is a documented target (not enforced by default mesh).
  Workload-identity mTLS (Istio ambient pilot for `cell-b`) and Vault dynamic database
  credentials are evaluated in `docs/VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md`; the
  pilot manifests remain opt-in and outside the base Kustomization.
- **At rest**: account-level EBS default encryption enforced via Terraform
  (`infrastructure/terraform/modules/security/cloud-security-baseline.tf`). Database storage
  encryption (RDS/volumes/object storage) is configured per environment in Terraform and
  MinIO — verify `storage_encrypted`/SSE settings in the target environment.
- **Backups**: encrypted at rest and stored in access-restricted buckets; restore drills via
  `scripts/backup-restore-drill.sh` (`docs/MULTI-REGION-DR.md`).
- **Access control**: Clerk-backed identities, role checks in services, gateway identity
  header strip + injection, default-deny NetworkPolicies, non-root read-only containers,
  least-privilege ServiceAccounts (`automountServiceAccountToken: false` via Kustomize patch
  except `prometheus-adapter`).

---

## 3. Access Control & Confidentiality

- Customers can only access their own resources (user-scoped authorization in services).
- Admin routes (`/api/v1/admin/*`) require the admin role; gateway transport secret
  (`x-internal-secret`) never grants admin rights.
- Internal notes / staff-only fields are redacted for non-admin callers (verified in
  `apps/support-service/src/modules/tickets/tickets.service.ts`).
- Secrets and credentials are never stored in source; production secrets live in Vault and
  are synced by External Secrets Operator (`docs/DEVSECOPS-RUNBOOKS.md § 2`).

---

## 4. Logging, Analytics & Data Minimization

**Never log**: passwords, bearer tokens, `Authorization` headers, cookies, `x-internal-secret`,
API keys, full card numbers, raw request bodies for auth/payment endpoints.

**Rules**

- Logs carry structured correlation fields (`requestId`, `traceId`, `spanId`, `service`) —
  not PII. User references should use opaque ids (`userId`), not email/name/address.
- Error responses are sanitized (no stack traces/paths/credentials) — enforced by DAST phase 8
  (`pnpm test:dast`).
- Support internal notes redaction is implemented; other free-text fields (reviews, chats)
  are stored as-is and must be treated as personal data in access reviews.
- Centralized logs (Loki) are retained for 31 days (`docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md § 5`).
- **Logger redaction (implemented)**: `@repo/monitoring` `Logger` applies a key-based deny-list
  redactor (`redactSensitiveData` / `isSensitiveLogKey` / `isPiiLogKey` in
  `packages/monitoring/src/logger.ts`). Values under keys matching passwords, secrets, tokens,
  authorization, cookies, API keys, private keys, credentials, card number / credit card,
  CVV, SSN, or signatures **and PII keys** (`email`/`e-mail`, `phone`/`mobile`, `address`,
  `postalCode`/`zipCode`, `firstName`/`lastName`/`fullName`, `dateOfBirth`/`dob`, `passport`,
  `nationalId`, `ipAddress`) are replaced with `[REDACTED]` in metadata and error extras before
  output (`packages/monitoring/tests/logger-redaction.test.ts`). Bare `name` is excluded so
  Error names stay diagnosable; continue using opaque `userId` references in logs.

---

## 5. Event Streams & PII

- Domain events may contain PII (for example `user.deletion_requested` includes the user's
  email alongside `requestedAt`). Kafka topics therefore require the same access controls,
  TLS, retention review, and deletion handling as databases.
- Consumers of deletion events must minimise/anonymize copies of PII in their own stores.
- Kafka retention should be set per topic according to the retention schedule (§6);
  compacted topics retaining PII require manual review before enabling.

---

## 6. Data-Subject Rights & Data Retention

| Right (GDPR)                         | How it is served today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Status / gaps                                                                                                                                                                                              |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Access & portability (Art. 15/20)    | `GET /api/v1/users/me/export` (`user-service`) returns the authenticated user's account, profile, addresses, preferences, and settings as a JSON attachment (`Content-Disposition`, `Cache-Control: no-store`) with explicit field picking and a scope note; other domains (orders, payments, cart, wishlist, reviews, support, chat, returns) are retrievable via their authenticated APIs.                                                                                                                                                                                       | **Implemented** for `user-service` data (`apps/user-service/src/services/user-export.ts`); cross-domain aggregation remains per-service API access.                                                        |
| Rectification (Art. 16)              | Profile and address updates via `user-service` (and seller/vendor admin dashboards).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Covered for account/profile fields.                                                                                                                                                                        |
| Erasure (Art. 17)                    | `DELETE /users/me` in `user-service` sets account status `DEACTIVATED`, invalidates caches, and publishes `user.deletion_requested` (`authUserId`, `requestedAt`, email). Consumers anonymize/erase in place: `auth-service` deletes the Clerk identity; `cart-service`, `wishlist-service`, `review-service`, `media-service`, `support-service`, `chat-service`, `notification-service` (Go), and `analytic-service` (ClickHouse/PostgreSQL event anonymization) consume `user.deletion_requested` / `user.deleted` with idempotent, multi-identifier (`authUserId`) resolution. | **Implemented (event-driven cascade)**. Financial records (orders, invoices, payment, tax) are retained per §6 where legally required. Use the manual procedure below only for residual or legacy records. |
| Restriction / objection (Art. 18/21) | Account deactivation stops access; marketing/notification preferences handled by notification-service subscriptions.                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Needs a documented opt-out flow for non-essential analytics processing.                                                                                                                                    |
| Breach notification (Art. 33)        | Incident response process + 72h notification obligation defined in `docs/DEVSECOPS-RUNBOOKS.md § 8`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Runbook exists; drill `runtime-validation-required`.                                                                                                                                                       |

**Operational erasure procedure (when a deletion request requires full erasure)**

1. Verify requester identity (account owner / authenticated support ticket).
2. Trigger `DELETE /users/me` (or admin-assisted equivalent) → account `DEACTIVATED`,
   `user.deletion_requested` event emitted.
3. Cascade anonymization runs automatically via the `user.deletion_requested` /
   `user.deleted` consumers (`auth-service` Clerk identity deletion; `cart-service`,
   `wishlist-service`, `review-service`, `media-service`, `support-service`,
   `chat-service`, `notification-service`, `analytic-service`). Back-office verifies consumer lag / DLQ,
   and manually anonymizes residual or legacy stores (for example a hard erase of
   the `user-service` profile row) while retaining legally required financial records.
4. Confirm notification/email lists are suppressed.
5. Record completion (date, scope) in the privacy request log — never store the deleted data
   in the log.

**Retention (baseline — tune per jurisdiction with legal)**

| Data                                           | Retention                                                                                                                                                                                                 |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operational logs (Loki)                        | 31 days                                                                                                                                                                                                   |
| Application PII (profile, cart, reviews, chat) | Account lifetime + deletion workflow (anonymize on erasure)                                                                                                                                               |
| Orders / invoices / payment records            | Statutory financial/tax retention period (configure per operating jurisdiction)                                                                                                                           |
| Backups                                        | Per backup lifecycle policy; deletion propagates within one backup rotation window                                                                                                                        |
| Analytics events                               | User identifiers are pseudonymized (`psn_` HMAC tokens) and PII keys are stripped before persistence; enforced purge after 90 days by the retention CronJob (override `RETENTION_ANALYTICS_EVENTS_DAYS`). |
| Chat messages / attachments / receipts         | Purged 365 days after creation by the retention CronJob (`RETENTION_CHAT_*_DAYS`).                                                                                                                        |
| Notification records                           | Purged 90 days after creation (`RETENTION_NOTIFICATIONS_DAYS`); delivery rows cascade with the parent notification.                                                                                       |
| Resolved/closed support ticket messages        | Purged 730 days after the ticket closed (`RETENTION_SUPPORT_MESSAGES_DAYS`).                                                                                                                              |

**Retention enforcement (implemented)**

- Policy and SQL generator: `scripts/lib/privacy-retention-policy.mjs`; preview with
  `pnpm privacy:retention:plan` (`--sql`/`--json` supported by
  `scripts/privacy-retention-job.mjs`).
- Scheduled execution: `infrastructure/kubernetes/base/data/privacy-retention-cronjob.yaml`
  runs two daily hardened CronJobs — `privacy-retention-postgres` (bounded batched
  `DELETE ... USING` one batch per rule per run across `chat_db`, `notification_db`,
  `support_db`) and `privacy-retention-clickhouse` (`ALTER TABLE ... DELETE` on
  `analytics_db.analytics_events`, `mutations_sync = 1`). `concurrencyPolicy: Forbid`,
  non-root/read-only containers, resource limits, and `retention-sql` ConfigMap SQL that
  is verified to match the generator output.
- Safety guards: financial/tax tables (orders, payments, invoices, payouts, tax, returns,
  disputes, settlements, commissions, ledgers, escrow, chargebacks) are rejected by policy;
  identifiers and day counts are validated; `RETENTION_JOB_ENABLED=false` disables the job;
  day overrides are validated as plain integers (1–3650). Verification:
  `pnpm verify:privacy-retention`.
- Live execution against production data is `runtime-validation-required` (no live cluster
  run performed here).

---

## 7. Sub-Processors (verify contracts)

| Sub-processor                            | Purpose                                  | Data involved                              |
| ---------------------------------------- | ---------------------------------------- | ------------------------------------------ |
| Clerk                                    | Authentication & session management      | Identity, email, session tokens            |
| Stripe                                   | Payment processing & webhooks            | Payment details (card data held by Stripe) |
| Cloud provider (AWS)                     | Compute, storage, managed databases, KMS | All hosted data; region per deployment     |
| Email delivery provider                  | Transactional email                      | Email address, email content               |
| Shipping carriers (via shipping-service) | Fulfilment & tracking                    | Recipient name, address, phone             |

A signed Data Processing Agreement (DPA) is required for each sub-processor. The maintained
register, role map, DPA requirements checklist, onboarding/offboarding procedure, and open
contractual actions live in `docs/SUBPROCESSOR-DPA-REGISTRY.md`; signed contract evidence is
kept in the compliance evidence log (never committed to this repository).

---

## 8. Privacy by Design Checklists for New Features

- [ ] Document new PII fields and flows in this file (§1).
- [ ] Avoid storing PII in logs, metrics labels, Kafka keys, or analytics dimensions.
- [ ] Minimise and set retention for new event payloads.
- [ ] Add erasure handling (delete/anonymize) for new PII stores; consume deletion events.
- [ ] Restrict PII to least-privilege roles; redact from non-admin responses.
- [ ] Encrypt at rest/in transit; no secrets in code or client bundles.
- [ ] Perform a DPIA for high-risk processing (profiling, biometric/document data, large-scale monitoring) — see `docs/DPIA.md` for the register and methodology.
- [ ] Update tests (`pnpm test:dast`, unit tests) for new PII-handling rules.

---

## 9. Open Privacy Gaps (Backlog)

1. DPIA register and sub-processor DPA registry are documented in `docs/DPIA.md` and
   `docs/SUBPROCESSOR-DPA-REGISTRY.md`; contract signing/evidence collection remains an
   organizational DPO/Legal task tracked in the compliance evidence log.
2. Formal retention enforcement for non-financial PII is implemented (policy + CronJob,
   see §6). Remaining operational items: validate the CronJob against live
   PostgreSQL/ClickHouse in staging (`runtime-validation-required`), tune windows per
   jurisdiction with legal, and extend rules to any future PII stores at design time.
