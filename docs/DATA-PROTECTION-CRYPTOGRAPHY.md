# Data Protection and Cryptography

This document describes how Larekmart classifies data, protects it at rest and in
transit, manages cryptographic keys, and enforces backup and retention policies. It
records only controls that exist in this repository and calls out gaps explicitly.

- **Related:** [THREAT-MODEL.md](./THREAT-MODEL.md),
  [IDENTITY-ACCESS-MANAGEMENT.md](./IDENTITY-ACCESS-MANAGEMENT.md),
  [SECURITY-OPERATIONS-SIEM.md](./SECURITY-OPERATIONS-SIEM.md),
  [BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md](./BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md),
  [DATA-PRIVACY.md](./DATA-PRIVACY.md), [DPIA.md](./DPIA.md),
  [SUBPROCESSOR-DPA-REGISTRY.md](./SUBPROCESSOR-DPA-REGISTRY.md),
  [DEVSECOPS-RUNBOOKS.md](./DEVSECOPS-RUNBOOKS.md)

---

## 1. Data Classification

| Class        | Examples                                                                  | Handling rules                                                                                                     |
| ------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Restricted   | Customer PII, order/payment records, secrets, signing keys, auth tokens   | Encrypted at rest and in transit; redacted from logs; strict role/ownership scope; no copy outside approved stores |
| Confidential | Inventory, pricing, seller payouts, support tickets, audit events, traces | Encrypted; access limited to owning service and privileged operators                                               |
| Internal     | Operational metrics, service config, health endpoints                     | Cluster-internal only; not exposed publicly                                                                        |
| Public       | Storefront catalog content, marketing assets                              | Published through edge/CDN only                                                                                    |

Classification drives PII minimization and retention in
[DATA-PRIVACY.md](./DATA-PRIVACY.md); the privacy impact assessment is recorded in
[DPIA.md](./DPIA.md).

---

## 2. Encryption in Transit

| Path                      | Control (evidence)                                                                                                                                               | Status                                                                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Internet → edge           | CloudFront `minimum_protocol_version = TLSv1.2_2021` when custom certificate is configured; origin protocol `https-only`, origin TLS 1.2 (`modules/cdn/main.tf`) | Wired                                                                                                                          |
| Edge / Ingress            | TLS secret `larekmart-tls` on both ingresses, `ssl-redirect: "true"` (`base/ingress-ingress.yaml`, `base/ingress.yaml`)                                          | Wired                                                                                                                          |
| API responses             | HSTS `max-age=31536000; includeSubDomains; preload` via gateway Helmet (`apps/api-gateway/src/middleware/security-headers.ts`)                                   | Wired                                                                                                                          |
| Gateway → services        | In-cluster HTTP behind NetworkPolicies; optional ambient mTLS pilot documented in [ADR 0008](./adr/0008-zero-trust-workload-identity.md)                         | Gap: mTLS not enforced by default                                                                                              |
| Service → data stores     | TLS supported by managed databases/Redis; credentials delivered via Vault/ESO over TLS                                                                           | Wired (connection TLS flags depend on environment config)                                                                      |
| Kafka                     | Strimzi `tls` listener on `9093` enabled (`base/messaging/kafka-cluster.yaml`)                                                                                   | Gap: `plain` listener `9092` (`tls: false`) remains defined alongside TLS — migrate producers/consumers to TLS before removing |
| Internal secrets / tokens | Comparison over SHA-256 digests with constant-time compare; Clerk JWTs verified with RS256 (`CLERK_JWT_KEY`)                                                     | Wired                                                                                                                          |
| Webhooks                  | Stripe signature validation on raw body; carrier HMAC-SHA256 with timing-safe compare                                                                            | Wired                                                                                                                          |

---

## 3. Encryption at Rest

| Store                       | Mechanism (evidence)                                                                                                                       | Status                                                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| EBS volumes                 | Account/region EBS default encryption enforced (`modules/security/cloud-security-baseline.tf`)                                             | Wired                                                                                                         |
| RDS PostgreSQL              | Dedicated KMS key (`aws_kms_key.db`), `storage_encrypted = true` on all instances (`modules/database/main.tf`)                             | Wired                                                                                                         |
| EKS cluster secrets         | KMS envelope encryption for Kubernetes secrets (`modules/eks/main.tf`)                                                                     | Wired                                                                                                         |
| Media S3 bucket             | SSE-KMS or SSE-S3 (`local.media_encryption`), public access block, optional versioning and cross-region replication (`modules/s3/main.tf`) | Wired                                                                                                         |
| CloudTrail & Config buckets | Server-side encryption, versioning, public access block, TLS-only bucket policy (`cloud-security-baseline.tf`)                             | Wired                                                                                                         |
| Backups                     | Cell backup PVCs and RDS snapshots inherit volume/KMS encryption; backup scripts run inside the cluster                                    | Wired; see [BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md](./BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md) |
| Field-level (application)   | No application-level column encryption; protection relies on KMS disk encryption, access control, and log/analytics redaction              | Gap: evaluate column encryption for high-risk PII if regulator requires                                       |

