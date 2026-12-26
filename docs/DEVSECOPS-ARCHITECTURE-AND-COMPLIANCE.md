# Enterprise DevSecOps Architecture, Compliance & Governance — Larekmart

This document defines the comprehensive **Enterprise DevSecOps Architecture, Compliance Framework, and Security Governance Blueprint** for the Larekmart microservices platform.

### Enterprise security documentation map

| Document                                                                                           | Scope                                                                                                                                                                                               |
| :------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [THREAT-MODEL.md](./THREAT-MODEL.md)                                                               | STRIDE threat model, trust boundaries, TM-01..TM-26 register, residual-risk roadmap                                                                                                                 |
| [IDENTITY-ACCESS-MANAGEMENT.md](./IDENTITY-ACCESS-MANAGEMENT.md)                                   | Human/service identity, RBAC/ABAC, PAM, break-glass, IdP configuration checklist                                                                                                                    |
| [SECURITY-OPERATIONS-SIEM.md](./SECURITY-OPERATIONS-SIEM.md)                                       | SOC operating model, telemetry sources, detection catalog, tooling evaluation, telemetry gaps                                                                                                       |
| [DATA-PROTECTION-CRYPTOGRAPHY.md](./DATA-PROTECTION-CRYPTOGRAPHY.md)                               | Classification, encryption in transit/at rest, key management, tokenization, retention                                                                                                              |
| [BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md](./BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md) | BIA, RPO/RTO, backup architecture, ransomware playbook, continuity strategies                                                                                                                       |
| [runbooks/INDEX.md](./runbooks/INDEX.md)                                                           | Alert runbooks plus [security-incidents.md](./runbooks/security-incidents.md), [digital-forensics.md](./runbooks/digital-forensics.md), [ransomware-recovery.md](./runbooks/ransomware-recovery.md) |

---

## 1. DevSecOps Architecture & Zero-Trust Threat Model

Larekmart operates under a strict **Zero-Trust Security Architecture** ("never trust, always verify"). Every component, network boundary, container, and API interaction is continuously authenticated, authorized, and audited.

```text
                                    ┌────────────────────────┐
                                    │  Edge Perimeter (WAF)  │
                                    │ Cloudflare / AWS Shield │
                                    └───────────┬────────────┘
                                                │ HTTPS / TLS 1.3 (HSTS)
                                                ▼
                                    ┌────────────────────────┐
                                    │ Ingress Controller     │
                                    │ NGINX Ingress + TLS SNI│
                                    └───────────┬────────────┘
                                                │ Strips untrusted headers
                                                ▼
                                    ┌────────────────────────┐
                                    │ API Gateway (Port 8080)│
                                    │ Auth / Rate Limit / OTel
                                    └───────────┬────────────┘
                         mTLS / Isolated Network│Policies
              ┌─────────────────────────────────┼─────────────────────────────────┐
              ▼                                 ▼                                 ▼
   ┌──────────────────────┐          ┌──────────────────────┐          ┌──────────────────────┐
   │ Customer Storefront  │          │ Tier-1 Core Services │          │ Asynchronous Workers │
   │ Next.js 16 (Port 3002)│         │ Order / Cart / Stock │          │ Email / Kafka Worker │
   └──────────────────────┘          └──────────┬───────────┘          └──────────┬───────────┘
                                                │                                 │
                                                ▼                                 ▼
                                    ┌────────────────────────┐         ┌──────────────────────┐
                                    │   Stateful Data Tier   │         │ Kafka Event Cluster  │
                                    │ PgBouncer / Mongo / RDS│         │ SASL/SCRAM + TLS     │
                                    └────────────────────────┘         └──────────────────────┘
```

### Core Threat Boundaries & Defense-in-Depth

