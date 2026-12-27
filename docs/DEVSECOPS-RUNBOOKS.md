# DevSecOps Operational Runbooks — Larekmart

Operational runbooks for the security controls implemented across Larekmart's CI/CD
pipelines, Kubernetes cluster, Terraform baseline, and container images.

**Conventions**

- Never print, copy, or commit secret values. Use placeholders (`YOUR_API_KEY`).
- Anything that has not been executed against a live cluster or registry is marked
  `runtime-validation-required`. Static gates (`scripts/verify-*.mjs`,
  `scripts/verify-karpenter.sh`, `node scripts/verify-ci-governance.mjs`) are the only
  checks validated in-repo.
- Related docs: `docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md` (architecture),
  `docs/DATA-PRIVACY.md` (GDPR / PII), `docs/SECURITY.md` (application security),
  `docs/MULTI-REGION-DR.md` and `docs/PROGRESSIVE-DELIVERY.md` (DR / rollback).

---

## 1. Secure Local Setup

1. Copy `.env.example` to `.env` and fill values locally. `.env` is gitignored and
   must never contain real production credentials. Example files contain placeholders
   only (`YOUR_*`).
2. Security tooling (optional, local only — binds to `127.0.0.1`):
   ```bash
   pnpm trivy:up                                   # Trivy server, token via TRIVY_TOKEN
   docker compose -f docker-compose.security.yml --profile vault up -d   # Vault dev ONLY
   ```
   `vault-dev` runs Vault in `-dev` mode with in-memory storage. Never deploy it to
   staging or production; managed Vault is consumed through the External Secrets
   Operator (`ClusterSecretStore` defined in
   `infrastructure/kubernetes/base/secrets/secret-store.yaml`).
3. Run the application DAST suite before pushing:
   ```bash
   pnpm test:dast
   node scripts/verify-ci-governance.mjs
   ```
4. Pre-push static checks: `pnpm lint`, `pnpm check-types`, `pnpm test`.

---

## 2. Secrets Inventory & Rotation Schedule

Vault KV paths follow the per-cell layout used by the ExternalSecrets
(`infrastructure/kubernetes/cells/overlays/cell-{a,b}/external-secret.yaml`):
`production/larekmart/cells/<cell>/<domain>`. ESO refreshes targets every `1h`
(`refreshInterval: "1h"`).

| Secret                                                   | Vault path (`.../cells/<cell>/...`) | Consumer                                       | Rotation                                            |
| -------------------------------------------------------- | ----------------------------------- | ---------------------------------------------- | --------------------------------------------------- |
| `INTERNAL_SERVICE_SECRET`                                | `security`                          | API Gateway ↔ services (`x-internal-secret`)  | Quarterly, and immediately after any suspected leak |
| `POSTGRES_PASSWORD`                                      | `database`                          | PostgreSQL workloads, services, PgBouncer      | Quarterly / incident                                |
| `POSTGRES_READ_REPLICA_PASSWORD`                         | `database`                          | Read-replica connections                       | Quarterly / incident                                |
| `MYSQL_PASSWORD`                                         | `database`                          | MySQL-backed services                          | Quarterly / incident                                |
| `MONGODB_URI`, `MONGODB_CART_URI`                        | `database`                          | Order / cart MongoDB connections               | Quarterly / incident (URI embeds credentials)       |
| `REDIS_PASSWORD`                                         | `cache`                             | Caches, rate limiting, sockets                 | Quarterly / incident                                |
| `OPENSEARCH_INITIAL_ADMIN_PASSWORD`                      | `search`                            | Search cluster admin                           | Quarterly / incident                                |
| `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`                 | `storage`                           | Object storage / media                         | Quarterly / incident                                |
| `CLICKHOUSE_PASSWORD`                                    | `analytics`                         | Analytics warehouse                            | Quarterly / incident                                |
| `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY`              | `auth`                              | Token verification (`CLERK_JWT_KEY` RS256)     | On incident; per Clerk dashboard guidance           |
| `STRIPE_SECRET_KEY`                                      | `payments`                          | payment-service                                | On incident; per Stripe dashboard                   |
| `STRIPE_WEBHOOK_SECRET`                                  | `payments`                          | payment-service webhook signature verification | 90 days / on incident (Stripe rolling secrets)      |
| `SNYK_TOKEN` (GitHub Actions secret)                     | n/a (repo secret)                   | `.github/workflows/security.yml` Snyk job      | Quarterly / incident                                |
| `SONAR_TOKEN`, `SONAR_HOST_URL` (GitHub Actions secrets) | n/a (repo secret)                   | `.github/workflows/security.yml` SonarQube job | Quarterly / incident (per SonarQube token policy)   |

