# Runbook: Digital Forensics and Evidence Collection

**Scope:** preserving, collecting, and analyzing evidence during SEV-1/SEV-2 security
incidents (intrusion, data exfiltration, ransomware, insider misuse) without
contaminating production systems.

**Related:** [security-incidents.md](./security-incidents.md),
[ransomware-recovery.md](./ransomware-recovery.md),
[SECURITY-OPERATIONS-SIEM.md](../SECURITY-OPERATIONS-SIEM.md),
[THREAT-MODEL.md](../THREAT-MODEL.md), [DEVSECOPS-RUNBOOKS.md](../DEVSECOPS-RUNBOOKS.md)

---

## 1. Principles

1. **Preserve first** — capture volatile evidence (process lists, open connections,
   memory where feasible) before terminating pods or nodes.
2. **Chain of custody** — record for each evidence artifact: source, collector, UTC
   timestamp (start/end), method, destination, and SHA-256 hash.
3. **Least interference** — collect from live systems with read-only commands and snapshots;
   do not run untrusted binaries on affected hosts.
4. **Isolation** — store evidence in a dedicated, access-restricted bucket/prefix outside
   normal observability retention; do not delete original logs until the case closes.
5. **No sensitive data leakage** — evidence may contain PII or secrets; restrict access to
   the incident team and redact before sharing externally.

---

## 2. Evidence Sources

| Source                                | What it proves                                               | Where / how to collect                                                        |
| ------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| Falco events                          | Runtime process/file/network behavior in containers          | Falco DaemonSet logs; Loki query `{app="falco"}` (export matching time range) |
| Application logs                      | Request-level activity, auth outcomes, correlated trace IDs  | Loki (31-day retention); export JSON lines for incident window                |
| API Gateway metrics/logs              | 401/403/429 spikes, route access, rate-limit hits            | Prometheus (`http_requests_total`, `gateway_auth_failures_total`) + Loki      |
| Security audit topic                  | Admin/security actions with actor, target, `ipHash`          | Kafka `audit.security.events` (365-day retention) — consume/export read-only  |
| Kubernetes audit logs                 | API server actions: exec, secret reads, RBAC changes         | EKS control-plane `audit` log stream in CloudWatch Logs                       |
| CloudTrail                            | AWS API calls, IAM changes, key/secret access                | CloudTrail S3 bucket (multi-region trail, log-file validation)                |
| AWS Config / GuardDuty / Security Hub | Configuration drift, threat findings                         | AWS config snapshot / Security Hub findings export                            |
| VPC Flow Logs                         | Network connections, exfiltration, scanning traffic          | CloudWatch Logs `/aws/vpc/larekmart-<env>-flow-logs`                          |
| WAF logs                              | Edge requests/blocks with authorization & cookie redacted    | CloudWatch Logs `aws-waf-logs-larekmart-<env>` (90 days)                      |
| Traces                                | End-to-end request context across services/Kafka             | Tempo / OTel Collector (W3C `traceparent`)                                    |
| CI/CD logs                            | Workflow runs, secret exposure attempts, artifact provenance | GitHub Actions logs, Cosign attestations, Trivy reports, SBOMs                |
| Disk/volume snapshots                 | Filesystem, persistence, encrypted data impact               | EBS snapshot of affected node/pod PV before termination                       |
| Backup manifests/checksums            | Backup integrity and whether backups were tampered           | `cell-backup-storage` PVC manifests, S3 backup listing/versions               |

---

## 3. Collection Procedure

1. **Open the case:** record incident ID, severity, lead investigator, and scope
   (services, nodes, clusters, accounts, time window in UTC).
2. **Capture volatile runtime data (before termination):**
   - `kubectl -n <ns> get pods -o wide` and `kubectl -n <ns> describe pod <pod>`.
   - `kubectl -n <ns> logs <pod> --since-time=<UTC ISO8601> --timestamps` (all containers).
   - `kubectl get events -A --sort-by=.lastTimestamp` (export to file).
   - Node-level: snapshot the EBS volume if compromise is suspected.
   - If supported by cluster tooling, capture process/network state from a privileged
     debug container in **read-only** mode; do not install tools on the node.
3. **Capture Kubernetes API activity:** export EKS audit log stream for the window from
   CloudWatch Logs.
4. **Capture cloud and edge logs:** export CloudTrail events (S3/CloudTrail Lake),
   GuardDuty findings, Security Hub findings, VPC Flow Logs, WAF logs for the window.
5. **Capture audit and telemetry:** export Loki chunks for the window, Prometheus query
   snapshots, Kafka `audit.security.events` records, Tempo trace IDs tied to suspicious
   requests.
6. **Capture CI/CD evidence:** workflow logs, Cosign verification output, SBOMs, and
   commit/PR diffs around the suspected window.
7. **Hash and store:** compute SHA-256 for every exported artifact, write a manifest, and
   upload to the isolated evidence bucket/prefix. Record hashes in the incident log.

---

## 4. Analysis

| Question                                | Evidence to correlate                                                                |
| --------------------------------------- | ------------------------------------------------------------------------------------ |
| Initial access vector                   | WAF logs + gateway 401/403/429 + Clerk auth logs + GitHub Actions logs               |
| Lateral movement / privilege escalation | EKS audit logs (exec/port-forward/rolebindings) + Falco + NetworkPolicy/flow logs    |
| Data access or exfiltration             | VPC Flow Logs egress + DB/audit logs + S3 access logs / CloudTrail                   |
| Persistence                             | Falco FIM/binary-write rules + Kubernetes objects (CronJobs, SAs, webhooks) + IAM    |
| Supply-chain tampering                  | Cosign verification, SBOM diff, pinned Action SHA changes, Trivy/image scan results  |
| Backup tampering / ransomware           | Backup manifests, S3 version history, CloudTrail DeleteBucket/PutBucketPolicy events |
| Scope of exposed secrets                | Secret-store audit logs, CloudTrail KMS/SecretsManager events, CI logs               |

Correlation hypotheses are documented in
[SECURITY-OPERATIONS-SIEM.md § 3.3](../SECURITY-OPERATIONS-SIEM.md).

---

## 5. Reporting

- Maintain a timeline (UTC) of detections, decisions, containment actions, and evidence
  hashes.
- Provide an interim report to the Incident Commander at least every 4 hours for SEV-1.
- Final forensic report includes: scope, root cause, evidence index (with hashes), data
  impact assessment (for Privacy/Legal GDPR Art. 33), and recommendations.
- Retain evidence per legal/retention guidance; do not destroy before case closure and
  legal sign-off.

---

## 6. Known Gaps and Dependencies

- Falco runtime events are exported as `falco_events` by the `falco-exporter` sidecar
  (scraped by `falco-servicemonitor.yaml`) and shipped as logs via the Falco DaemonSet;
  metrics/log availability is `runtime-validation-required` until deployed in the target
  cluster ([SECURITY-OPERATIONS-SIEM.md § 8](../SECURITY-OPERATIONS-SIEM.md)).
- Kubernetes log shipping is defined by the Promtail DaemonSet
  (`infrastructure/kubernetes/observability/logging/promtail.yaml`, Argo app
  `observability-logging`) shipping pod logs to `loki.observability.svc.cluster.local:3100`;
  confirm the in-cluster Loki endpoint before relying on it for evidence collection.
- Memory forensics on managed EKS nodes is not automated; snapshot EBS volumes and use
  node debug tooling only when explicitly authorized.
- This runbook is `runtime-validation-required` until exercised in an incident drill.