---

## 4. Key Management and Rotation

| Key / Secret                       | Custodian                       | Rotation / lifecycle                                                                                                                                                                                                                  | Evidence        |
| ---------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| AWS KMS keys (DB, EKS, S3, DNSSEC) | AWS KMS, one purpose-scoped key | AWS KMS automatic rotation where supported; DNSSEC key in `us-east-1` (`ECC_NIST_P256`, `SIGN_VERIFY`) created by `modules/dns/dnssec.tf`. **Verify rotation settings per key in the target account (`runtime-validation-required`)** | Terraform       |
| `INTERNAL_SERVICE_SECRET`          | Vault / Secrets Manager via ESO | Quarterly and on any suspicion of exposure — procedure in [DEVSECOPS-RUNBOOKS.md § 2](./DEVSECOPS-RUNBOOKS.md)                                                                                                                        | Runbook         |
| Database credentials               | Vault / Secrets Manager via ESO | Long-lived until opt-in dynamic credentials rollout ([VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md](./VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md)); ESO refresh hourly                                                              | Terraform / K8s |
| Clerk signing keys                 | Clerk                           | Managed by Clerk; JWT verified via `CLERK_JWT_KEY`                                                                                                                                                                                    | App code        |
| Stripe webhook signing secret      | Stripe + Vault                  | Rotate via Stripe dashboard and Vault; timeline in [DEVSECOPS-RUNBOOKS.md § 2](./DEVSECOPS-RUNBOOKS.md)                                                                                                                               | Runbook         |
| `ANALYTICS_PSEUDONYM_SECRET`       | Vault                           | Rotating requires pseudonymization strategy review (new prefixes)                                                                                                                                                                     | App code        |
| Cosign signing identity            | Sigstore keyless (OIDC)         | Ephemeral per workflow run; no long-lived signing key stored                                                                                                                                                                          | CI workflow     |
| DNSSEC KSK                         | AWS KMS + Route 53              | Enable via `dns_enable_dnssec = true`, publish DS record at registrar, rotate KSK before key deletion; see [DEVSECOPS-RUNBOOKS.md § 11](./DEVSECOPS-RUNBOOKS.md)                                                                      | Terraform       |

No hardware security module (HSM) is provisioned separately; AWS KMS provides
FIPS 140-2 validated HSMs for key material. A dedicated CloudHSM is not required at
current scale and is recorded as a future option if a customer contract mandates it.

---

## 5. Tokenization, Pseudonymization, and Data Minimization

- **Payment card data:** Larekmart does not store PAN, CVV, or raw card data. Payment
  methods are tokenized and processed by Stripe; `payment-service` stores only Stripe
  identifiers and status (`docs/SECURITY.md § 7`, PCI DSS scope reduction).
- **Guest cart access:** unguessable cryptographic guest tokens (`x-guest-token`) rather
  than sequential identifiers.
- **Quote integrity:** SHA-256 HMAC tokens validate pricing quotes.
- **Analytics pseudonymization:** `analytic-service` replaces user identifiers with `psn_`
  HMAC tokens (`ANALYTICS_PSEUDONYM_SECRET`) and strips PII keys before persistence
  (`apps/analytic-service/internal/privacy/pseudonymizer.go`).
- **Security audit events:** `audit.security.events` carries only bounded primitives and
  stores client IPs as SHA-256 `ipHash` digests (`packages/types/src/audit.ts`,
  `packages/kafka/src/audit.ts`).
- **Logs/traces:** `@repo/monitoring` redacts credential, card, and PII keys before output
  (`packages/monitoring/tests/logger-redaction.test.ts`).

---

## 6. Backup and Retention