GitHub Actions uses ephemeral `GITHUB_TOKEN`; Cosign signing is **keyless** (OIDC →
Sigstore), so there is no long-lived signing key to rotate.

**Rotation procedure**

1. Write the new value to Vault (never via shell history or chat):
   `vault kv put secret/production/larekmart/cells/cell-a/database postgres_password=...`
   (existing sibling keys must be preserved — fetch → `vault kv patch`).
2. Force ESO sync: `kubectl -n <namespace> annotate externalsecret larekmart-external-secrets force-sync=$(date +%s) --overwrite`
   (or wait up to the 1h refresh interval).
3. Verify sync status only: `kubectl -n <namespace> get externalsecret larekmart-external-secrets -o jsonpath='{.status.conditions}'`.
4. Roll workloads that cache credentials: `kubectl -n <namespace> rollout restart deployment/<service>`
   and confirm `kubectl rollout status`.
5. For `INTERNAL_SERVICE_SECRET`, roll the API Gateway and all services in the same
   change window (the header is compared timing-safely; mixed values cause `401`/`403`).
6. Record the rotation in the compliance evidence log (date, scope, actor) — never the value.

**Suspected compromise**: rotate first, investigate second. Revoke Clerk sessions,
roll Stripe keys/webhook secret, rotate database passwords, then follow §8.

---

## 3. Security Alert Runbooks

Alerts live in `infrastructure/observability/prometheus/rules/alerts.yml`
(`security_threats` group). Grafana/Prometheus URLs in `docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md`.

### Auth Failure Runbook

<a id="auth-failure-runbook" name="auth-failure-runbook"></a>

Triggers: `BruteForceAuthenticationDetected` (>20 × `401`/s for 2m, critical),
`AuthorizationBypassSpike` (>15 × `403`/s, warning).

1. Inspect API Gateway logs in Loki: source IP distribution, target paths, user agents.
2. Confirm `api-gateway` strips client-supplied identity headers before forwarding
   (`x-user-id`, `x-user-role`, `x-session-claims`, `x-internal-secret`, `x-cell-id`, `x-region`).
3. If distributed credential stuffing: block offending IPs/ASNs at the edge WAF/Cloudflare,
   tighten the relevant rate-limit tier (auth endpoints `max: 5 / 60s`), verify `429` rates.
4. If a single account is targeted: notify the account owner, force Clerk session
   revocation, review account activity.
5. For `403` spikes: inspect route/role pairs (customer/seller hitting admin routes) and
   Clerk JWT validation logs — suspect token tampering or an authorization regression.
6. Post-incident: add a DAST regression case to `apps/api-gateway/tests/security/dast-runner.ts`.

### BruteForceAuthenticationDetected

<a id="brute-force-authentication-detected" name="brute-force-authentication-detected"></a>