1. **Edge Boundary**: DDoS mitigation, bot detection, WAF rules, and TLS 1.3 termination.
2. **Ingress Boundary**: Rate limiting, strict CORS allowlists, header sanitization, and request body size enforcement (5MB max).
3. **Gateway Boundary**: Cryptographic Clerk JWT RS256 token verification, constant-time internal secret validation, and untrusted header stripping.
4. **Service Boundary**: Zero inter-service synchronous HTTP calls; strictly asynchronous Kafka event streaming with transactional outbox.
5. **Runtime Boundary**: Pod Security Standards (Restricted), read-only root filesystems, non-root execution (UID 1000), and Falco eBPF syscall intrusion detection.
6. **Data Boundary**: Parameterized queries, double-entry financial ledgers, encrypted persistent volumes (KMS), and physical isolation of Tier-1 databases.

---

## 2. Shift-Left Security Pipeline (CI/CD DevSecOps)

The automated GitHub Actions DevSecOps workflow (`.github/workflows/devsecops-pipeline.yml`) enforces multi-layered shift-left security checks on every pull request and commit:

```
┌──────────────┬──────────────┬──────────────┬──────────────┬──────────────┬──────────────────────────────────┐
│                               Automated Enterprise DevSecOps Pipeline                                        │
├──────────────┼──────────────┼──────────────┼──────────────┼──────────────┼──────────────────────────────────┤
│ 1. Secret    │ 2. SAST Code │ 3. SCA Deps  │ 4. IaC Scan  │ 5. DAST Run  │ 6. SBOM, Image Scan & Cosign     │
│    Detection │    Analysis  │    & Audit   │    & Config  │    Perimeter │    Signing (keyless OIDC)        │
├──────────────┼──────────────┼──────────────┼──────────────┼──────────────┼────────────────────────────────══┤
│ Gitleaks &   │ Semgrep      │ pnpm audit   │ Trivy Config │ API Gateway  │ Syft CycloneDX SBOM +            │
│ Trivy Secret │ (--error)    │ --audit-     │ (K8s/Terra)  │ OWASP Top 10 │ cosign sign-blob; per-image      │
│ Scan (SARIF) │ Ruleset      │ level=high + │              │ (pnpm test:  │ Trivy scan + cosign sign/attest  │
│              │              │ Trivy FS     │              │ dast)        │ in reusable-docker-build.yml     │
└──────────────┴──────────────┴──────────────┴──────────────┴──────────────┴────────────────────────────────══┘
```

1. **Secret Scanning**: Scans entire git history with Gitleaks and runs a Trivy filesystem secret scan (SARIF uploaded to code scanning) to prevent API keys, tokens, or private certificates from entering git.
2. **Static Application Security Testing (SAST)**: Runs Semgrep with `--error` (findings fail the gate) targeting OWASP Top 10 vulnerabilities across TypeScript, JavaScript, Go, and Python. `.github/workflows/security.yml` additionally runs Snyk Code/Dependency scan when `SNYK_TOKEN` is configured, SonarQube static analysis (`sonarqube-scan`, `sonar-project.properties`) when `SONAR_TOKEN` and `SONAR_HOST_URL` are configured, Docker Scout image audit, Claude Code security review, and dependency/Trivy filesystem scans.
3. **Software Composition Analysis (SCA)**: Dedicated `dependency-audit` job runs `pnpm audit --audit-level=high` and a Trivy filesystem vulnerability scan with SARIF upload.
4. **Infrastructure as Code (IaC) Scanning**: Inspects Terraform modules, Helm charts, and Kubernetes manifests for security misconfigurations using Trivy config scanning.
5. **Dynamic Application Security Testing (DAST)**: Executes `pnpm test:dast` against the API Gateway perimeter to verify resistance against BOLA, mass assignment, injection, SSRF, and rate limiting bypasses. External OWASP ZAP baseline scanning is available on demand via `scripts/zap-scan.sh` or the manual `zap-baseline` job when the `zap_target_url` input is supplied (see `docs/DEVSECOPS-RUNBOOKS.md § 7`).
6. **SBOM Generation, Scanning & Cosign Signing**: Generates a CycloneDX monorepo SBOM via Syft and signs it keyless (`cosign sign-blob`). Each service image is built multi-arch (`linux/amd64,linux/arm64`) with `provenance: mode=max`, scanned with Trivy, signed keyless and given a CycloneDX SBOM attestation (`reusable-docker-build.yml`).
7. **License Compliance**: Pinned `license-checker@25.0.1` allowlist gate over production dependencies.

