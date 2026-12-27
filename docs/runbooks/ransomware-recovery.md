# Runbook: Ransomware Recovery

**Scope:** active or suspected ransomware (mass file encryption, backup tampering,
ransom note, destructive malware) affecting any Larekmart workload, database, or
storage.

**Related:** [security-incidents.md](./security-incidents.md),
[digital-forensics.md](./digital-forensics.md),
[BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md](../BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md),
[DEVSECOPS-RUNBOOKS.md](../DEVSECOPS-RUNBOOKS.md), [DATA-PRIVACY.md](../DATA-PRIVACY.md)

> **Do not** pay a ransom, wipe hosts, or rebuild over evidence before the forensics
> preservation step. Assemble the incident bridge immediately (Incident Commander,
> SecOps, Platform, Privacy/Legal).

---

## 1. Detection and Declaration

1. Confirm indicators from at least two sources: Falco FIM/process alerts, unexpected
   application errors, pod crash loops, mass file-extension changes, backup CronJob
   failures, GuardDuty malware findings, or a ransom note.
2. Declare **SEV-1** (`docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md § 7`) and start a
   timed decision log (UTC timestamps, actor, action, approval).
3. Notify: Incident Commander, SecOps on-call, Platform on-call, Privacy/Legal, comms.

---

## 2. Containment

- [ ] **Quarantine workloads:** scale suspicious deployments to zero or apply a deny-all
      NetworkPolicy to the affected namespace. Do not delete pods before evidence capture.
- [ ] **Block ingress/egress:** block attacker IPs/ASNs at AWS WAF; revoke Clerk sessions
      for compromised identities via Clerk Admin API.
- [ ] **Protect backups:** verify backup PVCs and S3 backup buckets are intact; restrict
      backup credentials; capture bucket policy/versioning state. Do not overwrite existing
      backups.
- [ ] **Freeze deployments:** pause Argo CD sync and CI deploys to prevent reintroducing
      malicious artifacts.
- [ ] **Preserve memory/disk state** where feasible by snapshotting EBS volumes of affected
      nodes before termination.

---

## 3. Evidence Preservation

Follow [digital-forensics.md](./digital-forensics.md). Minimum evidence set:

- Falco alerts and raw logs (`{app="falco"}`), Loki logs for affected namespaces.
- Kubernetes audit logs (EKS control plane) and `kubectl get`/`describe`/events for
  affected objects before deletion.
- CloudTrail for credential/API abuse, VPC Flow Logs for exfiltration patterns, WAF logs
  for initial access.
- Cell backup manifests and checksums proving backup integrity.
- `audit.security.events` Kafka records for security-relevant actions.

Store evidence in an isolated, access-restricted bucket; record SHA-256 hashes in the
incident log.

---

## 4. Assess and Eradicate

- Identify the initial access vector (phishing, exposed credential, vulnerable
  dependency, misconfiguration, supply-chain).
- Determine which stores are encrypted/corrupted and which secrets were exposed (database
  passwords, `INTERNAL_SERVICE_SECRET`, Stripe keys, cloud credentials, Clerk keys).
- Rotate **all** exposed credentials per `DEVSECOPS-RUNBOOKS.md § 2`; invalidate sessions.
- Patch the root cause through CI; rebuild images from a verified commit; never restore
  from an untrusted local artifact.

---

## 5. Restore

1. Provision a clean namespace/cluster from signed images and GitOps manifests.
2. Restore the most recent **verified clean** backup that predates compromise:
   - Cell backups in `cell-backup-storage` (hourly, 7-day retention, manifests).
   - RDS snapshots / PITR (`backup_retention_period = 30` in prod).
   - Database dumps in the immutable S3 backup bucket (`terraform output backup_bucket_name`,
     Object Lock protected); access uses the MFA break-glass role
     (`terraform output backup_break_glass_role_arn`) only when retention must be bypassed.
   - S3 media from a clean version/replica.
3. Validate data integrity (`pg_restore --list`, `mongorestore --dryRun`, application
   reconciliation jobs).
4. Restore read paths first, then write paths; monitor checkout/inventory/order SLOs.
5. Do not reconnect restored workloads to the old network until containment is verified.

---

## 6. Notification and Review

- If personal data was accessed or encrypted, assess GDPR Art. 33 (72-hour regulator
  notification) with Privacy/Legal (`docs/DATA-PRIVACY.md`).
- Notify affected customers/sellers/partners per contractual and regulatory obligations.
- RCA within 72 hours; log timeline, controls that failed or succeeded, and remediation
  actions with owners and due dates.
- Update Falco rules, alerts, and this runbook; run a tabletop if the scenario was novel.

---

## 7. Post-Recovery Hardening Checks

- Confirm backup immutability/object-lock status and restore drill success.
- Verify Kyverno image verification and signature enforcement remain active.
- Verify no residual persistence (ServiceAccounts, CronJobs, Secrets, webhooks, CI tokens).
- Confirm monitoring/alerting restored and healthy.

---

## Known Gaps

- The S3 Object Lock backup bucket, bucket policy, and MFA break-glass role are defined in
  `infrastructure/terraform/modules/s3/main.tf`, but `terraform apply` and a restore-under-lock
  drill are `runtime-validation-required` (see
  [BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md § 7](../BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md)).
- This procedure is `runtime-validation-required` until exercised in a tabletop/restore
  drill.
