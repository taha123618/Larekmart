# Data Protection Impact Assessments (DPIA) — Larekmart

This document records the GDPR Art. 35 Data Protection Impact Assessments for the
high-risk processing activities identified in `docs/DATA-PRIVACY.md`. It describes the
processing as implemented in this repository, the necessity/proportionality analysis,
the risks to data subjects, and the technical and organizational mitigations in place.

> **Status legend**
>
> - **Implemented** — control exists in code/configuration in this repository.
> - **Contractual / organizational** — requires a signed agreement, policy, or human process
>   that cannot be proven from source code; evidence is tracked in the compliance evidence log.
> - **`runtime-validation-required`** — control exists but its live effect (deployed cluster,
>   external provider, production data) has not been verified in this session.
>
> **Assessment owner**: Data Protection Officer (DPO) / Security Lead.
> **Review cadence**: annually, and before any material change to the processing.
> **Next review due**: set by the DPO when the assessment is formally signed.

---

## DPIA Register

| ID    | Processing activity                                  | Services                                              | Risk level | Status        |
| ----- | ---------------------------------------------------- | ----------------------------------------------------- | ---------- | ------------- |
| DPIA-1 | Behavioral analytics and clickstream profiling       | `analytic-service`, API Gateway, `client` storefront  | High       | Implemented   |
| DPIA-2 | Fraud and risk scoring with ML models                | `fraud-service`, `payment-service`, `order-service`   | High       | Implemented   |
| DPIA-3 | Personalized recommendations                         | `recommendation-service`, `product-service`           | Medium     | Implemented   |
| DPIA-4 | Seller/vendor KYB/KYC document verification          | `vendor-service`, `seller-service`, `media-service`   | High       | Implemented   |
| DPIA-5 | Customer support tickets, chat, and AI triage        | `support-service`, `chat-service`                     | Medium     | Implemented   |
| DPIA-6 | Payment processing and fraud/chargeback disputes     | `payment-service`, `order-service`, Stripe            | High       | Implemented   |
| DPIA-7 | Security monitoring, logging, and audit trails       | `api-gateway`, all services, Loki, `audit.security.events` | Medium | Implemented |

---

## DPIA-1 — Behavioral analytics and clickstream profiling

**Nature and scope.** `analytic-service` ingests behavioral events (`product.viewed`,
`product.searched`, `product.added_to_cart`, `order.created`, cart/wishlist events, and
others from `ALL_LAREKMART_TOPICS`) and stores them in ClickHouse (`analytics_events`,
`analytics_daily_summary`) with a PostgreSQL fallback. Events are produced by the storefront
and backend services and travel over Kafka.

**Purpose and lawful basis.** Product analytics, conversion measurement, and aggregate
reporting. Lawful basis: legitimate interests (with an opt-out gap tracked in
`docs/DATA-PRIVACY.md § 6`), or consent where cookies/attribution require it — contractual
determination by the controller.

**Necessity and proportionality.**

- Raw user identifiers are pseudonymized at ingestion and again at the storage write boundary
  with keyed HMAC-SHA256 (`psn_` tokens; `apps/analytic-service/internal/privacy/pseudonymizer.go`).
- PII keys (email, phone, address, names, etc.) are recursively stripped before persistence.
- Native ClickHouse Kafka-engine ingestion (which bypassed sanitization) was removed from all
  SQL bootstraps.
- `user.deletion_requested` / `user.deleted` consumers anonymize stored rows in ClickHouse and
  PostgreSQL, matching both pseudonymized and legacy raw identifiers.
- Identifiers are keyed by `ANALYTICS_PSEUDONYM_SECRET` (or derived from the internal service
  secret in non-production); production validation rejects weak/placeholder secrets.

**Risks to data subjects.** Re-identification via linkage, secondary use, indefinite retention,
inadvertent PII capture in event metadata.

**Mitigations.** Keyed pseudonymization, PII-key stripping, deletion cascade, secret
separation/rotation, removal of bypass ingestion paths, no raw IPs or PII in logs
(`@repo/monitoring` redaction). Retention enforcement is tracked as DPIA-1 residual item
(backlog in `docs/DATA-PRIVACY.md § 9`).

**Residual risk.** Medium — re-identification possible if the pseudonymization key is
compromised. Live ClickHouse mutation behavior and deployed secret rotation are
`runtime-validation-required`.