Every workflow job declares least-privilege `permissions`, `timeout-minutes`, and `concurrency` groups; third-party Actions are pinned to full commit SHAs; `node scripts/verify-ci-governance.mjs` enforces governance invariants in CI.

---

## 3. Container & Kubernetes Hardening

### Pod Security Standards (PSS Restricted)

The `larekmart` namespace strictly enforces the Kubernetes `restricted` PSS profile via admission controllers:

- `pod-security.kubernetes.io/enforce: restricted`
- `pod-security.kubernetes.io/audit: restricted`
- `pod-security.kubernetes.io/warn: restricted`

### Container Hardening Standards

- **Non-Root Execution**: `runAsNonRoot: true`, `runAsUser: 1000`, `runAsGroup: 1000`.
- **Capability Dropping**: `capabilities.drop: ["ALL"]`.
- **Read-Only Root Filesystem**: `readOnlyRootFilesystem: true` with ephemeral `emptyDir` volumes mounted only for `/tmp` with explicit `sizeLimit: 128Mi`.
- **Privilege Escalation**: `allowPrivilegeEscalation: false`.
- **Seccomp Profile**: `seccompProfile.type: RuntimeDefault`.

### Kyverno Admission Controller Enforcement

Automated admission policies (`infrastructure/kubernetes/base/security/kyverno-policies.yaml`) block non-compliant workloads in the `larekmart` namespace (Enforce mode):

- Disallows privileged containers.
- Rejects unpinned `:latest` container tags in production.
- Mandates CPU and memory resource requests and limits.
- Blocks host namespace sharing (`hostPID`, `hostIPC`, `hostNetwork`).
- Requires `allowPrivilegeEscalation: false` and `seccompProfile.type: RuntimeDefault`.
- Requires `readOnlyRootFilesystem: true` (documented StatefulSet exemptions: `clickhouse-*`, `opensearch-*`, `postgres-cluster-*`, `postgres-read-replica-*`).
- Blocks `hostPath` volumes and `hostPort` usage.
- Requires `automountServiceAccountToken: false` on pod specs (documented exemption: `prometheus-adapter-*`).
- `ClusterPolicy larekmart-image-signing` verifies keyless Cosign signatures and CycloneDX SBOM attestations (GitHub OIDC issuer; signing workflow subjects for `main` and `staging`) for `ghcr.io/taha123618/larekmart/*` images.

In addition, `infrastructure/kubernetes/base/kustomization.yaml` applies Kustomize JSON6902 patches setting `automountServiceAccountToken: false` on every Deployment, StatefulSet, Job, and CronJob, with a single documented override (`true`) for `prometheus-adapter` (it needs the mounted token to query the API server).

### Container Image Hardening Hygiene

- All 32 application `Dockerfile`s define a `HEALTHCHECK` aligned with the service's Kubernetes liveness path (`/health`, `/health/live`, or the storefront/admin root path).
- Runtime base images are pinned (`node:20-alpine`, `node:22-alpine`, `alpine:3.20`, `ghcr.io/astral-sh/uv:python3.12-bookworm-slim`, `edoburu/pgbouncer:v1.23.1-p2` for the custom PgBouncer image); the local `larekmart-base-node:latest` default in build ARGs is overridden by CI with the SHA-tagged shared base image.
- Image scans, SBOMs, signatures and attestations are produced by CI (`reusable-docker-build.yml`); verification steps are in `docs/DEVSECOPS-RUNBOOKS.md § 5`.

### Zero-Trust Network Policies

Default-deny network policies (`infrastructure/kubernetes/base/network-policies/network-policies.yaml`) enforce strict traffic segregation:

