# Threat Model — Larekmart Microservices Platform

This document is the authoritative STRIDE threat model for Larekmart. It inventories
assets and trust boundaries, maps threat scenarios to the controls that exist in this
repository, and records residual risk honestly so the security roadmap stays grounded.

- **Owner:** Platform Security (SecOps)
- **Review cadence:** on every architecture, ingress, identity, or data-flow change; full
  review quarterly
- **Related documents:** [DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md](./DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md),
  [SECURITY.md](./SECURITY.md), [IDENTITY-ACCESS-MANAGEMENT.md](./IDENTITY-ACCESS-MANAGEMENT.md),
  [SECURITY-OPERATIONS-SIEM.md](./SECURITY-OPERATIONS-SIEM.md),
  [DATA-PROTECTION-CRYPTOGRAPHY.md](./DATA-PROTECTION-CRYPTOGRAPHY.md),
  [BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md](./BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md),
  [DATA-PRIVACY.md](./DATA-PRIVACY.md), [SECURITY-AUDIT-REPORT.md](./SECURITY-AUDIT-REPORT.md)

---

## 1. Scope and Method

**In scope:** edge perimeter, ingress, API Gateway, backend microservices (Node/TypeScript,
Go, Python), asynchronous Kafka pipelines, data stores, object storage, Kubernetes
runtime, CI/CD supply chain, cloud account baseline, and observability/SIEM surfaces.

**Out of scope for this document:** Clerk's internal infrastructure (assessed via its SOC 2
report and the [SUBPROCESSOR-DPA-REGISTRY.md](./SUBPROCESSOR-DPA-REGISTRY.md)), AWS managed
service internals, and endpoint devices (see §6 device trust evaluation).

**Method:**

1. Decompose the system into assets and trust boundaries (§2, §3).
2. Enumerate threats per boundary using STRIDE (Spoofing, Tampering, Repudiation,
   Information disclosure, Denial of service, Elevation of privilege).
3. Map each threat to the implementing control and the file where it lives.
4. Record residual risk and priority in §5.
5. Re-run `pnpm verify:enterprise-security` after changes so documentation cannot drift
   from configuration.

---

## 2. Asset Inventory

| Asset                             | Where it lives                                                      | Classification         | Primary risks                                |
| --------------------------------- | ------------------------------------------------------------------- | ---------------------- | -------------------------------------------- |
| Customer accounts & PII           | `user-service`, Clerk, per-service databases                        | Restricted / PII       | Disclosure, tampering, account takeover      |
| Sessions & API credentials        | Clerk JWTs, `INTERNAL_SERVICE_SECRET`, service secrets              | Restricted             | Spoofing, forgery, leakage                   |
| Orders, payments, ledgers         | `order-service`, `payment-service`, `payout-service`, `tax-service` | Restricted / financial | Fraudulent mutation, repudiation             |
| Inventory & pricing               | `inventory-service`, `pricing-service`, `product-service`           | Confidential           | Manipulation, oversell, price integrity      |
| Object storage (media, documents) | `media-service`, S3/MinIO                                           | Confidential           | Malware upload, path traversal, exposure     |
| Kafka event streams               | Kafka cluster + `@repo/kafka`                                       | Confidential           | Event forgery, replay, data leakage          |
| Secrets & signing keys            | Vault / AWS Secrets Manager via ESO, CI OIDC, Cosign keyless        | Restricted             | Theft, persistence, lateral movement         |
| Kubernetes control plane & RBAC   | EKS, ServiceAccounts, Kyverno, NetworkPolicies                      | Restricted             | Privilege escalation, container escape       |
| Hosted DNS & domains              | Route 53 (`infrastructure/terraform/modules/dns`)                   | Confidential           | Hijacking, spoofing, outage                  |
| CI/CD pipeline & artifacts        | GitHub Actions, GHCR images, SBOMs, signatures                      | Restricted             | Supply-chain compromise, secret exfiltration |
| Audit, telemetry, logs            | Loki, Prometheus, CloudTrail, Config, GuardDuty, WAF logs           | Confidential           | Tampering, blind spots, PII leakage          |
| Backups                           | Cell backup PVCs, S3 backups, RDS snapshots                         | Restricted             | Ransomware destruction, restore failure      |

---

## 3. Trust Boundaries and Data Flows