---

## DPIA-2 — Fraud and risk scoring with ML models

**Nature and scope.** Python `fraud-service` computes risk assessments from order, payment,
and account signals; results are emitted as `fraud.assessment.completed` /
`fraud.risk.detected` and reviewed in back-office fraud cases. ML artifacts are tracked in
MLflow and exposed through `/api/v1/fraud/mlops/status`.

**Purpose and lawful basis.** Fraud prevention and detection — legal obligation (AML) and
legitimate interests (payment security).

**Necessity and proportionality.** Only signals needed for risk scoring are used; model
lineage, dataset validation gates, drift (PSI) monitoring, and artifact manifests are defined
by `.agents/skills/mlops-standards/SKILL.md` and the MLOps docs.

**Risks to data subjects.** Automated decisions without human input, bias/profiling, model
drift, over-retention of case data.

**Mitigations.** Risk scores feed review workflows (`fraud.case.created`,
`fraud.case.escalated`, `fraud.case.resolved`) so adverse decisions can be human-reviewed;
quality gates and drift detection trigger retraining; artifacts stored with SSE; API inputs
validated via Pydantic; internal scoring endpoints require constant-time `x-internal-secret`
verification; logs avoid PII.

**Residual risk.** Medium — the controller must confirm whether any automated decision
constitutes an Art. 22 decision requiring explicit safeguards and explainability. Model
bias testing beyond quality gates is an open organizational action.

---

## DPIA-3 — Personalized recommendations

**Nature and scope.** `recommendation-service` ranks products from interaction signals
(`recommendation.interaction`, `product.viewed`, `wishlist.product_added`,
`product.added_to_cart`).

**Purpose and lawful basis.** Product relevance — legitimate interests. No special-category
data is processed.

**Risks and mitigations.** Profiling from behavior and filter-bubble effects are bounded by
aggregate interaction features, the same analytics pseudonymization rules for upstream event
data, and no PII in feature payloads. Ranking quality is gated by `NDCG@10 ≥ 0.30`
(`.agents/skills/mlops-standards/SKILL.md`).

**Residual risk.** Low–Medium — opt-out from non-essential analytics (shared gap with DPIA-1).

---

## DPIA-4 — Seller/vendor KYB/KYC document verification

**Nature and scope.** `vendor-service` and `seller-service` collect business verification
documents (registration certificates, identity documents) and store uploads through
`media-service` in object storage. Admin review flows (`admin.reviewDocument`) approve or
reject submissions.

**Purpose and lawful basis.** Marketplace onboarding, AML/KYB legal obligation, fraud
prevention.

**Necessity and proportionality.** Documents are only accessible to the owning seller/vendor
and admin reviewers; internal review notes and staff-only fields are redacted from
non-admin responses. Uploads enforce strict MIME allowlists, magic-byte validation, size
limits, server-generated UUID filenames, quarantine support, and non-executable serving
(`docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md`).

**Risks to data subjects.** Exposure of government IDs, account takeover of seller accounts,
retention beyond verification need.

**Mitigations.** Role-based isolation (admin/seller-owner only), upload hardening, malware
quarantine state, encryption at rest (object storage SSE), audit logging of admin actions
(via `audit.security.events` producer helper). Retention is governed by the retention job
configuration and the financial/legal hold exception.

**Residual risk.** Medium — operational access reviews and signed retention schedules for
rejected KYB documents need organizational completion; media scanning workers are
`runtime-validation-required`.

---

## DPIA-5 — Customer support tickets, chat, and AI triage

**Nature and scope.** `support-service` stores ticket content, messages, attachments, and
contact details; `chat-service` stores real-time chat messages between customers, sellers,
and agents. Support includes an AI triage module (`apps/support-service/src/modules/ai/`)
that classifies intent and suggests actions.

**Purpose and lawful basis.** Service delivery, dispute resolution, marketplace safety —
contract performance and legitimate interests.

**Necessity and proportionality.** The AI triage module is a local, keyword/knowledge-base
classifier with no external model provider call in the current implementation; inquiries are
logged as metadata for metrics. Staff notes are redacted from non-admin responses
(`tickets.service.ts`). Erasure is served by `user.deletion_requested` consumers
(`customer-erasure.util.ts` anonymizes ticket personal data).