- **Default Deny**: All pod ingress and egress blocked by default.
- **Edge Segregation**: Ingress controller can only reach frontends and API Gateway.
- **Backend Isolation**: Backend microservices only accept incoming connections from the API Gateway.
- **Metadata Protection**: Egress explicitly blocks `169.254.169.254/32` to prevent Server-Side Request Forgery (SSRF) to cloud instance metadata services.

---

## 4. Secrets & Identity Management

### HashiCorp Vault & External Secrets Operator

- **Zero Plaintext Secrets**: Secrets are never committed to version control. `secret-templates.yaml` contains placeholder references only.
- **External Secrets Operator (ESO)**: Connects to HashiCorp Vault (`ClusterSecretStore` defined in `infrastructure/kubernetes/base/secrets/secret-store.yaml`) or AWS Secrets Manager via Kubernetes Workload Identity / IRSA. Per-cell Vault paths follow `production/larekmart/cells/<cell>/{database,auth,payments,cache,search,storage,analytics,security}` so each cell reads only its own credentials.
- **Secret Refresh & Rotation**: ESO refreshes synced Kubernetes Secrets hourly (`refreshInterval: 1h`); rotation is operator-driven per the schedule and procedure in `docs/DEVSECOPS-RUNBOOKS.md § 2` (inventory, rotation cadence, force-sync and rollout steps). Database credential TTL/dynamic-secret rotation is evaluated and ready as an opt-in rollout — see `docs/VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md` (Vault `database` secrets engine policy, bootstrap script `scripts/vault-configure-dynamic-db.sh`, and `VaultDynamicSecret` template not wired into base Kustomize). It is not enabled by default.
- **Least-Privilege Workload Identity**: `automountServiceAccountToken: false` is enforced cluster-wide by the Kustomize patch (documented `prometheus-adapter` exception) on top of the minimal RBAC ServiceAccounts in `infrastructure/kubernetes/base/rbac/service-accounts.yaml`.
- **Local development only**: `docker-compose.security.yml` offers an opt-in Vault dev server (`--profile vault`) for local testing — never deployed to staging or production.

---

## 5. Runtime Security & SIEM Observability

### Falco eBPF Intrusion Detection

Falco runs as a DaemonSet (`infrastructure/observability/falco/falco-daemonset.yaml`) monitoring kernel syscalls:

- **Interactive Shell Spawn**: Alerts immediately if `sh`, `bash`, or `zsh` executes inside production microservice containers.
- **Binary Directory Modifications**: Alerts on unauthorized writes to `/bin`, `/sbin`, or `/usr/bin`.
- **Metadata Probing**: Triggers critical alerts if any container attempts outbound connections to `169.254.169.254`.
- **Sensitive File Reads**: Detects unauthorized reading of `.pem`, `.key`, or `/etc/shadow` files.

### Centralized Logging & Audit Trails

- **Loki & Promtail**: Centralized log streaming with 31-day retention and chunk compression.
- **Sensitive Data Handling**: Structured logging standards prohibit passwords, tokens, `Authorization`, `Cookie`, `x-internal-secret`, API keys, and card data (`docs/DATA-PRIVACY.md § 4`); DAST phase 8 verifies error responses leak no credentials or paths. `@repo/monitoring` `Logger` enforces a key-based deny-list redactor (`redactSensitiveData`, `isSensitiveLogKey`) that replaces matching metadata and error-extra values with `[REDACTED]` before stdout/stderr output (`packages/monitoring/tests/logger-redaction.test.ts`).
- **Audit Trails**: Security-relevant events (authentication failures, rate-limit triggers, authorization rejections, admin actions) are logged at `WARN`/`ERROR` with structured fields (`userId`, `requestId`, `traceId`) and shipped to Loki. In addition, `@repo/kafka` publishes validated, PII-free security audit records to the append-only `audit.security.events` topic (365-day default retention via `KAFKA_AUDIT_RETENTION_MS`, `cleanup.policy=delete`, `min.insync.replicas=2`). The canonical Zod contract lives in `packages/types/src/audit.ts` and the producer helper (`buildSecurityAuditEvent`, `publishSecurityAuditEvent`) in `packages/kafka/src/audit.ts`; metadata is flattened to bounded primitives, credential/PII keys are dropped by the shared `@repo/monitoring` deny-list, and source IPs are stored only as SHA-256 `ipHash` digests. First wired producer: `user-service` admin status updates (`admin.user.status_updated`).

