# Business Continuity, Disaster Recovery, and Ransomware Recovery

This document defines how Larekmart keeps critical commerce flows running through
outages and how the organization detects, contains, and recovers from ransomware. It
aligns with [MULTI-REGION-DR.md](./MULTI-REGION-DR.md) and
[DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md § 8](./DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md)
and references the same recovery scripts and backup assets.

- **Related:** [THREAT-MODEL.md](./THREAT-MODEL.md),
  [SECURITY-OPERATIONS-SIEM.md](./SECURITY-OPERATIONS-SIEM.md),
  [DATA-PROTECTION-CRYPTOGRAPHY.md](./DATA-PROTECTION-CRYPTOGRAPHY.md),
  [runbooks/ransomware-recovery.md](./runbooks/ransomware-recovery.md),
  [runbooks/digital-forensics.md](./runbooks/digital-forensics.md),
  [runbooks/INDEX.md](./runbooks/INDEX.md)

---

## 1. Business Impact Analysis

| Capability                   | Impact if unavailable                      | Criticality      | Recovery priority |
| ---------------------------- | ------------------------------------------ | ---------------- | ----------------- |
| Storefront browsing & search | Revenue loss, brand damage                 | High             | P2                |
| Checkout & payment capture   | Direct revenue blockage, order loss        | Critical         | P1                |
| Inventory reservation        | Oversell, fulfilment errors                | Critical         | P1                |
| Order & ledger integrity     | Financial misstatement, disputes           | Critical         | P1                |
| Returns, refunds, payouts    | Seller/customer trust, regulatory exposure | High             | P2                |
| Admin & seller operations    | Operational control loss                   | High             | P2                |
| Support & chat               | Customer service degradation               | Medium           | P3                |
| Analytics, recommendations   | Personalization loss only                  | Low              | P4                |
| CI/CD & GitOps deployment    | Cannot ship fixes during incident          | High (during IR) | P2                |

---

## 2. Objectives (RPO / RTO)

Service-level recovery objectives are data-ownership driven and declared in the
gateway routing table (`dataOwnership` / `RegionRouter.getObjectives(domain)`), verified
by `scripts/verify-multi-region.mjs`:

| Domain      | RPO  | RTO   | Replication mechanism                    |
| ----------- | ---- | ----- | ---------------------------------------- |
| `orders`    | 60s  | 900s  | MongoDB replica set (async)              |
| `payments`  | 30s  | 600s  | PostgreSQL streaming replication (async) |
| `inventory` | 30s  | 900s  | PostgreSQL streaming replication (async) |
| `catalog`   | 120s | 600s  | PostgreSQL streaming replication (async) |
| `users`     | 60s  | 600s  | PostgreSQL streaming replication (async) |
| `finance`   | 30s  | 1800s | Double-entry ledger reconciliation       |
| `search`    | 300s | 1200s | OpenSearch snapshot restore              |
| `media`     | 300s | 900s  | Cross-region object storage replication  |

Cross-region failover is scripted in `scripts/region-failover.sh` (fail-closed when
measured replication lag exceeds the domain RPO gate or when failover exceeds the RTO
budget). Recovery of a single cell is isolated from other cells; each cell owns its
database and backup volume.

---

## 3. Backup Architecture

| Asset                        | Method                                                                  | Frequency        | Retention             | Verification                                   |
| ---------------------------- | ----------------------------------------------------------------------- | ---------------- | --------------------- | ---------------------------------------------- |
| Cell PostgreSQL              | `pg_dump` in `cell-postgres-backup` CronJob → `cell-backup-storage` PVC | Hourly (UTC :15) | 7 days                | `pg_restore --list` after write; JSON manifest |
| Cell MongoDB                 | `mongodump --oplog --archive --gzip` → same PVC                         | Hourly (UTC :45) | 7 days                | Archive presence + manifest                    |
| Legacy/VM PostgreSQL & Mongo | Ansible `db_backup` role → S3 with `aws:kms`                            | Daily 02:00      | 30 days               | Operator restore drill                         |
| RDS PostgreSQL               | Automated RDS snapshots, production `backup_retention_period = 30`      | Managed          | 30 days               | AWS-managed; verify in account                 |
| Media S3                     | Versioning (when enabled) + optional cross-region replication           | Continuous       | Per versioning config | Replication status check                       |
| Kubernetes state             | GitOps (Argo CD) + Terraform state                                      | On change        | Repository history    | CI validation                                  |
| Secrets                      | Vault / AWS Secrets Manager (backup strategy owned by the secret store) | Continuous       | Vendor-managed        | Annual restore verification                    |

Key scripts:

- `scripts/backup-restore-drill.sh --dry-run` validates restore plans without touching a
  cluster.
- `scripts/region-failover.sh promote|revert --dry-run` validates failover/rollback.
- RPO/RTO definitions live in the routing table and are enforced by
  `RegionRouter` and the failover script.

All backups should be treated as **offline/immutable from the perspective of production
workloads**: cell backup jobs run with read-only root filesystems and non-root users,
and credentials scoped to dump/upload only.

---

## 4. Ransomware Threat Scenarios

