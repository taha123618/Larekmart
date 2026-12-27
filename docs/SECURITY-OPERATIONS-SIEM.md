# Security Operations, SIEM, and SOC Blueprint

This document defines how Larekmart detects, triages, correlates, and responds to security
events. It is honest about which telemetry is wired in-repo and which integrations are
evaluated but not deployed, so the SOC operates on verified signals rather than assumed
ones.

- **Related:** [THREAT-MODEL.md](./THREAT-MODEL.md), [IDENTITY-ACCESS-MANAGEMENT.md](./IDENTITY-ACCESS-MANAGEMENT.md),
  [DATA-PROTECTION-CRYPTOGRAPHY.md](./DATA-PROTECTION-CRYPTOGRAPHY.md),
  [BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md](./BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md),
  [DEVSECOPS-RUNBOOKS.md](./DEVSECOPS-RUNBOOKS.md), [runbooks/INDEX.md](./runbooks/INDEX.md)

---

## 1. Operating Model

| Function                  | Responsibility                                                           |
| ------------------------- | ------------------------------------------------------------------------ |
| Security on-call (SecOps) | Acknowledge `tier: security` alerts, triage severity, own incident comms |
| Platform on-call          | Infrastructure remediation, scaling/isolation, restore operations        |
| Incident Commander        | SEV-1/SEV-2 coordination, decision log, stakeholder updates              |
| Engineering owner         | Root-cause fix via PR, regression tests, post-mortem action items        |
| Privacy / Legal           | GDPR Art. 33 breach assessment (72h), regulator/customer notifications   |

Alert routing (`infrastructure/observability/alertmanager/alertmanager.yml`):

- Alerts labelled `tier: security` route to `secops-incident-channel`
  (`#larekmart-secops`).
- `severity: critical` also pages via `pagerduty-critical` and posts to
  `#larekmart-critical`.
- `severity: warning` posts to `#larekmart-alerts`.
- Grouping by `alertname`, `service`, `namespace`; repeats every 4h; resolve
  notifications enabled.