```text
Internet
   │  HTTPS (TLS 1.2+)
   ▼
┌─────────────────────────────┐   Route 53 DNS (optional DNSSEC signing)
│ Edge: AWS WAF v2 / CloudFront │──► WAF logs → CloudWatch Logs (redacted, 90d)
└──────────────┬──────────────┘
               ▼
┌─────────────────────────────┐
│ NGINX Ingress (TLS secret)   │   ssl-redirect, body limits, WebSocket
└──────────────┬──────────────┘
               ▼
┌─────────────────────────────┐
│ API Gateway (Fastify :8080)  │   strips identity headers, verifies Clerk JWT,
│                              │   rate limits, bulkhead, circuit breaker, OTel
└──────┬───────────────┬───────┘
       │ trusted headers│ (x-user-*, x-internal-secret)
       ▼               ▼
┌──────────────┐  ┌─────────────────────────────────────────────┐
│ Frontends    │  │ Backend services (Node / Go / Python)        │
│ (client,     │  │  - no business-flow sync HTTP between services│
│ admin,seller)│  │  - constant-time x-internal-secret check     │
└──────────────┘  └───────┬──────────────────────┬──────────────┘
                          │ Kafka (events/outbox)│ DB / cache / object storage
                          ▼                      ▼
                 ┌─────────────────┐   ┌──────────────────────────┐
                 │ Kafka cluster    │   │ Postgres / Mongo / Redis │
                 │ TLS listener 9093│   │ S3/MinIO / OpenSearch    │
                 └─────────────────┘   └──────────────────────────┘

Cross-cutting: Vault/ESO secrets, Kyverno admission, NetworkPolicies,
Falco runtime sensor, Prometheus/Alertmanager/Loki/Tempo, CloudTrail/GuardDuty,
GitHub Actions CI/CD with signed images and SBOM attestations.
```

**Boundary rules:**

1. **Internet → Edge:** all public traffic enters through WAF/CloudFront and ingress; no
   backend pod has a public IP or public ingress.
2. **Edge → Gateway:** only frontends and `larekmart-api-gateway` are reachable from the
   ingress controller (`network-policies.yaml`); `/api/v1/internal/*` is never exposed
   at ingress.
3. **Gateway → Services:** the Gateway is the only trusted identity issuer. Client-supplied
   identity headers are deleted on ingress (`middleware/request-id.ts`) and before proxy
   forwarding (`gateway/proxy.ts`).
4. **Service ↔ Service:** business flows are asynchronous over Kafka. Direct synchronous
   business HTTP calls between services are prohibited by architecture.
5. **Service → Data:** default-deny NetworkPolicies restrict egress to required data stores,
   Kafka, DNS, and observability; egress to cloud metadata `169.254.169.254/32` is blocked.
6. **Cluster → Cloud:** workloads use IRSA ServiceAccounts with `automountServiceAccountToken: false`
   and image-signature verification (Kyverno); the cloud baseline provides CloudTrail,
   Config, GuardDuty, Security Hub, Access Analyzer, and VPC Flow Logs.
7. **CI/CD → Production:** immutable `sha-<commit>` images scanned with Trivy, signed
   keyless with Cosign plus CycloneDX SBOM attestation, admitted only if verified by Kyverno.

---

## 4. STRIDE Threat Register

Severity reflects inherent risk before controls; status reflects repository evidence.
`Runtime-required` means the control is configured but needs a live cluster/account to
observe end-to-end.