### Cloud Audit & Threat Detection (Terraform)

- **CloudTrail**: Multi-region trail with log-file validation and global service events delivered to a dedicated S3 bucket (versioned, SSE, public access blocked, TLS-only bucket policy).
- **AWS Config**: Configuration recorder and delivery channel continuously recording resource compliance into a dedicated, hardened S3 bucket.
- **GuardDuty, Security Hub, IAM Access Analyzer**: Managed threat detection (15-minute findings), aggregated compliance standards, and external-access findings.
- **EBS default encryption**: Account/region-level EBS volume encryption enforced by default.
- **VPC Flow Logs**: `ALL` traffic (60-second aggregation) delivered to CloudWatch Logs `/aws/vpc/larekmart-<env>-flow-logs`.
- **WAF logging**: Regional WAF v2 (and optional CloudFront WAF) request logs delivered to CloudWatch Logs `aws-waf-logs-larekmart-<env>` with 90-day default retention and `authorization`/`cookie` headers redacted (`modules/security/waf-logging.tf`, runbook `docs/DEVSECOPS-RUNBOOKS.md § 11`).
- **DNSSEC**: Optional Route 53 hosted-zone signing with a `us-east-1` KMS ECC_NIST_P256 key, KSK, and DS output (`modules/dns/dnssec.tf`, `dns_enable_dnssec`, runbook `docs/DEVSECOPS-RUNBOOKS.md § 11`).

Implemented in `infrastructure/terraform/modules/security/` and `infrastructure/terraform/modules/vpc/flow-logs.tf`; operational checks in `docs/DEVSECOPS-RUNBOOKS.md § 9` and `§ 11`. Runtime detection tooling evaluation and telemetry gaps are catalogued in [SECURITY-OPERATIONS-SIEM.md](./SECURITY-OPERATIONS-SIEM.md).

---

## 6. Compliance Frameworks & Governance Controls

Larekmart's DevSecOps controls map directly to major industry compliance frameworks:

