# Sub-Processor & DPA Registry — Larekmart

Register of third parties that process personal data on behalf of Larekmart, plus the
Data Processing Agreement (DPA) evidence tracker required by GDPR Art. 28.

> **Contractual verification is not evidenced by source code.** The implementation status
> column tracks what is in this repository; DPA signing, security-review completion, and
> deletion-certification dates must be maintained in the compliance evidence log by the
> DPO/Legal owner. Rows marked `runtime-validation-required` need live environment
> verification before they can be treated as compliant.

**Owner**: DPO / Legal · **Technical reviewer**: Security Lead · **Review cadence**: annual and on change

---

## 1. Role Map

| Party                         | GDPR role                                            | Scope                                                           |
| ----------------------------- | ---------------------------------------------------- | --------------------------------------------------------------- |
| Larekmart                     | Controller                                           | Customer, seller, and vendor account data on the marketplace    |
| Sellers / vendors             | Independent controllers (processor where applicable) | Storefront and fulfilment data they operate                     |
| Sub-processors listed in § 2  | Processors / sub-processors                          | Services below                                                  |

---

## 2. Sub-Processor Register

| ID   | Sub-processor                    | Purpose / service                                  | Personal data involved                                                                 | Code / config reference                                                   | Transfer mechanism                      | DPA evidence / status                          |
| ---- | -------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------- | ---------------------------------------------- |
| SP-1 | Clerk                            | Authentication, session management, JWTs           | Identity subject (`authUserId`), email, name, phone, session tokens                   | `CLERK_JWT_KEY`, `CLERK_SECRET_KEY` in `.env.example`; gateway/auth verifiers | SCC / DPA (verify)                     | Contractual — `runtime-validation-required`    |
| SP-2 | Stripe                           | Payment processing, refunds, webhooks, disputes    | Payment references, amounts, Stripe customer ids; card data held by Stripe             | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`; `payment-service`           | SCC / DPA (verify)                     | Contractual — `runtime-validation-required`    |
| SP-3 | AWS (cloud provider)             | Compute, storage, managed DBs, KMS, S3             | All hosted application data; region per deployment                                     | Terraform `infrastructure/terraform/`, EBS encryption, CloudTrail         | Region + SCC (verify)                  | Contractual — `runtime-validation-required`    |
| SP-4 | Email delivery provider          | Transactional email delivery                       | Email address, email content                                                           | `email-service` provider config in `.env.example`                         | Region + SCC (verify)                  | Contractual — provider to be named & verified  |
| SP-5 | Shipping carriers                | Fulfilment and tracking                            | Recipient name, address, phone, tracking number                                        | `shipping-service` carrier integration                                    | SCC / DPA (verify)                     | Contractual — carrier list per deployment     |
| SP-6 | Observability stack (self-hosted)| Loki logs, Prometheus metrics, Grafana dashboards  | Operational telemetry (opaque ids, correlation ids; PII/secret redacted)               | `infrastructure/observability/`, `docker-compose.observability.yml`       | Self-hosted in AWS (SP-3)              | Internal processing — no external DPA required |
| SP-7 | MLflow / MinIO (self-hosted)     | Model registry and artifact storage                | Model artifacts and metrics; no customer PII expected in artifacts                    | `docker-compose.mlops.yml`, `infrastructure/mlops/`                       | Self-hosted in AWS (SP-3)              | Internal processing — no external DPA required |
| SP-8 | Kafka managed broker (if used)   | Event streaming                                    | Event payloads, including PII-bearing domain events and audit records                 | `KAFKA_BROKERS`; `docs/EVENT-DRIVEN-ARCHITECTURE.md`                      | Depends on deployment (self-hosted vs managed) | Self-hosted by default; DPA required if managed |

> When a deployment adds a new external provider (e.g. managed Kafka, managed Postgres,
> CDN, error-tracking SaaS), add a row here **before** enabling it in any environment.

---

## 3. Data-Flow Notes Relevant to Sub-Processors

- **Internal event bus**: services communicate only via Kafka events (`docs/EVENT-DRIVEN-ARCHITECTURE.md`).
  PII-bearing topics require the same access controls, TLS, and retention handling as databases
  (`docs/DATA-PRIVACY.md § 5`).
- **Security audit stream**: `audit.security.events` stores source IPs only as SHA-256
  `ipHash` digests and strips credential/PII metadata keys before publish
  (`docs/DPIA.md` DPIA-7). Downstream archive/SIEM forwarding is not implemented yet.
- **Analytics**: `analytic-service` pseudonymizes user identifiers with keyed HMAC-SHA256 and
  strips PII keys prior to persistence (`docs/DPIA.md` DPIA-1).
- **Documents**: seller/vendor verification documents are stored through `media-service` in
  object storage with access restricted via signed URLs (`docs/DPIA.md` DPIA-4).
- **Deletion propagation**: `user.deletion_requested` / `user.deleted` cascade to internal
  consumers. Sub-processors must be able to delete or return data on instruction; confirm this
  capability in each signed DPA.

---

## 4. DPA Requirements Checklist (per sub-processor)

Each signed DPA must cover:

- [ ] Subject matter, duration, nature and purpose of processing, types of personal data,
      categories of data subjects (Art. 28(3)).
- [ ] Processor acts only on documented instructions from the controller.
- [ ] Confidentiality obligations for personnel.
- [ ] Technical and organizational security measures (Art. 32) — encryption, access control,
      logging.
- [ ] Sub-processor authorization and flow-down of obligations (Art. 28(2), 28(4)).
- [ ] Assistance with data-subject rights (Art. 28(3)(e)) — export and erasure within agreed
      SLA.
- [ ] Breach notification without undue delay so Larekmart can meet the 72-hour obligation
      (Art. 33).
- [ ] Deletion or return of personal data at end of service (Art. 28(3)(g)).
- [ ] Audit and inspection rights.
- [ ] International transfer mechanism (SCCs / adequacy decision) and transfer impact
      assessment where applicable.
- [ ] Liability and indemnity terms.

---

## 5. Onboarding & Change Procedure

1. Security review of the provider (certifications, penetration test summaries, incidents).
2. Execute and countersign a DPA covering § 4; record the document location in the compliance
   evidence log (never commit signed contracts or credentials to this repo).
3. Add or update the row in § 2 with code references and transfer mechanism.
4. Verify the provider receives only the minimum data required and that deletion/export SLAs
   are testable.
5. Update `docs/DATA-PRIVACY.md § 7` if the public-facing sub-processor summary changes.
6. For security-impacting providers, update `docs/DPIA.md` and re-run the relevant smoke and
   security tests.

**Offboarding**: revoke credentials in Vault/IAM, confirm deletion certification, archive the
DPA evidence, and mark the register row as retired (keep history for audit).

---

## 6. Open Organizational Actions

1. Name the email delivery provider explicitly and attach its DPA evidence (SP-4).
2. Enumerate shipping carriers per deployment and confirm DPAs (SP-5).
3. Confirm Clerk, Stripe, and AWS signed DPA locations and SCC transfer assessments (SP-1..3).
4. Decide whether staging/production use a managed Kafka broker; if so, onboard it as a
   sub-processor (SP-8).
5. Schedule annual register review with the DPO and record completion in the compliance
   evidence log.