**Risks to data subjects.** Free-text PII in ticket/chat bodies, exposure through support
views, retention of conversation history.

**Mitigations.** Role-scoped authorization, staff-note redaction, opaque identifiers in
logs, logger PII redaction, deletion cascade for tickets and chat, and WebSocket handshake
authentication. Free-text redaction beyond staff notes is not automated;
`runtime-validation-required` for attachment malware scanning.

**Residual risk.** Medium — free text can contain unnecessary PII; retention enforcement is
covered by the retention job backlog item.

---

## DPIA-6 — Payment processing and disputes

**Nature and scope.** `payment-service` processes Stripe payment sessions, refunds,
webhooks, and disputes; `order-service` retains order history and shipping/billing
addresses. Card data is held by Stripe (PCI-DSS), not Larekmart databases.
Webhook payloads are verified with timing-safe signature checks.

**Purpose and lawful basis.** Payment execution, refunds, chargebacks — contract
performance and legal/financial obligations.

**Necessity and proportionality.** Larekmart stores only payment references, amounts, and
provider identifiers; raw PAN/CVC are never stored. Financial records are retained for
statutory periods (legitimate purpose overriding erasure).

**Risks to data subjects.** Payment data exposure, webhook forgery, insider access.

**Mitigations.** Provider-held card data, signature verification, gateway header
sanitization, rate limiting, field-level redaction in logs, dispute handling events, and
audit logging. Secrets are managed via Vault / External Secrets Operator.

**Residual risk.** Low — verify Stripe DPA and PCI attestation status in the DPA registry
(contractual).

---

## DPIA-7 — Security monitoring, logging, and audit trails

**Nature and scope.** Centralized structured logs (Loki, 31-day retention), Prometheus
metrics, OpenTelemetry traces, and the append-only `audit.security.events` Kafka topic
(365-day default retention). Falco monitors runtime syscalls in production.

**Purpose and lawful basis.** Security incident detection, breach notification, SOC 2 and
GDPR Art. 32 obligations — legal obligation and legitimate interests.

**Necessity and proportionality.** Logs carry opaque identifiers and correlation ids
(`requestId`, `traceId`); `@repo/monitoring` redacts secret and PII keys; audit events store
source IPs only as SHA-256 `ipHash` digests, flatten metadata to bounded primitives, and
drop credential/PII keys through the shared deny-list. DAST phase 8 verifies error responses
leak no credentials or paths.

**Risks to data subjects.** Accidental PII leakage into logs/audit metadata, insider
surveillance, over-retention.

**Mitigations.** Deny-list redaction (`packages/monitoring/tests/logger-redaction.test.ts`),
strict Zod audit contract (`packages/types/src/audit.ts`), producer-side sanitization
(`packages/kafka/src/audit.ts`), bounded retention windows, and restricted access to log
and audit stores.

**Residual risk.** Low — access reviews for Loki/audit consumers are organizational;
downstream audit sink/archive exists only as the Kafka topic today.

---

## Methodology

Each assessment follows Art. 35(7) steps:

1. Systematic description of the processing and purposes.
2. Assessment of necessity and proportionality.
3. Assessment of risks to the rights and freedoms of data subjects.
4. Measures envisaged to address the risks, including safeguards, security measures, and
   mechanisms to protect personal data and demonstrate compliance.
5. Consultation of the DPO / relevant stakeholders (organizational step; recorded in the
   compliance evidence log).

## Technical controls referenced by these DPIAs

- `docs/DATA-PRIVACY.md` — PII inventory, data-subject rights, retention baseline.
- `docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md` — security controls, audit trails.
- `docs/EVENT-DRIVEN-ARCHITECTURE.md` — event contracts and `audit.security.events`.
- `packages/monitoring/src/logger.ts` — key-based secret/PII log redaction.
- `apps/analytic-service/internal/privacy/pseudonymizer.go` — keyed HMAC pseudonymization.
- `packages/types/src/audit.ts`, `packages/kafka/src/audit.ts` — security audit contract/producer.

## Related documents

- `docs/SUBPROCESSOR-DPA-REGISTRY.md` — sub-processor register and DPA evidence tracker.
- `docs/DEVSECOPS-RUNBOOKS.md` — incident response and 72-hour breach notification.