| Compliance Framework | Requirement                                   | Larekmart Implementation & Control                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| :------------------- | :-------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SOC 2 Type II**    | CC6.1 - Logical Access Controls               | Clerk RS256 token verification, perimeter identity header stripping, RBAC route guards (`shouldBeAdmin`).                                                                                                                                                                                                                                                                                                                                                                     |
| **SOC 2 Type II**    | CC6.6 - Boundary Protection                   | Zero-Trust Network Policies, API Gateway reverse proxy, WAF rate limiting, SSRF metadata egress block.                                                                                                                                                                                                                                                                                                                                                                        |
| **SOC 2 Type II**    | CC6.7 - Data Transmission Encryption          | TLS 1.3 in transit, HSTS enforced, Kafka SASL/SCRAM + TLS internal streaming.                                                                                                                                                                                                                                                                                                                                                                                                 |
| **SOC 2 Type II**    | CC7.2 - Intrusion Monitoring                  | Falco eBPF runtime sensor, Prometheus security threat alerts, Grafana SIEM dashboards.                                                                                                                                                                                                                                                                                                                                                                                        |
| **ISO/IEC 27001**    | A.8.24 - Cryptography                         | RS256 JWT validation, SHA-256 HMAC quote tokens, timing-safe comparisons (`crypto.timingSafeEqual`).                                                                                                                                                                                                                                                                                                                                                                          |
| **ISO/IEC 27001**    | A.8.28 - Secure Coding                        | Automated SAST (Semgrep), DAST (`pnpm test:dast`), 100% parameterized SQL queries, zero raw string interpolations.                                                                                                                                                                                                                                                                                                                                                            |
| **GDPR**             | Article 32 - Security of Processing           | PII inventory and minimization rules (`docs/DATA-PRIVACY.md`), TLS + EBS default encryption, structured-logging prohibited-field rules enforced by the `@repo/monitoring` Logger key-based redactor (`[REDACTED]` for credential, card, and PII keys), and keyed HMAC pseudonymization plus PII-key stripping for `analytic-service` ClickHouse/PostgreSQL analytics events (`apps/analytic-service/internal/privacy/pseudonymizer.go`, secret `ANALYTICS_PSEUDONYM_SECRET`). |
| **GDPR**             | Article 17 - Right to Erasure                 | `DELETE /users/me` in `user-service` deactivates the account and emits `user.deletion_requested`; auth-service deletes the Clerk identity and cart, wishlist, review, media, support, chat, notification, and analytic consumers anonymize/erase in place (financial retention preserved). See `docs/DATA-PRIVACY.md § 6`.                                                                                                                                                    |
| **GDPR**             | Article 15/20 - Access & Portability          | `GET /api/v1/users/me/export` in `user-service` returns account, profile, addresses, preferences, and settings as a JSON attachment with explicit field picking and `no-store` caching (`docs/DATA-PRIVACY.md § 6`).                                                                                                                                                                                                                                                          |
| **CIS Kubernetes**   | 5.2.1 - Minimize Privileged Pods              | Pod Security Standards `restricted` enforced, Kyverno admission blocking privileged/root containers.                                                                                                                                                                                                                                                                                                                                                                          |
| **CIS Kubernetes**   | 5.1.3 - Service Account Token Leakage         | `automountServiceAccountToken: false` on all workload pods via Kustomize patch and ServiceAccount manifests (documented `prometheus-adapter` exception).                                                                                                                                                                                                                                                                                                                      |
| **CIS Kubernetes**   | Benchmark validation                          | kube-bench (`scripts/kube-bench.sh`, pinned `aquasec/kube-bench:v0.8.0`) after provisioning, on upgrades, and quarterly; Critical findings remediated within 7 days, others within 30 days (`docs/DEVSECOPS-RUNBOOKS.md § 6`).                                                                                                                                                                                                                                                |
| **SOC 2 Type II**    | CC7.3 - Security Event Evaluation             | CloudTrail, AWS Config, GuardDuty, Security Hub, IAM Access Analyzer, and VPC Flow Logs (`modules/security/cloud-security-baseline.tf`, `modules/vpc/flow-logs.tf`); alert runbooks in `docs/DEVSECOPS-RUNBOOKS.md § 3`.                                                                                                                                                                                                                                                      |
| **SOC 2 Type II**    | CC9.1 / A1.2 - Risk Mitigation & Availability | Multi-region DR with RPO/RTO gating (`docs/MULTI-REGION-DR.md`), hourly cell backups, restore/failover drills (`scripts/backup-restore-drill.sh`, `scripts/region-failover.sh`), continuity plan in `docs/BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md`.                                                                                                                                                                                                                    |
| **PCI DSS v4.0**     | Req 3 - Protect Stored Account Data           | No PAN/CVV stored; payment methods tokenized by Stripe (`payment-service`); databases and backups encrypted with KMS (EBS/RDS/S3); retention limits in `docs/DATA-PROTECTION-CRYPTOGRAPHY.md § 6`.                                                                                                                                                                                                                                                                            |
| **PCI DSS v4.0**     | Req 4 - Encrypt Transmission                  | TLS 1.2+ at edge/ingress (`larekmart-tls`, CloudFront `TLSv1.2_2021`), HSTS, TLS to managed data stores; Stripe webhooks validated with signature checks.                                                                                                                                                                                                                                                                                                                     |
| **PCI DSS v4.0**     | Req 6 - Secure Systems & Software             | CI gates (Semgrep/Trivy/Cosign/Kyverno), DAST, dependency scanning, no raw SQL interpolation (`docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md § 2`).                                                                                                                                                                                                                                                                                                                           |
| **PCI DSS v4.0**     | Req 10 - Log & Monitor                        | Structured logs with redaction, `audit.security.events` (PII-free, `ipHash`), WAF logs to CloudWatch Logs with header redaction, CloudTrail, Falco runtime alerts.                                                                                                                                                                                                                                                                                                            |
| **PCI DSS v4.0**     | Req 11 - Test Security Regularly              | `pnpm test:dast`, ZAP baseline (`scripts/zap-scan.sh`), quarterly external/ASV scan and annual pen test as operational obligations (outside repo).                                                                                                                                                                                                                                                                                                                            |
| **HIPAA**            | ePHI safeguards (if scope expands)            | **Not applicable today** — Larekmart does not process protected health information and has no BAA-covered data flows. If a healthcare integration is added, re-assess encryption, audit logging, and BAAs before launch.                                                                                                                                                                                                                                                      |
| **NIST CSF 2.0**     | GV - Govern                                   | Security policy (`docs/SECURITY.md`), threat model, compliance mapping, review cadence, and `pnpm verify:enterprise-security` drift gate.                                                                                                                                                                                                                                                                                                                                     |
| **NIST CSF 2.0**     | ID - Identify                                 | Asset inventory and threat register (`docs/THREAT-MODEL.md`), data classification (`docs/DATA-PROTECTION-CRYPTOGRAPHY.md`), SBOM generation.                                                                                                                                                                                                                                                                                                                                  |
| **NIST CSF 2.0**     | PR - Protect                                  | Clerk RBAC/MFA, header sanitization, Kyverno admission, NetworkPolicies, KMS encryption, secret management via Vault/ESO, backup strategy.                                                                                                                                                                                                                                                                                                                                    |
| **NIST CSF 2.0**     | DE - Detect                                   | Falco rules, Prometheus security alerts, WAF/CloudTrail/GuardDuty/Security Hub, `audit.security.events`, SIEM blueprint (`docs/SECURITY-OPERATIONS-SIEM.md`).                                                                                                                                                                                                                                                                                                                 |
| **NIST CSF 2.0**     | RS - Respond                                  | Incident severity workflow (§ 7), `security-incidents.md`, `digital-forensics.md`, `ransomware-recovery.md`, alert routing to `#larekmart-secops`.                                                                                                                                                                                                                                                                                                                            |
| **NIST CSF 2.0**     | RC - Recover                                  | RPO/RTO-gated failover, cell backups with manifests, restore drills, continuity plan (`docs/BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md`).                                                                                                                                                                                                                                                                                                                                 |