| Scenario                                 | Precursor signals                                                                    | Primary controls                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Credential theft → database encryption   | GuardDuty credential findings, unusual admin logins, Falco SA-token access           | Clerk MFA, IRSA least privilege, no static cloud keys, break-glass procedure, `automountServiceAccountToken: false` |
| Container compromise → lateral movement  | Falco shell/escape/reverse-shell/miner rules, network anomalies                      | PSS restricted, NetworkPolicies (default deny, metadata block), Kyverno admission, signed images                    |
| Supply-chain backdoor in CI              | Unsigned/unattested image, unexpected dependency change, Cosign verification failure | Cosign keyless signing, Kyverno image verification, SBOM attestation, pinned Actions, Trivy                         |
| Backup destruction / extortion           | Backup CronJob failures, PVC deletion attempts, S3 lifecycle tampering               | Separate backup PVCs, S3 versioning, least-privilege IAM, CloudTrail logging                                        |
| Data exfiltration before encryption      | Mass read/export volume, unusual egress in VPC Flow Logs, WAF anomalies              | Rate limiting, log redaction, VPC Flow Logs, GuardDuty, audit topics                                                |
| Ransom note / file extension mass change | Falco FIM write bursts, application errors, pod crash loops                          | Detection via Falco & logs, incident isolation, restore from backups                                                |

---

## 5. Ransomware Response Playbook (Summary)

Full step-by-step procedure: [runbooks/ransomware-recovery.md](./runbooks/ransomware-recovery.md).

1. **Detect & declare** — confirm anomalous encryption/FIM/backup tampering; declare SEV-1;
   open incident bridge and decision log.
2. **Isolate** — quarantine affected pods/namespaces (NetworkPolicy deny-all), scale down
   compromised workloads, block attacker IPs/identities at WAF and Clerk; **do not** wipe
   evidence.
3. **Preserve evidence** — snapshot volumes/logs, export Falco/Loki/CloudTrail/EKS audit
   logs to an isolated bucket; follow [runbooks/digital-forensics.md](./runbooks/digital-forensics.md).
4. **Assess blast radius** — identify encrypted/corrupted stores, accessed credentials, and
   whether backups are intact (check manifests and restore-verify a sample).
5. **Eradicate** — rebuild from immutable signed images, rotate all credentials (DB,
   internal secret, Stripe, Clerk sessions, cloud keys), patch root cause through CI.
6. **Restore** — restore from the most recent verified clean backup **before** reconnecting
   workloads to the network; validate data integrity; bring up read paths before write paths.
7. **Report** — GDPR Art. 33 notification within 72h if personal data is affected
   ([DATA-PRIVACY.md](./DATA-PRIVACY.md)); notify regulators/customers per obligations.
8. **Post-incident** — RCA within 72h, control improvements, tabletop update.

---

## 6. Continuity Strategies by Failure Mode

| Failure                         | Strategy                                                                                                               |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Single pod/container failure    | Multi-replica deployments, readiness/liveness probes, PDBs, rolling restarts                                           |
| Zone/AZ failure                 | Multi-AZ RDS in prod, zone-spread node pools, Karpenter replacement                                                    |
| Region failure                  | Multi-region failover with RPO/RTO gating (`scripts/region-failover.sh`), DNS failover records (`modules/dns/main.tf`) |
| Database corruption             | PITR (RDS), hourly cell backups, restore drill, reconciliation jobs                                                    |
| Kafka broker / consumer failure | Strimzi multi-broker, DLQ isolation, outbox replay, consumer lag alerts                                                |
| Secrets manager outage          | ESO cached K8s Secrets with hourly refresh; pods continue on last synced secret                                        |
| CI/CD compromise                | GitOps revert, image signature enforcement, rebuild from verified commit                                               |
| Supply-chain attack             | SBOM + attested builds, Trivy/Dependabot, pinned toolchain, provenance verification                                    |
| Observability outage            | Local metric/log buffers, multi-source evidence (CloudTrail, WAF logs)                                                 |
| Ransomware                      | Offline-verifiable backups, isolate-and-restore playbook, immutable images                                             |

---

## 7. Gaps and Hardening Roadmap

| Gap                                                        | Priority | Recommendation                                                                                                                                                                                |
| ---------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backup Object Lock restore drill not yet executed          | P1       | Terraform defines an immutable backup bucket (`modules/s3/main.tf`: Object Lock, versioning, break-glass-only delete policy); run `terraform apply` and a restore-under-lock drill against it |
| Cell backup PVC has no documented cross-region replication | P1       | Confirm storage-layer replication (e.g. EBS snapshots / S3 backups) and test restore in secondary region                                                                                      |
| No automated restore verification job                      | P2       | Schedule periodic `scripts/backup-restore-drill.sh` against a disposable namespace and record results under `infrastructure/evidence/`                                                        |
| Backup encryption for cell PVCs relies on storage defaults | P2       | Ensure underlying storage class uses KMS encryption                                                                                                                                           |
| Ransomware tabletop exercise not yet executed              | P2       | Run quarterly tabletop; record outcome and runbook updates                                                                                                                                    |
| Backups not air-gapped                                     | P3       | Evaluate a separate AWS account / S3 bucket with restricted cross-account access for backup copies                                                                                            |

---

## 8. Validation and Review

- Static checks: `pnpm verify:enterprise-security`, `node scripts/verify-slo-and-chaos.mjs`,
  `node scripts/verify-multi-region.mjs`, `bash scripts/backup-restore-drill.sh --dry-run`,
  `bash scripts/region-failover.sh promote --dry-run`.
- Runtime drills (marked `runtime-validation-required` until executed in a real
  environment): full restore in a clean namespace, cross-region failover, ransomware
  tabletop, backup immutability test.
- Review cadence: at least annually and after any major architecture, data store, or DR
  change; results recorded under `infrastructure/evidence/`.