| ID    | Boundary / Component     | STRIDE  | Threat scenario                                                                        | Existing controls (evidence)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Status / residual risk                                                                                                                                                    |
| ----- | ------------------------ | ------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TM-01 | Edge (WAF/CloudFront)    | D       | Volumetric flood or HTTP flood against storefront/API                                  | AWS WAFv2 regional rate-based rule (2000 req / 5 min per IP) plus CommonRuleSet, KnownBadInputs, Amazon IP Reputation; optional CloudFront WAF ACL (`modules/security/main.tf`); gateway Redis rate limits and bulkhead                                                                                                                                                                                                                                                                                                                                                     | Residual: no commercial L7 DDoS/bot management; tune WAF limits in prod. Runtime-required.                                                                                |
| TM-02 | DNS (Route 53)           | S, T    | DNS cache poisoning, zone spoofing, or route hijack                                    | Route 53 hosted zone + failover health check (`modules/dns/main.tf`); optional DNSSEC signing with us-east-1 KMS ECC_NIST_P256 key, KSK, hosted-zone DNSSEC and DS output (`modules/dns/dnssec.tf`, `dns_enable_dnssec`)                                                                                                                                                                                                                                                                                                                                                    | Gap: DNSSEC disabled by default and requires DS record at registrar (DEVSECOPS-RUNBOOKS § 11).                                                                            |
| TM-03 | Ingress / Gateway        | S       | Client spoofs `x-user-id`, `x-user-role`, `x-internal-secret`, `x-cell-id`, `x-region` | Header strip list in gateway ingress middleware and proxy rewrite (`apps/api-gateway/src/middleware/request-id.ts`, `gateway/proxy.ts`); DAST phase 1                                                                                                                                                                                                                                                                                                                                                                                                                       | Mitigated.                                                                                                                                                                |
| TM-04 | Ingress / Edge TLS       | I, T    | TLS downgrade or certificate misuse                                                    | TLS secret `larekmart-tls` on both ingresses; `ssl-redirect: "true"`; CloudFront `minimum_protocol_version = TLSv1.2_2021` when custom cert configured and origin TLS 1.2 (`modules/cdn/main.tf`); HSTS via gateway Helmet (`max-age=31536000; includeSubDomains; preload`)                                                                                                                                                                                                                                                                                                 | Residual: certificate issuance/rotation is operator-managed (no cert-manager manifest in repo).                                                                           |
| TM-05 | Gateway authentication   | S       | Forged JWT, `alg: none`, expired token, reused test HMAC key                           | Clerk RS256 verification via `getAuth`; direct-verifier services validate against `CLERK_JWT_KEY` enforcing `exp`/`nbf`; HS256 fixture only via explicit `CLERK_JWT_HMAC_KEY`; production startup rejects placeholder Clerk/internal secrets (`validateClerkSecretKey`, `validateInternalServiceSecret`); DAST phase 2                                                                                                                                                                                                                                                      | Mitigated.                                                                                                                                                                |
| TM-06 | Gateway authorization    | E       | Customer/seller calls admin route; transport secret elevated to admin                  | `requireAdmin` / `requireSeller` guards (`apps/api-gateway/src/auth/authorization.ts`); internal secret proves transport only and never grants admin (`docs/SECURITY.md § 3`, SEC-15); DAST phase 3                                                                                                                                                                                                                                                                                                                                                                         | Mitigated.                                                                                                                                                                |
| TM-07 | Gateway identity         | S       | Session claims tampered by downstream client headers                                   | Verified claims are written into request headers only after cryptographic extraction (`auth-middleware.ts`); internal secret injected by gateway, compared timing-safely downstream                                                                                                                                                                                                                                                                                                                                                                                         | Mitigated.                                                                                                                                                                |
| TM-08 | Application (BOLA/IDOR)  | E, I    | User reads or mutates another user's/seller's resource                                 | Ownership checks: `order.userId`, product `sellerId` ownership (SEC-02), user `/me` scoping, support ticket ownership and internal-note redaction, cart guest tokens, payout `SellerGuard` (SEC-25)                                                                                                                                                                                                                                                                                                                                                                         | Residual: continuous regression via unit/DAST tests; new routes must add ownership tests (Pillar 4).                                                                      |
| TM-09 | Application injection    | T       | SQL/NoSQL/command injection through inputs                                             | Prisma/Drizzle/Mongoose typed queries; zero `$queryRawUnsafe`; parameterized ClickHouse/SQL; DAST phase 7; input validation with Zod/Pydantic strict schemas                                                                                                                                                                                                                                                                                                                                                                                                                | Mitigated; static audit evidence in `SECURITY-AUDIT-REPORT.md § 4.2`.                                                                                                     |
| TM-10 | API input handling       | T, D    | Mass assignment, oversized payloads, malformed schemas                                 | Zod/Pydantic strict validation rejecting unknown fields; gateway `proxy-body-size: 20m` and media route caps; DAST phases 4–5 (413/503)                                                                                                                                                                                                                                                                                                                                                                                                                                     | Residual: gateway default body limit is 20 MB (needed for media); keep per-route validation strict.                                                                       |
| TM-11 | Web frontends / API      | I, T    | XSS, CSRF, permissive CORS                                                             | React/Vue auto-escaping; Helmet headers (`X-Frame-Options: DENY`, `nosniff`, CSP `default-src 'self'`); strict CORS allowlist with credentials (`middleware/cors.ts`, `resolveCorsOrigins` rejects `*`); bearer-token API auth rather than cookie sessions                                                                                                                                                                                                                                                                                                                  | Residual: gateway CSP allows `'unsafe-inline'` for scripts/styles; ingress enables nginx CORS with broad header list — see §5.                                            |
| TM-12 | Media uploads            | T, E    | Malicious file upload, MIME spoofing, path traversal, stored XSS                       | Presigned PUT URLs (payload not proxied), magic-byte verification, filename sanitization, per-category size caps, `QUARANTINED` state + event (`docs/SECURITY.md § 6`)                                                                                                                                                                                                                                                                                                                                                                                                      | Residual: asynchronous AV scanning is not integrated; quarantine is workflow-driven.                                                                                      |
| TM-13 | Webhooks                 | S, T    | Forged Stripe or carrier callbacks                                                     | Stripe `constructEvent` signature validation on raw body; carrier HMAC-SHA256 with timing-safe compare; fail closed on missing/placeholder secret (`docs/SECURITY.md § 7`)                                                                                                                                                                                                                                                                                                                                                                                                  | Mitigated.                                                                                                                                                                |
| TM-14 | Service-to-service       | S, I    | Rogue pod impersonates another service or sniffs internal traffic                      | No synchronous business HTTP between services; Kafka for async; constant-time `x-internal-secret` (SHA-256 + `timingSafeEqual` / `subtle.ConstantTimeCompare`); default-deny NetworkPolicies; Kafka internal TLS listener 9093; workload mTLS evaluated (`docs/VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md`)                                                                                                                                                                                                                                                               | Residual: mTLS not enforced by default; Kafka base manifest still exposes a plaintext internal listener 9092 — planned hardening (§5).                                    |
| TM-15 | SSRF / metadata          | I, E    | Server-side request to cloud metadata steals node credentials                          | NetworkPolicy egress block for `169.254.169.254/32`; Karpenter `metadataOptions.httpTokens: required` (IMDSv2) in `karpenter-nodepool.yaml`; Falco metadata rule; DAST/SSRF alert                                                                                                                                                                                                                                                                                                                                                                                           | Mitigated; runtime probe via alert `SSRFMetadataAccessAttempt`.                                                                                                           |
| TM-16 | Runtime / containers     | T, E    | Shell, persistence, escape tooling, cryptominer, ptrace inside a pod                   | PSS `restricted`, non-root UID, read-only rootfs, dropped caps, seccomp RuntimeDefault; Kyverno hardening policy; Falco rules for shell, binary-dir write, `/etc` write (FIM), package managers, network tools from shell, escape tools, SA token access, miners, setuid bit changes, ptrace (`infrastructure/observability/falco/falco-rules.yaml`)                                                                                                                                                                                                                        | Runtime-required for live detection; Falco `falco-exporter` sidecar scrapes the gRPC event stream into `falco_events` via `falco-servicemonitor.yaml`.                    |
| TM-17 | Kubernetes RBAC          | E       | Over-privileged ServiceAccount, cluster-admin binding, wildcard Role                   | Four minimal ServiceAccounts + read-only ConfigMap Role (`base/rbac/service-accounts.yaml`); `automountServiceAccountToken: false` Kustomize patch; Kyverno `larekmart-rbac-hardening` blocks SA automount, `cluster-admin` RoleBindings, wildcard verbs/resources in `larekmart`                                                                                                                                                                                                                                                                                           | Runtime-required (Kyverno admission).                                                                                                                                     |
| TM-18 | Data at rest             | I       | Database, volume, or object-storage exfiltration                                       | EBS default encryption (`cloud-security-baseline.tf`); RDS `storage_encrypted = true` with dedicated KMS key (`modules/database/main.tf`); media S3 SSE-KMS/AES256 + versioning + public access block + optional cross-region replication (`modules/s3/main.tf`); EKS secrets envelope encryption with KMS (`modules/eks/main.tf`); CloudTrail/Config buckets SSE + public access blocked                                                                                                                                                                                   | Mitigated; key rotation status per CMK needs account verification (§5, `DATA-PROTECTION-CRYPTOGRAPHY.md`).                                                                |
| TM-19 | Logs & analytics         | I       | PII/credentials leak into logs, events, or analytics warehouse                         | `@repo/monitoring` Logger key-based redaction (PII + credential deny-list); prohibited logging list (`docs/DATA-PRIVACY.md § 4`); analytics keyed HMAC pseudonymization and PII stripping; audit `ipHash` only; DAST phase 8                                                                                                                                                                                                                                                                                                                                                | Residual: third-party log shipping configuration must preserve redaction; reviewed in code changes.                                                                       |
| TM-20 | Secrets management       | S, I    | Secret committed to git, leaked in CI, or stolen from pod                              | Gitleaks full history + Trivy secret scan; `.gitignore` excludes `.env*`; placeholder-only `secret-templates.yaml`; ESO sync from Vault/AWS Secrets Manager; ESO refresh 1h; rotation schedule (`DEVSECOPS-RUNBOOKS.md § 2`); production placeholder rejection                                                                                                                                                                                                                                                                                                              | Residual: long-lived DB passwords until dynamic credentials rollout; break-glass process is procedural (see IAM doc).                                                     |
| TM-21 | Supply chain             | S, T    | Malicious dependency, compromised image, tampered artifact                             | Semgrep SAST, `pnpm audit --audit-level=high`, Trivy FS/config/image scans, license allowlist gate, Syft CycloneDX SBOM, Cosign keyless signing + attestation, Kyverno `larekmart-image-signing`, SHA-pinned Actions, `verify-ci-governance.mjs`, Dependabot, optional Snyk/SonarQube/Docker Scout jobs                                                                                                                                                                                                                                                                     | Runtime-required for admission enforcement; image signature verification only applies to `ghcr.io/taha123618/larekmart/*`.                                                |
| TM-22 | CI/CD workflows          | T, E    | Untrusted PR code exfiltrates secrets or pushes to production                          | Least-privilege `permissions`, `timeout-minutes`, `concurrency`, no `pull_request_target` with head SHA, secrets scoped to jobs, environment protections for prod/staging (`production.yml`, `staging.yml`), governance verification                                                                                                                                                                                                                                                                                                                                        | Mitigated; branch protection must be applied via `scripts/apply-branch-protection.sh`.                                                                                    |
| TM-23 | Cloud account            | T, R, E | Credential abuse, console changes, disabled logging                                    | CloudTrail multi-region with log-file validation + dedicated hardened bucket; AWS Config recorder; GuardDuty; Security Hub; IAM Access Analyzer; VPC Flow Logs ALL traffic; EBS encryption; Terraform-managed changes (no console edits)                                                                                                                                                                                                                                                                                                                                    | Runtime-required (`terraform apply` target account).                                                                                                                      |
| TM-24 | Observability / SIEM     | R, I    | Attacker acts without detection or tampers with telemetry                              | Prometheus security alerts (`BruteForceAuthenticationDetected`, `AuthorizationBypassSpike`, `RateLimitThresholdBreached`, `FalcoCriticalSecurityEvent`, `PaymentWebhookSignatureFailureSpike`, `SSRFMetadataAccessAttempt`, `SecretStoreSyncFailure`); Alertmanager `tier: security` route; Loki/Promtail 31d (Compose Docker discovery + K8s Promtail DaemonSet); `falco_events` via `falco-exporter` sidecar + ServiceMonitor; WAF logs → CloudWatch Logs (redacted, 90d, `waf-logging.tf`); `audit.security.events` Kafka topic 365d; Grafana security-posture dashboard | Residual: `aws_wafv2_blocked_requests_total` has no Prometheus exporter (CloudWatch Logs Insights used); centralized SIEM correlation engine not deployed (see SIEM doc). |
| TM-25 | Availability / extortion | D, T    | Ransomware encrypts data or backups; destructive operations                            | Cell hourly backups with manifests and retention; restore drill script; RPO/RTO per domain (`MULTI-REGION-DR.md`); S3 versioning on audit/media buckets; dedicated database backup bucket with S3 Object Lock default retention + bucket policy denying destructive actions except an MFA-protected break-glass role (`modules/s3/main.tf`); prod RDS multi-AZ, 30-day backup retention, deletion protection; DR runbooks (`BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md`)                                                                                                | Terraform-defined; restore-under-lock drill `runtime-validation-required`.                                                                                                |
| TM-26 | Third-party / insiders   | I, E    | Sub-processor misuse or excessive operator access                                      | Sub-processor registry (`docs/SUBPROCESSOR-DPA-REGISTRY.md`), DPIAs (`docs/DPIA.md`), least-privilege IRSA/role model, audit events, access review procedure (`IDENTITY-ACCESS-MANAGEMENT.md § 5`)                                                                                                                                                                                                                                                                                                                                                                          | Procedural control; quarterly access review evidence tracked in compliance log.                                                                                           |