---

## 7. Incident Response Plan & Security Runbooks

### Incident Severity Levels

- **SEV-1 (Critical Breach / Active Exploitation)**: Customer PII exposed, authentication bypassed, financial ledger compromised, remote code execution. Immediate containment within 15 minutes.
- **SEV-2 (High Risk / Degraded Control)**: WAF bypass detected, elevated 401/403 attack volume, Falco shell detection alert. Response within 1 hour.
- **SEV-3 (Moderate / Vulnerability Discovered)**: High-severity CVE in dependencies, misconfigured security header, automated scanning alert. Remediation within 24 hours.

### SEV-1 Incident Response Workflow

```text
1. DETECTION ──▶ 2. TRIAGE & ISOLATE ──▶ 3. CONTAINMENT ──▶ 4. REMEDIATION ──▶ 5. POST-MORTEM
   Falco /          Verify alert;          Trigger WAF IP      Deploy hotfix;     Produce RCA report;
   Prometheus /     isolate pod via        block; revoke       rotate secrets;    update regression
   DAST alert       NetworkPolicy          Clerk sessions      verify with DAST   test suite
```

1. **Isolation**: Quarantine compromised pods by applying a network policy removing all ingress and egress permissions.
2. **Credential Invalidation**: Rotate `INTERNAL_SERVICE_SECRET`, database credentials, and invalidate active Clerk sessions via the administrative API.
3. **Forensic Analysis**: Export Falco eBPF syscall logs and Loki audit traces preserving timestamps and IP provenance; follow [runbooks/digital-forensics.md](./runbooks/digital-forensics.md) for chain of custody.
4. **Hotfix & DAST Verification**: Apply security patch, run `pnpm test:dast`, and deploy via automated GitHub Actions pipeline.
5. **Post-Mortem**: Document root cause, timeline, affected records, and implement automated regression tests.