See [Auth Failure Runbook](#auth-failure-runbook). Severity: critical. Containment target: 15 minutes.

### AuthorizationBypassSpike

<a id="authorization-bypass-spike" name="authorization-bypass-spike"></a>

See [Auth Failure Runbook](#auth-failure-runbook). Severity: warning. Escalate to SEV-1 if a
route bypass is confirmed.

### RateLimitThresholdBreached

<a id="rate-limit-threshold-breached" name="rate-limit-threshold-breached"></a>

1. Check Redis rate-limit keys and `429` spike sources; confirm keys derive from verified
   `userId` or trusted client IP (`TRUST_PROXY` aware), never client headers.
2. Distinguish bot/crawler traffic from a flash-sale spike (notify demand planning if legitimate).
3. Block abusive sources at WAF; verify legitimate checkout traffic is not throttled.

### FalcoCriticalSecurityEvent

<a id="falco-critical-security-event" name="falco-critical-security-event"></a>

1. Open Falco alerts in Loki (`{app="falco"}`) — identify container, pod, node, syscall.
2. Interactive shell / binary-dir write / metadata probe inside a production container is
   treated as compromise until proven otherwise.
3. Isolate: apply the quarantine NetworkPolicy (no ingress/egress) to the pod, or
   `kubectl scale deployment/<service> --replicas=0` if actively exploited.
4. Preserve evidence: export Falco logs, pod logs (`kubectl logs --previous`), node audit logs.
5. Follow §8 Incident Response (credential rotation, hotfix, verification, post-mortem).

### PaymentWebhookSignatureFailureSpike

<a id="payment-webhook-signature-failure-spike" name="payment-webhook-signature-failure-spike"></a>

1. Confirm `STRIPE_WEBHOOK_SECRET` in Vault/ExternalSecret matches the Stripe endpoint.
2. Inspect incoming webhook headers/sources; do not log payload secrets.
3. If tampering/replay is suspected: rotate the webhook secret in Stripe, update Vault,
   force ESO sync, roll `payment-service`, and verify signature checks use timing-safe comparison.

### SSRFMetadataAccessAttempt

<a id="ssrf-metadata-access-attempt" name="ssrf-metadata-access-attempt"></a>

1. Identify caller (pod, IP, route) from logs; check whether a user-controlled URL field
   reached the requesting service.
2. Confirm NetworkPolicy egress denies `169.254.169.254/32`; verify the pod is not running
   with an over-broad IAM role.
3. Fix input validation / SSRF allowlisting in the owning service, add DAST (phase 5/7) case.

### Other platform alerts

For availability alerts (`ServiceDown`, `HighErrorRate`, `PodCrashLooping`, `KafkaConsumerLag`,
`PostgresDown`, etc.) see the remediation text in each alert's `annotations.description` in
`infrastructure/observability/prometheus/rules/alerts.yml`.

---

## 4. CI/CD Security Gate Runbook

Workflows: `ci.yml` (quality gates), `devsecops-pipeline.yml` (security), `security.yml`
(Claude review / dependency audit / Snyk / SonarQube / Trivy / Docker Scout), `reusable-docker-build.yml` (build, scan, sign), `staging.yml`,
`production.yml`. All action versions are pinned to full SHAs; all jobs have `timeout-minutes`.

| Failing job                                | What failed                                                                        | Remediation                                                                                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `secret-scanning`                          | Gitleaks or Trivy FS secret scan found a credential                                | Revoke/rotate the key first, remove from code/history, add placeholder to `.env.example`                                              |
| `sast-scanning`                            | Semgrep `--error` found a finding                                                  | Fix the code or record a reviewed, justified suppression; never blanket-disable rules                                                 |
| `sonarqube-scan` (optional, needs secrets) | SonarQube quality gate / scan failed                                               | Fix new code smells, bugs, or vulnerabilities in SonarQube; verify `SONAR_TOKEN`/`SONAR_HOST_URL` secrets if the job ran unexpectedly |
| `dependency-audit`                         | `pnpm audit --audit-level=high` or Trivy FS vuln scan                              | Upgrade/patch the dependency via lockfile change; no `--force` blanket ignores                                                        |
| `iac-security`                             | Trivy config found a K8s/Terraform misconfiguration                                | Fix the manifest/module; re-run `trivy config` locally                                                                                |
| `dast-security`                            | `pnpm test:dast` failed one of the 8 OWASP phases                                  | Fix the route/middleware regression and add/keep the DAST case                                                                        |
| `sbom-and-container-hardening`             | Syft SBOM, Trivy image scan, or `cosign sign-blob` failed                          | Inspect the log; for base-image CVEs rebuild on a patched tag; for signing verify OIDC perms (`id-token: write`, `permissions`)       |
| `license-compliance`                       | A dependency license is outside the allowlist                                      | Replace the dependency or get legal approval and update the allowlist in the workflow with review                                     |
| `docker-build` (reusable)                  | Build, Trivy CRITICAL scan, Cosign sign/attest failed                              | Fix the Dockerfile/scan finding; signing requires `id-token: write` and `packages: write`                                             |
| `zap-baseline` (manual dispatch)           | `scripts/zap-scan.sh` returned exit 1 (FAIL alerts)                                | Triage alerts in `security/zap-reports/zap-report.html`, fix or accept with justification                                             |
| `verify-ci-governance.mjs`                 | A governance invariant broke (required contexts, `continue-on-error`, docs tokens) | Restore the invariant; do not weaken the check                                                                                        |

Deployment approvals: staging and production deployments run only after CI + security
gates pass and are gated by protected environments / branch protection
(`docs/CI-CD.md`, `scripts/apply-branch-protection.sh`). Rollback: `scripts/rollback-deployment.sh`.

---

## 5. Container Image Signing & Verification

`reusable-docker-build.yml` builds multi-arch (`linux/amd64,linux/arm64`) images with
`provenance: mode=max`, generates a CycloneDX SBOM (Syft), scans with Trivy, then signs
keyless (Sigstore Fulcio/Rekor via GitHub OIDC) and attaches an SBOM attestation.

Verify (runtime-validation-required — requires images pushed by CI):

```bash
# Signature
cosign verify ghcr.io/<owner>/larekmart/<service>:<sha> \
  --certificate-identity-regexp='https://github.com/<owner>/<repo>/.github/workflows/reusable-docker-build.yml@refs/heads/(main|staging)' \
  --certificate-oidc-issuer='https://token.actions.githubusercontent.com'

# SBOM attestation
cosign verify-attestation ghcr.io/<owner>/larekmart/<service>:<sha> \
  --type cyclonedx \
  --certificate-identity-regexp='https://github.com/<owner>/<repo>/.github/workflows/reusable-docker-build.yml@refs/heads/(main|staging)' \
  --certificate-oidc-issuer='https://token.actions.githubusercontent.com'
```

Cluster admission: Kyverno `ClusterPolicy larekmart-image-signing`
(`infrastructure/kubernetes/base/security/kyverno-policies.yaml`) enforces signature
verification for `ghcr.io/taha123618/larekmart/*` images in Enforce mode.

**If a pod is rejected for signature failure:** confirm the workflow ran on `main`/`staging`
and completed the signing step, confirm the deployed digest is the signed digest, and
never bypass with a mutable tag. Policy changes (including the owner/registry reference or
the attested workflow subject list) require a security-reviewed PR.

---

## 6. CIS Kubernetes Benchmark Runbook

<a id="cis-kubernetes-benchmark-runbook" name="cis-kubernetes-benchmark-runbook"></a>

Run kube-bench after initial cluster provisioning, after every control-plane/node upgrade,
and quarterly. This is an operational check and is **not** run in CI
(`runtime-validation-required`).

```bash
bash scripts/kube-bench.sh
# Optional: force a benchmark or context
KUBE_BENCH_ARGS="--benchmark <benchmark>" KUBE_CONTEXT=<ctx> bash scripts/kube-bench.sh
```

The script applies a pinned `aquasec/kube-bench:v0.8.0` Job in the `kube-bench`
namespace (pod-security labelled `privileged` because kube-bench requires host access),
captures the report to `security/kube-bench/` (gitignored), and deletes the Job.

Remediation SLAs: **Critical/High findings 7 days**, Medium/Low **30 days**. Record findings
and fixes in the compliance evidence log. Documented exceptions (e.g. managed control plane
controls owned by the cloud provider on EKS) must cite the provider responsibility boundary.

---

## 7. OWASP ZAP Baseline DAST Runbook

The in-repo DAST suite (`pnpm test:dast`) tests the gateway perimeter logic. External
HTTP scanning with OWASP ZAP is available on demand:

```bash
# Against a running local/staging target (requires Docker; pinned ZAP image)
bash scripts/zap-scan.sh https://staging.example.invalid
```

Or manually dispatch `.github/workflows/devsecops-pipeline.yml` with the
`zap_target_url` input (never dispatch against production).

- Exit `0`: no FAIL alerts. Exit `2`: warnings only (non-blocking). Exit `1`: FAIL alerts.
- Reports: `security/zap-reports/zap-report.{html,json,md}` (gitignored).
- Triage FAIL alerts: confirm whether the control is genuinely missing, fix in code/infra,
  or record an accepted risk with owner and expiry.
- Status: `runtime-validation-required` until executed against a deployed staging target.

---

## 8. Incident Response Runbook

Severity and workflow are defined in `docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md § 7`.

1. **Detect** — alert fires (Prometheus/Grafana/Falco/GuardDuty/Security Hub).
2. **Triage** — verify alert, identify affected service/namespace/data; classify SEV-1/2/3.
3. **Contain** — quarantine pod (NetworkPolicy) or scale down; block source at WAF;
   revoke Clerk sessions; rotate exposed secrets (§2).
4. **Analyse** — Loki logs, trace IDs, Falco events, CloudTrail (once cloud baseline is applied),
   Kubernetes audit logs, CI/Actions logs.
5. **Eradicate** — fix root cause via PR; all CI/security gates must pass; no direct cluster edits.
6. **Recover** — progressive rollout (canary → percentage → 100%), watch SLOs; rollback with
   `scripts/rollback-deployment.sh` if health degrades.
7. **Review** — post-mortem within 48h; add regression tests (DAST/unit); update this runbook.
8. **Notify** — for personal-data breaches follow GDPR Art. 33 (72h) in `docs/DATA-PRIVACY.md`.

---

## 9. Cloud Security Baseline Operations (Terraform)

Implemented in `infrastructure/terraform/modules/security/cloud-security-baseline.tf` and
`infrastructure/terraform/modules/vpc/flow-logs.tf` (apply via the normal Terraform workflow,
never console edits):

- Multi-region CloudTrail with log-file validation → dedicated S3 bucket (versioned, SSE, public access blocked, TLS-only bucket policy).
- AWS Config recorder + delivery channel → dedicated S3 bucket.
- GuardDuty detector (15-min findings), Security Hub (default standards), IAM Access Analyzer, EBS default encryption.
- VPC Flow Logs (`ALL` traffic, 60s aggregation) → CloudWatch Logs `/aws/vpc/larekmart-<env>-flow-logs`.

Operational checks (`runtime-validation-required` until applied to an AWS account):

1. `terraform plan` shows only additive resources; review before apply.
2. After apply: confirm CloudTrail is logging (`aws cloudtrail get-trail-status`), GuardDuty
   findings reach Security Hub, Config shows compliant resources, flow logs appear in the log group.
3. Triage GuardDuty/Security Hub findings by severity; document in the incident/compliance log.
4. Toggle variables exist for environments that must defer a control (`enable_*` flags default `true`).

---

## 10. Runtime Validation Matrix

| Control                                                        | Verified in-repo (static) | Runtime validation                                           |
| -------------------------------------------------------------- | :-----------------------: | ------------------------------------------------------------ |
| CI governance (`verify-ci-governance.mjs`), YAML parse         |            ✔             | —                                                            |
| Kustomize base/overlays build, Helm lint, `terraform validate` |            ✔             | —                                                            |
| Kyverno policy syntax                                          |   ✔ (YAML/apply-time)    | Cluster admission behavior (`runtime-validation-required`)   |
| Cosign signing/attestation, Trivy image scan                   |   ✔ (workflow config)    | First CI run on `main`/`staging`                             |
| ZAP baseline (`scripts/zap-scan.sh`)                           |   ✔ (syntax + guards)    | Run against staging target                                   |
| kube-bench CIS (`scripts/kube-bench.sh`)                       |   ✔ (syntax + guards)    | Run against cluster after provisioning/upgrade               |
| Terraform cloud security baseline                              | ✔ (`terraform validate`) | `terraform apply` in target account                          |
| Falco, GuardDuty, Security Hub, Loki/Prometheus alerts         |      config present       | Live alerts drill (`docs/HYPERSCALE-VALIDATION-EVIDENCE.md`) |
| DNSSEC signing, WAF log delivery                               | ✔ (`terraform validate`) | `terraform apply` + DNS resolver validation (§ 11)           |

---

## 11. DNSSEC Enablement and WAF Logging Operations

### 11.1 DNSSEC (Route 53)

Terraform resources live in `infrastructure/terraform/modules/dns/dnssec.tf`; the
feature is gated by `dns_enable_dnssec` (default `false`) and requires
`create_zone = true`. The KMS key (`ECC_NIST_P256`, `SIGN_VERIFY`) and hosted zone
signing are created in `us-east-1`; a precondition fails the plan if the module is
applied in any other region.

Enablement procedure:

1. Set `dns_enable_dnssec = true` in the target environment's tfvars and run
   `terraform plan` — confirm only additive resources (`aws_kms_key.dnssec`,
   `aws_kms_alias.dnssec`, `aws_route53_key_signing_key.main`,
   `aws_route53_hosted_zone_dnssec.main`).
2. `terraform apply`; read the DS record from the `dns_dnssec_ds_record` output
   (`key_tag`, `digest_algorithm`, `digest_type`, `digest`).
3. Publish the DS record at the domain registrar (or parent zone). Without the DS
   record, validating resolvers treat the zone as unsigned.
4. Verify: `dig +dnssec <domain> DNSKEY` returns DNSKEY records, and
   `delv @1.1.1.1 <domain> A` reports no validation failure (requires `dig`/`delv`).
   This verification is `runtime-validation-required` until applied.
5. **Rotation:** before rotating the KSK, publish the new DS record at the registrar
   and wait for propagation, then switch the key and remove the old DS record. Do not
   delete the KMS key until the old DS record is removed from the registrar.
6. **Disablement:** set `dns_enable_dnssec = false`, remove the DS record at the
   registrar first, then apply so the key can be scheduled for deletion
   (`deletion_window_in_days = 7`).

### 11.2 WAF logging (AWS WAF v2)

Implemented in `infrastructure/terraform/modules/security/waf-logging.tf`:

- CloudWatch log group `aws-waf-logs-larekmart-<env>` with retention
  `waf_log_retention_days` (default `90`).
- Resource policy `larekmart-waf-logging-<env>` allowing only
  `delivery.logs.amazonaws.com` from the current account to write to this group.
- Logging configurations for the regional Web ACL and (when
  `enable_cloudfront_waf = true`) the CloudFront Web ACL, with `authorization` and
  `cookie` headers redacted.

Operational checks:

1. `terraform plan`/`apply`; then generate test traffic (including a blocked request)
   and confirm log streams appear in `aws-waf-logs-larekmart-<env>`.
2. Query with CloudWatch Logs Insights, for example:
   `fields @timestamp, action, terminatingRuleId, httpRequest.uri, httpRequest.clientIp | filter action = "BLOCK" | sort @timestamp desc | limit 50`.
3. Confirm `authorization` and `cookie` headers are redacted in stored events.
4. Adjust `waf_log_retention_days` per compliance requirements and re-apply.
5. WAF v2 metrics are exported to Prometheus by `cloudwatch-exporter`
   (`infrastructure/observability/cloudwatch-exporter/config.yml`, Compose service,
   K8s Deployment + ServiceMonitor + IRSA role `larekmart-cloudwatch-exporter`) as
   `aws_wafv2_blocked_requests_sum` / `aws_wafv2_allowed_requests_sum`. Confirm the
   scrape target is `UP` and dashboard panel "WAF Blocked Malicious Requests (by Rule)"
   shows `rule` series; CloudWatch data lags up to ~10 minutes, so use range queries
   (`runtime-validation-required` until the IRSA annotation carries the real account ID).

See also: [THREAT-MODEL.md](./THREAT-MODEL.md) (TM-01, TM-02),
[SECURITY-OPERATIONS-SIEM.md](./SECURITY-OPERATIONS-SIEM.md) § 2,
[DATA-PROTECTION-CRYPTOGRAPHY.md](./DATA-PROTECTION-CRYPTOGRAPHY.md) § 4.