---

## 5. Residual Risk Register and Roadmap

Prioritized by expected impact × likelihood. Each item is a verified gap, not a guess.

| Priority | Gap (evidence)                                                                                                                                                               | Recommended remediation                                                                                                   | Verification                                                              |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| P1       | Kafka base manifest exposes plaintext internal listener `plain:9092` alongside TLS `9093` (`base/messaging/kafka-cluster.yaml`)                                              | Migrate clients to `tls:9093`, enable SASL/SCRAM or mTLS, then remove the plain listener in production overlays           | `kustomize build` + runtime TLS check                                     |
| P1       | DNSSEC signing is opt-in (`dns_enable_dnssec = false`) and DS record is a manual registrar step                                                                              | Enable for created zones in production tfvars after publishing the DS record from Terraform output                        | `terraform output dns_dnssec_ds_record`; resolver DNSSEC validation check |
| P1       | WAF metrics referenced by alerts/dashboards (`aws_wafv2_blocked_requests_total`) are not emitted by an exporter in-repo (`falco_events` is now exported by `falco-exporter`) | Add a CloudWatch→Prometheus exporter (e.g. YACE) or switch the WAF panel/alerts to CloudWatch Logs Insights or Loki       | Alert fires in drill                                                      |
| P2       | Workload-identity mTLS and Vault dynamic database credentials are evaluated but not enforced (`docs/VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md`)                           | Execute phased rollout (Istio ambient pilot `cell-b`, `VaultDynamicSecret` template), then remove long-lived DB passwords | `pnpm verify:vault-mtls` + live lease rotation                            |
| P2       | Gateway CSP allows `'unsafe-inline'` for scripts/styles; ingress enables nginx CORS for all hosts with broad allow-headers                                                   | Tighten CSP (nonce/hash), move CORS enforcement solely to gateway allowlist, audit WebSocket origin handling              | DAST phase 6 + browser regression                                         |
| P2       | No bot-management/turnstile challenge on registration/login/checkout abuse surfaces                                                                                          | Evaluate Cloudflare Turnstile or Clerk bot protection; integrate only with CSP-compatible frontends                       | Load/abuse test                                                           |
| P2       | No network IDS/IPS sensor or EDR agent                                                                                                                                       | Evaluate Wazuh/Suricata/Elastic or managed EDR against current WAF + GuardDuty + VPC Flow Logs + Falco coverage           | Tooling decision recorded in SIEM doc                                     |
| P3       | Uploads enter `QUARANTINED` without automated antivirus scan                                                                                                                 | Add ClamAV/object-scan pipeline to transition quarantined media                                                           | Integration test                                                          |
| P3       | Certificate rotation for `larekmart-tls` is operator-managed (no cert-manager manifest)                                                                                      | Add cert-manager + ACME (DNS-01) manifests; keep DNSSEC-compatible                                                        | `kubectl get certificate`                                                 |
| P3       | KMS CMK automatic rotation needs verification in target accounts                                                                                                             | Audit each customer-managed key for `enable_key_rotation = true`; add to Terraform modules                                | `aws kms get-key-rotation-status`                                         |
| P3       | Central correlation/UEBA is manual (Loki/Grafana queries)                                                                                                                    | Introduce SIEM correlation rules (Wazuh/Elastic/Splunk) once log volume justifies the operational cost                    | Detection drill                                                           |

---

## 6. Endpoint, Device Trust, and Conditional Access

Workstations are outside the repository boundary. Larekmart's current model is:

- **No local accounts:** humans authenticate to Clerk and GitHub via managed identities
  with MFA enforced in the identity provider (see `IDENTITY-ACCESS-MANAGEMENT.md` for the
  IdP configuration checklist).
- **No direct production shell:** operations go through GitOps (Argo CD) and Terraform;
  break-glass uses audited cloud IAM and Kubernetes RBAC.
- **Device trust / conditional access:** not implemented as an enforced control; it is a
  roadmap item tied to IdP policy (Clerk session policies / GitHub IP allow lists), not a
  code change in this repository.

---

## 7. Review Evidence

```bash
pnpm verify:enterprise-security   # validates this threat model, docs, configs, and runbooks
terraform -chdir=infrastructure/terraform validate
node scripts/verify-slo-and-chaos.mjs
```

- Runtime-only controls remain marked `runtime-validation-required` per
  [HYPERSCALE-VALIDATION-EVIDENCE.md](./HYPERSCALE-VALIDATION-EVIDENCE.md).
- Any new service, ingress route, data store, or third-party integration requires a
  threat-model delta in this file before merge.