Detailed operational runbooks (alert triage, secret rotation, CI gate remediation, image verification, kube-bench, ZAP, incident steps, GDPR breach timing) are in `docs/DEVSECOPS-RUNBOOKS.md`. Incident-specific procedures are in [runbooks/security-incidents.md](./runbooks/security-incidents.md), [runbooks/digital-forensics.md](./runbooks/digital-forensics.md), and [runbooks/ransomware-recovery.md](./runbooks/ransomware-recovery.md).

---

## 8. Disaster Recovery & Business Continuity (BC/DR)

### Service Level Objectives

- **Recovery Point Objective (RPO)**: < 5 minutes for Tier-1 transactional ledgers (`inventory_db`, `pricing_db`, `payout_db`, `order_db`).
- **Recovery Time Objective (RTO)**: < 30 minutes for checkout plane restoration; < 2 hours for full platform restoration.

### Automated Backup & Restore Protocols

```bash
# 1. Tier-1 PostgreSQL Isolated Backups
for DB in inventory_db pricing_db payout_db; do
  pg_dump -h pgbouncer -p 6432 -U postgres -d "${DB}" -Fc -Z 6 -f "/var/backups/${DB}-$(date +%Y%m%d%H%M).dump"
done

# 2. MongoDB Hashed-Sharded Orders Backup
mongodump --uri="mongodb://root:example@mongo:27017/order_db?authSource=admin" --archive="/var/backups/order_db-$(date +%Y%m%d%H%M).archive" --gzip

# 3. Restoration Verification
pg_restore -h target-host -p 5432 -U postgres -d inventory_db --clean --if-exists -j 4 /var/backups/inventory_db-latest.dump
pnpm db:status
```

All backups are encrypted at rest with AES-256 via customer-managed KMS keys and replicated cross-region to secondary disaster recovery cloud buckets.

Business impact analysis, RPO/RTO objectives, backup architecture, continuity strategies, and the ransomware recovery procedure are defined in [BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md](./BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md) with the step-by-step playbook in [runbooks/ransomware-recovery.md](./runbooks/ransomware-recovery.md).

## Hyperscale Security & Governance Evidence (M1–M6)

- **Perimeter**: `api-gateway` strips client-supplied `x-cell-id` and `x-region` alongside identity headers and injects them only from trusted routing configuration (`docs/SECURITY.md § 12`).
- **Progressive delivery**: canary promotion is gated and rollback uses immutable image tags (`docs/PROGRESSIVE-DELIVERY.md`); CI governance gates are enforced by `node scripts/verify-ci-governance.mjs`.
- **Backup & DR**: per-cell backups, `scripts/backup-restore-drill.sh`, and `scripts/region-failover.sh` back the multi-region DR runbook (`docs/MULTI-REGION-DR.md`).
- **Environment hygiene**: secrets stay out of repo; new variables are declared in `.env.example` (sensitive/optional keys commented) and local `.env` files are synced append-only without printing values (`docs/DEVELOPMENT.md`).
- **Evidence**: static verification gates run in CI; runtime-only drills and measurements are recorded under `infrastructure/evidence/` and marked `runtime-validation-required` until executed (`docs/HYPERSCALE-VALIDATION-EVIDENCE.md`).