| Data set                        | Retention                                                                                                            | Mechanism                                                                                                   |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Logs (Loki)                     | 31 days (`retention_period: 744h`, `retention_enabled: true`)                                                        | `infrastructure/observability/loki/loki.yml`                                                                |
| Security audit topic            | 365 days (`KAFKA_AUDIT_RETENTION_MS` default)                                                                        | `packages/kafka/src/init-topics.ts`                                                                         |
| CloudTrail / Config audit data  | 365 days default (`audit_log_retention_days`)                                                                        | Terraform storage modules                                                                                   |
| WAF logs                        | 90 days default (`waf_log_retention_days`)                                                                           | `modules/security/waf-logging.tf`                                                                           |
| Analytics events                | Purged after 90 days (`RETENTION_ANALYTICS_EVENTS_DAYS`)                                                             | Privacy retention CronJob                                                                                   |
| Chat messages                   | Purged 365 days after creation (`RETENTION_CHAT_*_DAYS`)                                                             | Privacy retention CronJob                                                                                   |
| Notifications                   | Purged after 90 days (`RETENTION_NOTIFICATIONS_DAYS`)                                                                | Privacy retention CronJob                                                                                   |
| Closed support ticket messages  | Purged 730 days after closure (`RETENTION_SUPPORT_MESSAGES_DAYS`)                                                    | Privacy retention CronJob                                                                                   |
| Database backups (Ansible role) | Daily at 02:00, 30-day retention                                                                                     | `infrastructure/ansible/roles/db_backup`                                                                    |
| Immutable backup bucket (S3)    | S3 Object Lock default retention 30 days (`GOVERNANCE`); delete/retention changes restricted to MFA break-glass role | `infrastructure/terraform/modules/s3/main.tf` (outputs `backup_bucket_name`, `backup_break_glass_role_arn`) |
| Per-cell backup CronJobs        | Hourly, 7-day retention, checksum manifests                                                                          | `infrastructure/kubernetes/cells/base/cell-database.yaml`                                                   |
| Published outbox events         | Purged after 7 days                                                                                                  | Service outbox relays                                                                                       |

Policy details and deletion procedures are in [DATA-PRIVACY.md](./DATA-PRIVACY.md).
Database backups are protected by an S3 Object Lock (WORM) bucket defined in
`infrastructure/terraform/modules/s3/main.tf`: versioning and default retention are enabled,
insecure transport is denied, and `s3:DeleteObject*` / retention-tampering actions are denied
to every principal except the MFA-protected break-glass role. Point the Ansible
`backup_s3_bucket` variable at `terraform output backup_bucket_name`. Restore-under-lock
drills remain `runtime-validation-required` and are tracked in the residual-risk register of
[BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md](./BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md).

---

## 7. Cryptographic Inventory

| Primitive                      | Usage                                                                  | Location                                                                                                  |
| ------------------------------ | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| RS256 (RSA + SHA-256)          | Clerk JWT verification                                                 | Gateway and direct verifiers                                                                              |
| SHA-256 HMAC                   | Quote tokens, carrier webhook signatures, pseudonymization, IP hashing | Services and shared packages                                                                              |
| Constant-time compare          | `x-internal-secret`, webhook signatures, timing-safe secret comparison | `crypto.timingSafeEqual` (Node), `crypto/subtle.ConstantTimeCompare` (Go), `hmac.compare_digest` (Python) |
| TLS 1.2+                       | All external and managed data-store traffic                            | Ingress, CloudFront, AWS services                                                                         |
| AES-256 (AWS-managed/KMS)      | Storage encryption                                                     | EBS, RDS, S3, EKS secrets                                                                                 |
| ECC NIST P-256 (`SIGN_VERIFY`) | Route 53 DNSSEC signing key                                            | `modules/dns/dnssec.tf`                                                                                   |
| Sigstore / Cosign              | Keyless image signing and attestation                                  | CI workflows and Kyverno                                                                                  |
| UUID v4 + magic-byte detection | Upload filename generation and file-type validation                    | `media-service`                                                                                           |

Prohibited primitives: MD5/SHA-1 for security decisions, ECB mode, custom crypto,
`Math.random()` for security tokens, and hardcoded keys of any kind. CI secret scanning
(Gitleaks/TruffleHog) and dependency scanning (Trivy/Dependabot) guard against regressions.

---

## 8. Gaps and Roadmap

| Gap                                                 | Priority | Tracked in                                   |
| --------------------------------------------------- | -------- | -------------------------------------------- |
| Kafka plaintext listener `9092` still defined       | P1       | THREAT-MODEL § 5                             |
| No field-level encryption for high-risk PII columns | P2       | THREAT-MODEL § 5                             |
| KMS key rotation configuration not asserted in code | P2       | Verify in AWS account                        |
| Dynamic DB credentials not default                  | P2       | VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md |

Review cadence: quarterly, and on any change to encryption, key management, or data
classification. Drift between this document and configuration is detected by
`pnpm verify:enterprise-security`.