Severity and incident workflow are defined in
[DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md § 7](./DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md#7-incident-response-plan--security-runbooks).
Alert-specific triage steps live in [DEVSECOPS-RUNBOOKS.md § 3](./DEVSECOPS-RUNBOOKS.md#3-security-alert-runbooks)
and [runbooks/security-incidents.md](./runbooks/security-incidents.md).

---

## 2. Telemetry Sources and Retention

| Source                    | Data                                                                                                                                     | Destination / query                                                                                                                                                              | Retention                                                            | Status                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API Gateway & services    | Structured JSON logs (`@repo/monitoring`, PII/credential redaction)                                                                      | Loki (`infrastructure/observability/loki/loki.yml`) via Promtail (`promtail/promtail.yml` Compose; `infrastructure/kubernetes/observability/logging/promtail.yaml` DaemonSet)    | 31 days (`retention_period: 744h`)                                   | Compose uses Docker discovery; **Kubernetes Promtail DaemonSet** tails `/var/log/pods` and pushes to `loki.observability.svc.cluster.local:3100` via Argo app `observability-logging`; in-cluster **Loki StatefulSet + ruler ConfigMap** shipped in `infrastructure/kubernetes/observability/logging/loki.yaml` (`runtime-validation-required` until applied to a cluster) |
| Metrics                   | `http_requests_total`, `gateway_auth_failures_total`, `gateway_rate_limit_hits_total`, `external_secrets_sync_errors_total`, SLO metrics | Prometheus + Alertmanager (`infrastructure/observability/prometheus/`)                                                                                                           | Prometheus retention (stack default)                                 | Wired for application metrics                                                                                                                                                                                                                                                                                                                                              |
| Security audit events     | `audit.security.events` (PII-free, `ipHash` only)                                                                                        | Kafka topic (`packages/kafka/src/audit.ts`, `packages/types/src/audit.ts`)                                                                                                       | 365 days (`KAFKA_AUDIT_RETENTION_MS`)                                | Wired; first emitter `user-service`                                                                                                                                                                                                                                                                                                                                        |
| Runtime intrusion (Falco) | 12 syscall rules (shell, FIM, package mgmt, network tool, escape, SA token, miner, setuid, ptrace, metadata, sensitive files)            | Falco DaemonSet → logs (`{app="falco"}`); `falco-exporter` sidecar (`:9376`) → `falco_events`                                                                                    | Loki / log backend                                                   | Rules wired (`infrastructure/observability/falco/falco-rules.yaml`); **Falco DaemonSet + `falco-exporter` sidecar** (gRPC unix socket) wired via kustomize + Argo app `observability-security`, scraped by ServiceMonitor `falco-servicemonitor.yaml`                                                                                                                      |
| Edge WAF                  | WAF v2 request logs (authorization & cookie headers redacted)                                                                            | CloudWatch Logs `aws-waf-logs-larekmart-<env>` (`modules/security/waf-logging.tf`)                                                                                               | 90 days (`waf_log_retention_days`)                                   | Terraform wired; **`cloudwatch-exporter`** (`infrastructure/observability/cloudwatch-exporter/config.yml`, Compose service, K8s Deployment + ServiceMonitor, IRSA role `larekmart-cloudwatch-exporter`) exports `aws_wafv2_blocked_requests_sum` / `aws_wafv2_allowed_requests_sum`; dashboard panel wired (`runtime-validation-required` for live AWS scrape)             |
| Cloud audit & config      | CloudTrail (multi-region, log-file validation), AWS Config, VPC Flow Logs                                                                | S3 hardened buckets; CloudWatch Logs `/aws/vpc/larekmart-<env>-flow-logs`                                                                                                        | 365 days default (`audit_log_retention_days`), VPC flow log variable | Terraform wired (`cloud-security-baseline.tf`, `vpc/flow-logs.tf`)                                                                                                                                                                                                                                                                                                         |
| Cloud threat detection    | GuardDuty findings, Security Hub findings, IAM Access Analyzer                                                                           | AWS console / Security Hub; EventBridge rules → SNS (`larekmart-<env>-security-findings`) → optional email/PagerDuty/Slack (`modules/security/eventbridge-security-findings.tf`) | AWS-managed                                                          | Terraform wired — routing rules, SNS topic + policy, and optional PagerDuty Events API v2 / Slack API destinations (`runtime-validation-required` for live AWS dispatch)                                                                                                                                                                                                   |
| EKS control plane         | `api`, `audit`, `authenticator`, `controllerManager`, `scheduler` logs                                                                   | CloudWatch Logs (EKS control-plane logging)                                                                                                                                      | Account log retention                                                | Enabled in `modules/eks/main.tf`                                                                                                                                                                                                                                                                                                                                           |
| Traces                    | W3C `traceparent` across gateway → services → Kafka → workers                                                                            | Tempo / OTel Collector (`infrastructure/observability/otel-collector/`)                                                                                                          | Tempo config                                                         | Wired for instrumented services                                                                                                                                                                                                                                                                                                                                            |
| CI/CD security            | Gitleaks, Semgrep, Trivy, Syft SBOM, Cosign, license gate, optional Snyk/SonarQube/ZAP                                                   | GitHub Actions logs + SARIF code scanning                                                                                                                                        | GitHub retention                                                     | Wired in workflows                                                                                                                                                                                                                                                                                                                                                         |

---

## 3. Detection Catalog

### 3.1 Prometheus alert rules (security tier)

Defined in `infrastructure/observability/prometheus/rules/alerts.yml` (mirrored to
`infrastructure/kubernetes/observability/monitoring/prometheusrule-platform.yaml`):

| Alert                                 | Signal                                                                     | Severity | Runbook                                                         |
| ------------------------------------- | -------------------------------------------------------------------------- | -------- | --------------------------------------------------------------- |
| `BruteForceAuthenticationDetected`    | `http_requests_total{status="401"}` > 20/s for 1m                          | critical | `DEVSECOPS-RUNBOOKS.md#auth-failure-runbook`                    |
| `AuthorizationBypassSpike`            | `http_requests_total{status="403"}` > 15/s for 1m                          | warning  | `DEVSECOPS-RUNBOOKS.md#auth-failure-runbook`                    |
| `RateLimitThresholdBreached`          | `http_requests_total{status="429"}` > 50/s for 1m                          | warning  | `DEVSECOPS-RUNBOOKS.md#rate-limit-threshold-breached`           |
| `FalcoCriticalSecurityEvent`          | `falco_events{priority="Critical"}` > 0 for 10s                            | critical | `DEVSECOPS-RUNBOOKS.md#falco-critical-security-event`           |
| `PaymentWebhookSignatureFailureSpike` | payment webhook 400 rate > 5/min                                           | critical | `DEVSECOPS-RUNBOOKS.md#payment-webhook-signature-failure-spike` |
| `SSRFMetadataAccessAttempt`           | `http_requests_total{status="400",route=~".*169\\.254\\.169\\.254.*"}` > 0 | critical | `DEVSECOPS-RUNBOOKS.md#ssrf-metadata-access-attempt`            |
| `SecretStoreSyncFailure`              | `external_secrets_sync_errors_total > 0` for 5m                            | critical | `docs/runbooks/security-incidents.md`                           |

### 3.2 Falco runtime rules

`infrastructure/observability/falco/falco-rules.yaml` (scope: `k8s.ns.name = "larekmart"`,
container only):

| Rule                                                 | Priority | Detection class / MITRE                                                         |
| ---------------------------------------------------- | -------- | ------------------------------------------------------------------------------- |
| Terminal Shell in Production Container               | CRITICAL | Interactive shell spawn (Execution)                                             |
| Write below binary dir in container                  | WARNING  | Persistence / FIM on `/bin`, `/sbin`, `/usr/bin`, `/usr/sbin`                   |
| Outbound Connection to Cloud Metadata Service        | CRITICAL | SSRF / IMDS credential access                                                   |
| Sensitive File Read in Workload                      | ALERT    | Credential access (`/etc/shadow`, `.pem`, `.key`)                               |
| Write to System Configuration Directory in Container | WARNING  | FIM on `/etc`                                                                   |
| Package Management Process in Container              | NOTICE   | Supply-chain tampering / persistence (`apt`, `dpkg`, `apk`, …)                  |
| Network Tool Spawned from Shell in Container         | CRITICAL | Reverse shell / command-and-control (`nc`, `socat`, `nmap`, …)                  |
| Container Escape Tool or Namespace Manipulation      | CRITICAL | Container escape (`nsenter`, `unshare`, `chroot`, `mount`, `kubectl`, `crictl`) |
| Kubernetes Service Account Token Accessed            | WARNING  | Credential access on projected SA tokens                                        |
| Cryptocurrency Miner Process Detected                | ALERT    | Resource abuse / impact                                                         |
| Privilege Bit Change in Container                    | ALERT    | `chmod u+s`/`g+s`/`4755` privilege escalation                                   |
| Process Ptrace or Memory Injection in Container      | ALERT    | Process injection / credential access                                           |

> Live rule tuning (false-positive suppression) is `runtime-validation-required` until
> Falco runs against production traffic.

### 3.3 Correlation scenarios (LogQL rules + analyst runbooks)

`infrastructure/observability/loki/rules/fake/security-correlation.yaml` (mirrored in
`infrastructure/kubernetes/observability/logging/loki-rules.yaml` ConfigMap) encodes
**seven LogQL alert rules** (all `tier: security`) evaluated by the Loki ruler and routed
to Alertmanager (`http://alertmanager:9093` Compose; in-cluster Alertmanager in K8s):

| LogQL rule                              | Correlation signal                                                                                                | Severity | Runbook                                              |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------- |
| `CredentialStuffingAuthFailuresInLogs`  | `{service="api-gateway", level="warn"} \|= "Authentication failed: Missing or invalid token"` > 100 in 5m         | warning  | `DEVSECOPS-RUNBOOKS.md#auth-failure-runbook`         |
| `AdminRouteAuthenticationFailureSpike`  | `{service="api-gateway", level="warn"} \|= "Authentication failed" \|= "/api/v1/admin"` > 10 in 5m                | critical | `DEVSECOPS-RUNBOOKS.md#auth-failure-runbook`         |
| `AuthorizationDeniedSpikeInLogs`        | `{service="api-gateway", level="warn"} \|= "Authorization failed"` > 25 in 5m                                     | warning  | `DEVSECOPS-RUNBOOKS.md#auth-failure-runbook`         |
| `FalcoRuntimeShellSpawnLog`             | `{app="falco"} \|= "CRITICAL:" \|= "Terminal shell spawned in container"` > 0                                     | critical | `runbooks/digital-forensics.md`                      |
| `FalcoMetadataServiceAccessLog`         | `{app="falco"} \|= "CRITICAL:" \|= "Outbound connection to cloud metadata service attempted"` > 0                 | critical | `DEVSECOPS-RUNBOOKS.md#ssrf-metadata-access-attempt` |
| `KyvernoAdmissionDeniedLog`             | `{namespace="kyverno"} \|= "admission webhook" \|= "denied"` > 0                                                  | warning  | `THREAT-MODEL.md`                                    |
| `FalcoRansomwarePrecursorFileWritesLog` | `{app="falco"} \|= "WARNING:" \|~ "File write below binary directory in container\|File integrity violation"` > 0 | critical | `runbooks/ransomware-recovery.md`                    |

Analyst hypotheses that still combine these rules with other telemetry:

1. **Credential stuffing → account takeover:** `BruteForceAuthenticationDetected` +
   high 401 volume for one IP/ASN + gateway login 200s from same IP; block at WAF and
   revoke Clerk sessions if takeover is confirmed.
2. **Exploit → shell persistence:** WAF block spike on one route + Falco
   `Terminal Shell in Production Container` or `/etc` write on the same pod; isolate pod,
   capture forensics.
3. **SSRF → IMDS theft:** NetworkPolicy block/Falco metadata rule + unusual outbound
   traffic in VPC Flow Logs + GuardDuty credential-access finding; rotate IRSA/instance
   credentials.
4. **Supply-chain compromise:** CI image signature/attestation missing (Kyverno denial) +
   new dependency in lockfile; block deployment, rebuild from verified commit.
5. **Ransomware precursor:** mass file writes/FIM + Falco binary writes + sudden backup
   deletion or GuardDuty malware finding; follow
   [BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md](./BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md).

---

## 4. Threat Intelligence

| Source                                  | Use                                                              | Integration status       |
| --------------------------------------- | ---------------------------------------------------------------- | ------------------------ |
| AWS WAF Amazon IP Reputation List       | Automatic blocking of known malicious IPs                        | Wired in WAF ACL         |
| AWS WAF Managed Rule Groups             | Common OWASP rules + known bad inputs                            | Wired in WAF ACL         |
| GuardDuty threat intelligence           | AWS-managed findings on credential abuse, crypto mining, malware | Terraform wired          |
| GitHub Advisory Database + Dependabot   | Dependency CVE detection and PRs                                 | Wired (`dependabot.yml`) |
| NVD / OSV / distro advisories via Trivy | Container/filesystem CVE scanning in CI                          | Wired in CI              |
| CISA KEV catalogue                      | Triage priority for exploited CVEs                               | Manual triage process    |
| MISP / OpenCTI / commercial TIP         | IoC sharing and enrichment                                       | Not deployed (evaluated) |

**Process:**

1. Weekly: review Dependabot, Trivy, `pnpm audit`, and CISA KEV against production
   dependency inventory; prioritize exploitable/KEV issues.
2. On incident: extract IoCs (IPs, hashes, domains, user agents) from WAF/CloudTrail/Loki;
   block at WAF/NetworkPolicy; search historical logs in Loki/CloudTrail.
3. Threat-intel platform adoption is gated on operational need (see §6).

---

## 5. Behavioral Analytics and Anomaly Detection

- **Implemented:** threshold-based rate alerts (401/403/429), Falco syscall rules,
  WAF rate-based rules, GuardDuty anomaly detection, secret-sync failure alert, webhook
  signature failure alert, seven Loki LogQL correlation rules (§3.3), and EventBridge
  routing of GuardDuty/Security Hub findings to SNS plus optional PagerDuty/Slack.
- **Not implemented:** UEBA/user-risk scoring, ML anomaly detection on API behavior,
  a commercial correlation engine (LogQL rules cover the documented correlation
  scenarios in §3.3).
- **Practical baseline (no new tooling):** Grafana dashboard
  `infrastructure/observability/grafana/dashboards/security-posture.json`
  ("Security Posture & DevSecOps SIEM") with panels for 401/403/429 rates, Falco events,
  and WAF blocks — the Falco panel is backed by `falco_events` from the `falco-exporter`
  sidecar; the WAF panel reads `sum(aws_wafv2_blocked_requests_sum) by (rule)` from the
  `cloudwatch-exporter` scrape job (`runtime-validation-required` until AWS credentials
  and the IRSA role are bound in-cluster).
- **Next step when log volume justifies it:** deploy Wazuh or Elastic Security as the
  open-source SIEM/EDR baseline, or adopt Splunk/Elastic Cloud; port the §3.3 LogQL rules
  into the chosen platform and layer UEBA on top.

---

## 6. Security Tooling Evaluation Matrix

Open-source-first at current scale; commercial tools only where compliance, coverage, or
operational burden justifies them.

| Capability                | Candidates                                              | Current state in repo                                                                                                            | Recommendation                                                                                        |
| ------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Runtime threat detection  | Falco (open source), commercial CNAPP runtime agents    | **Falco DaemonSet + 12 rules** with `falco-exporter` sidecar + ServiceMonitor                                                    | Keep Falco + exporter; evaluate commercial agent if regulatory runtime forensics needed               |
| Network IDS/IPS           | Suricata, Zeek, AWS Network Firewall, GuardDuty         | **VPC Flow Logs + WAF + NetworkPolicies + GuardDuty**; no packet IDS                                                             | Add AWS Network Firewall or Suricata at VPC edge when ingress exposure grows; not required today      |
| SIEM / log analytics      | Loki+Grafana (current), Wazuh, Elastic Security, Splunk | Loki/Promtail (Compose + K8s StatefulSet/Promtail DaemonSet) + LogQL correlation rules + Prometheus + Grafana; CloudTrail/Config | Start with Loki + CloudWatch + LogQL rules; add Wazuh/Elastic when UEBA/compliance needs exceed LogQL |
| EDR / XDR (endpoints)     | CrowdStrike Falcon, SentinelOne, OSQuery                | None deployed; endpoints outside repo scope                                                                                      | Required if production operations move to operator-managed hosts/VMs; enforce via corporate MDM       |
| Vulnerability management  | Trivy, Snyk, SonarQube, Docker Scout, Dependabot        | **Trivy (CI), pnpm audit, Dependabot wired**; Snyk/SonarQube/Scout optional jobs                                                 | Keep Trivy + Dependabot baseline; enable Snyk/SonarQube for teams with licenses                       |
| SAST / code review        | Semgrep, CodeQL, SonarQube, Claude Code Security Review | **Semgrep wired**; optional SonarQube + security.yml review jobs                                                                 | Keep Semgrep mandatory; CodeQL/SonarQube as depth layer                                               |
| DAST                      | OWASP ZAP, `pnpm test:dast`, Strix pentest workflows    | **`pnpm test:dast` wired**; ZAP baseline manual job; Strix workflow                                                              | Run ZAP against staging on release; periodic Strix external pentest                                   |
| Runtime Kubernetes audit  | Kyverno, kube-bench, kube-hunter                        | **Kyverno policies + kube-bench script**                                                                                         | Run kube-bench after cluster upgrades; keep Kyverno Enforce                                           |
| Secrets management        | HashiCorp Vault, AWS Secrets Manager, ESO               | **Vault + AWS Secrets Manager + ESO**                                                                                            | Keep; execute dynamic database credential rollout (§THREAT-MODEL P2)                                  |
| Secret scanning           | Gitleaks, Trivy secret, TruffleHog                      | **Gitleaks + Trivy secret** in CI                                                                                                | Keep full-history scan; enable pre-commit hook for developers                                         |
| Supply-chain signing/SBOM | Syft, Cosign, sigstore, Kyverno verifyImages            | **Syft CycloneDX + Cosign keyless + Kyverno verify**                                                                             | Keep; enforce signature verification for all production images                                        |
| Observability             | OpenTelemetry, Prometheus, Alertmanager, Grafana, Tempo | **Wired** (compose + manifests); Falco `falco-exporter` + `cloudwatch-exporter` ServiceMonitors wired                            | Keep; extend exporters as new AWS security signals appear                                             |
| FIM (host/container)      | Falco FIM rules, OSSEC/Wazuh, cloud-native tools        | **Falco `/etc` + binary dir rules**                                                                                              | Extend to host FIM via Wazuh/OSSEC if nodes are operator-managed                                      |
| Micro-segmentation        | Kubernetes NetworkPolicies, Istio ambient mTLS          | **Default-deny NetworkPolicies**; mTLS pilot opt-in                                                                              | Roll out workload mTLS per ADR 0008 after pilot validation                                            |

---

## 7. Audit Logging and Evidence

- **Security audit topic:** `audit.security.events` (Kafka) with schema validation
  (`packages/types/src/audit.ts`), PII-free metadata, `ipHash` of source IP, 365-day
  retention (`min.insync.replicas=2`). Any new admin/security-sensitive emitter must use
  `buildSecurityAuditEvent` / `publishSecurityAuditEvent`.
- **Cloud audit:** CloudTrail with log-file validation to a versioned, SSE, public-access-blocked,
  TLS-only bucket; AWS Config recorder into a dedicated hardened bucket.
- **Application logs:** never include passwords, bearer tokens, `Authorization`, cookies,
  `x-internal-secret`, API keys, card data, or PII (`@repo/monitoring` redactor and
  `docs/DATA-PRIVACY.md § 4`).
- **Evidence handling:** incident evidence (logs, snapshots) is preserved before
  remediation; chain-of-custody guidance in [runbooks/digital-forensics.md](./runbooks/digital-forensics.md).

---

## 8. Known Telemetry Gaps (tracked in threat model §5)

Static wiring for WAF metrics, GuardDuty/Security Hub routing, in-cluster Loki, and
LogQL correlation rules is now in-repo. The remaining items are runtime-only and must be
verified against a live cluster/AWS account:

1. `cloudwatch-exporter` scrapes `AWS/WAFV2` metrics only once the IRSA role
   (`larekmart-cloudwatch-exporter`) is applied and the ServiceAccount annotation is
   patched to the real account ID; confirm `aws_wafv2_blocked_requests_sum` in Prometheus.
2. GuardDuty/Security Hub → EventBridge → SNS/PagerDuty/Slack dispatch requires the
   Terraform security module applied with real PagerDuty routing key / Slack webhook
   values; validate an end-to-end test finding through each target.
3. The in-cluster Loki StatefulSet and ruler ConfigMap require applying the
   `observability-logging` kustomization; confirm `/ready`, rule loading, and Alertmanager
   delivery from the `loki` ruler.
4. No centralized SIEM correlation/UEBA beyond the seven LogQL rules; UEBA/user-risk
   scoring remains analyst-driven.

Each gap has a remediation owner in [THREAT-MODEL.md § 5](./THREAT-MODEL.md#5-residual-risk-register-and-roadmap).
