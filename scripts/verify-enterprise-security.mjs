import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function readRepo(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf-8");
}

function existsRepo(relPath) {
  return fs.existsSync(path.join(REPO_ROOT, relPath));
}

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`✓ ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`✗ ${name}: ${error.message}`);
  }
}

console.log("=== Enterprise Security Architecture Verification ===\n");

// 1. Enterprise security documentation exists with required sections
const enterpriseDocs = [
  "docs/THREAT-MODEL.md",
  "docs/IDENTITY-ACCESS-MANAGEMENT.md",
  "docs/SECURITY-OPERATIONS-SIEM.md",
  "docs/DATA-PROTECTION-CRYPTOGRAPHY.md",
  "docs/BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md",
];

check("enterprise security documentation files exist", () => {
  for (const doc of enterpriseDocs) {
    assert.ok(existsRepo(doc), `missing ${doc}`);
    const content = readRepo(doc);
    assert.ok(content.length > 2000, `${doc} is unexpectedly short`);
    assert.match(content, /^# /, `${doc} must start with a markdown H1`);
  }
});

check(
  "threat model contains trust boundaries and residual risk register",
  () => {
    const content = readRepo("docs/THREAT-MODEL.md");
    for (const token of [
      "## 2. Asset Inventory",
      "## 3. Trust Boundaries and Data Flows",
      "## 4. STRIDE Threat Register",
      "## 5. Residual Risk Register and Roadmap",
      "TM-01",
      "TM-26",
    ]) {
      assert.ok(content.includes(token), `THREAT-MODEL.md missing ${token}`);
    }
  },
);

check("IAM doc covers RBAC, PAM, break-glass and IdP configuration", () => {
  const content = readRepo("docs/IDENTITY-ACCESS-MANAGEMENT.md");
  for (const token of [
    "## 2. Authentication Controls",
    "## 3. Authorization Model",
    "## 4. Privileged Access Management (PAM)",
    "break-glass",
    "larekmart-rbac-hardening",
  ]) {
    assert.ok(
      content.includes(token),
      `IDENTITY-ACCESS-MANAGEMENT.md missing ${token}`,
    );
  }
  assert.equal(
    /[\u2705\u274C]/.test(content),
    false,
    "IDENTITY-ACCESS-MANAGEMENT.md must not contain emoji markers",
  );
});

check("SIEM doc matches Falco rule count and documents telemetry gaps", () => {
  const falco = readRepo("infrastructure/observability/falco/falco-rules.yaml");
  const ruleNames = [...falco.matchAll(/^- rule:\s*(.+?)\s*$/gm)].map((m) =>
    m[1].trim(),
  );
  const siem = readRepo("docs/SECURITY-OPERATIONS-SIEM.md");
  assert.ok(
    siem.includes(`**Falco DaemonSet + ${ruleNames.length} rules**`),
    "SIEM doc Falco count does not match rules file",
  );
  assert.ok(
    siem.includes(`${ruleNames.length} syscall rules`),
    "SIEM telemetry table Falco count does not match rules file",
  );
  assert.ok(
    siem.includes("## 8. Known Telemetry Gaps"),
    "SIEM doc missing known gaps section",
  );
});

// 2. Falco runtime detection rules
check(
  "Falco rules include baseline and expanded detections without duplicates",
  () => {
    const falco = readRepo(
      "infrastructure/observability/falco/falco-rules.yaml",
    );
    const ruleNames = [...falco.matchAll(/^- rule:\s*(.+?)\s*$/gm)].map((m) =>
      m[1].trim(),
    );
    assert.ok(
      ruleNames.length >= 12,
      `expected at least 12 Falco rules, found ${ruleNames.length}`,
    );
    assert.equal(
      new Set(ruleNames).size,
      ruleNames.length,
      "duplicate Falco rule names detected",
    );
    for (const required of [
      "Terminal Shell in Production Container",
      "Outbound Connection to Cloud Metadata Service",
      "Sensitive File Read in Workload",
      "Write to System Configuration Directory in Container",
      "Package Management Process in Container",
      "Network Tool Spawned from Shell in Container",
      "Container Escape Tool or Namespace Manipulation",
      "Kubernetes Service Account Token Accessed",
      "Cryptocurrency Miner Process Detected",
      "Privilege Bit Change in Container",
      "Process Ptrace or Memory Injection in Container",
    ]) {
      assert.ok(
        ruleNames.includes(required),
        `missing Falco rule: ${required}`,
      );
    }
  },
);

// 3. Kyverno RBAC hardening policy
check("Kyverno RBAC hardening policy is enforced", () => {
  const kyverno = readRepo(
    "infrastructure/kubernetes/base/security/kyverno-policies.yaml",
  );
  assert.ok(
    kyverno.includes("name: larekmart-rbac-hardening"),
    "missing larekmart-rbac-hardening policy",
  );
  for (const rule of [
    "require-serviceaccount-automount-false",
    "disallow-cluster-admin-rolebinding",
    "disallow-wildcard-role-permissions",
  ]) {
    assert.ok(kyverno.includes(rule), `missing Kyverno rule: ${rule}`);
  }
});

// 4. Terraform DNSSEC and WAF logging
check(
  "Terraform DNSSEC signing resources are defined with us-east-1 guard",
  () => {
    const dnssec = readRepo("infrastructure/terraform/modules/dns/dnssec.tf");
    for (const token of [
      "aws_kms_key",
      "ECC_NIST_P256",
      "SIGN_VERIFY",
      "aws_route53_key_signing_key",
      "aws_route53_hosted_zone_dnssec",
      '== "us-east-1"',
    ]) {
      assert.ok(dnssec.includes(token), `dnssec.tf missing ${token}`);
    }
    const dnsVars = readRepo(
      "infrastructure/terraform/modules/dns/variables.tf",
    );
    assert.ok(
      dnsVars.includes('variable "enable_dnssec"'),
      "dns module missing enable_dnssec variable",
    );
    const rootVars = readRepo("infrastructure/terraform/variables.tf");
    assert.ok(
      rootVars.includes('variable "dns_enable_dnssec"'),
      "root module missing dns_enable_dnssec variable",
    );
    const rootOutputs = readRepo("infrastructure/terraform/outputs.tf");
    assert.ok(
      rootOutputs.includes("dns_dnssec_ds_record"),
      "root outputs missing dns_dnssec_ds_record",
    );
  },
);

check("Terraform WAF logging delivers redacted logs to CloudWatch", () => {
  const wafLogging = readRepo(
    "infrastructure/terraform/modules/security/waf-logging.tf",
  );
  for (const token of [
    "aws_cloudwatch_log_group",
    "aws-waf-logs-larekmart-",
    "aws_cloudwatch_log_resource_policy",
    "delivery.logs.amazonaws.com",
    "aws_wafv2_web_acl_logging_configuration",
    "redacted_fields",
    "authorization",
    "cookie",
  ]) {
    assert.ok(wafLogging.includes(token), `waf-logging.tf missing ${token}`);
  }
  const secVars = readRepo(
    "infrastructure/terraform/modules/security/variables.tf",
  );
  assert.ok(
    secVars.includes('variable "waf_log_retention_days"'),
    "security module missing waf_log_retention_days variable",
  );
});

// 4b. Falco exporter, Promtail K8s DaemonSet and S3 Object Lock backup immutability
check(
  "Falco DaemonSet ships falco-exporter sidecar wired to ServiceMonitor and Argo CD",
  () => {
    const daemonset = readRepo(
      "infrastructure/observability/falco/falco-daemonset.yaml",
    );
    for (const token of [
      "falcosecurity/falco-exporter",
      "--gcs=unix:///run/falco/falco.sock",
      "FALCO_GRPC_ENABLED",
      "containerPort: 9376",
      "name: falco-exporter",
    ]) {
      assert.ok(
        daemonset.includes(token),
        `falco-daemonset.yaml missing ${token}`,
      );
    }
    const kustomization = readRepo(
      "infrastructure/observability/falco/kustomization.yaml",
    );
    for (const token of [
      "falco-rbac.yaml",
      "falco-service.yaml",
      "falco-rules.yaml",
    ]) {
      assert.ok(
        kustomization.includes(token),
        `falco kustomization missing ${token}`,
      );
    }
    const servicemonitor = readRepo(
      "infrastructure/kubernetes/observability/monitoring/falco-servicemonitor.yaml",
    );
    for (const token of [
      "kind: ServiceMonitor",
      "release: kube-prometheus-stack",
      "/metrics",
      "port: metrics",
    ]) {
      assert.ok(
        servicemonitor.includes(token),
        `falco-servicemonitor.yaml missing ${token}`,
      );
    }
    assert.ok(
      readRepo(
        "infrastructure/observability/falco/falco-service.yaml",
      ).includes("port: 9376"),
      "falco-service.yaml missing metrics port 9376",
    );
    assert.ok(
      readRepo(
        "infrastructure/kubernetes/observability/monitoring/kustomization.yaml",
      ).includes("falco-servicemonitor.yaml"),
      "monitoring kustomization missing falco-servicemonitor.yaml",
    );
    assert.ok(
      readRepo(
        "infrastructure/argocd/applications/observability-security.yaml",
      ).includes("infrastructure/observability/falco"),
      "Argo app observability-security missing falco path",
    );
  },
);

check(
  "Promtail Kubernetes DaemonSet ships pod logs to Loki with RBAC and NetworkPolicy",
  () => {
    const promtail = readRepo(
      "infrastructure/kubernetes/observability/logging/promtail.yaml",
    );
    for (const token of [
      "kind: DaemonSet",
      "kind: ConfigMap",
      "kubernetes_sd_configs",
      "role: pod",
      "loki/api/v1/push",
      "kind: ClusterRole",
      "kind: NetworkPolicy",
      "/var/log/pods",
    ]) {
      assert.ok(promtail.includes(token), `promtail.yaml missing ${token}`);
    }
    assert.ok(
      readRepo(
        "infrastructure/kubernetes/observability/logging/kustomization.yaml",
      ).includes("promtail.yaml"),
      "logging kustomization missing promtail.yaml",
    );
    assert.ok(
      readRepo(
        "infrastructure/argocd/applications/observability-logging.yaml",
      ).includes("infrastructure/kubernetes/observability/logging"),
      "Argo app observability-logging missing logging path",
    );
  },
);

check(
  "Terraform S3 module defines Object Lock backup bucket and MFA break-glass role",
  () => {
    const s3Main = readRepo("infrastructure/terraform/modules/s3/main.tf");
    for (const token of [
      "aws_s3_bucket_object_lock_configuration",
      "object_lock_enabled",
      "aws_s3_bucket_versioning",
      "aws_iam_role",
      "backup_break_glass",
      "aws:MultiFactorAuthPresent",
      "BypassGovernanceRetention",
      "aws_s3_bucket_policy",
    ]) {
      assert.ok(s3Main.includes(token), `modules/s3/main.tf missing ${token}`);
    }
    const s3Vars = readRepo("infrastructure/terraform/modules/s3/variables.tf");
    for (const token of [
      'variable "enable_backup_bucket"',
      'variable "backup_object_lock_mode"',
      'variable "backup_object_lock_retention_days"',
    ]) {
      assert.ok(
        s3Vars.includes(token),
        `modules/s3/variables.tf missing ${token}`,
      );
    }
    const rootOutputs = readRepo("infrastructure/terraform/outputs.tf");
    for (const token of ["backup_bucket_name", "backup_break_glass_role_arn"]) {
      assert.ok(rootOutputs.includes(token), `root outputs missing ${token}`);
    }
  },
);

// 4c. SIEM telemetry closeout: in-cluster Loki, LogQL rules, WAF exporter, findings routing
check(
  "in-cluster Loki workload, ruler config and rule ConfigMap are wired",
  () => {
    const loki = readRepo(
      "infrastructure/kubernetes/observability/logging/loki.yaml",
    );
    for (const token of [
      "kind: ConfigMap",
      "name: loki-config",
      "kind: StatefulSet",
      "grafana/loki:3.1.0",
      "ruler:",
      "alertmanager_url:",
      "ruler_storage:",
      "kind: NetworkPolicy",
    ]) {
      assert.ok(loki.includes(token), `logging/loki.yaml missing ${token}`);
    }
    const kustomization = readRepo(
      "infrastructure/kubernetes/observability/logging/kustomization.yaml",
    );
    for (const token of ["loki.yaml", "loki-rules.yaml"]) {
      assert.ok(
        kustomization.includes(token),
        `logging kustomization missing ${token}`,
      );
    }
    const composeLoki = readRepo("infrastructure/observability/loki/loki.yml");
    for (const token of ["ruler:", "ruler_storage:", "/etc/loki/rules"]) {
      assert.ok(composeLoki.includes(token), `loki.yml missing ${token}`);
    }
    const compose = readRepo("docker-compose.observability.yml");
    assert.ok(
      compose.includes(
        "./infrastructure/observability/loki/rules:/etc/loki/rules:ro",
      ),
      "observability compose missing Loki rules volume mount",
    );
  },
);

check(
  "Loki security correlation rules stay in parity with the K8s ConfigMap",
  () => {
    const canonicalPath =
      "infrastructure/observability/loki/rules/fake/security-correlation.yaml";
    const canonical = readRepo(canonicalPath);
    const alertNames = [...canonical.matchAll(/^\s*- alert:\s*(\S+)/gm)].map(
      (m) => m[1],
    );
    assert.equal(alertNames.length, 7, "expected seven LogQL rules");
    assert.ok(
      canonical.includes("tier: security"),
      "LogQL rules must carry tier: security",
    );
    const cm = readRepo(
      "infrastructure/kubernetes/observability/logging/loki-rules.yaml",
    );
    const dataStart = cm.indexOf("security-correlation.yaml: |");
    assert.ok(dataStart !== -1, "loki-rules ConfigMap missing rule data key");
    const cmBody = cm
      .slice(dataStart)
      .split("\n")
      .slice(1)
      .map((line) => (line.startsWith("    ") ? line.slice(4) : line))
      .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"))
      .join("\n")
      .trim();
    const canonicalBody = canonical
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"))
      .join("\n")
      .trim();
    assert.equal(
      cmBody,
      canonicalBody,
      "loki-rules ConfigMap drifted from canonical security-correlation.yaml",
    );
    const siem = readRepo("docs/SECURITY-OPERATIONS-SIEM.md");
    for (const name of alertNames) {
      assert.ok(siem.includes(name), `SIEM doc missing LogQL rule ${name}`);
    }
  },
);

check(
  "CloudWatch exporter for WAF metrics is wired across Compose, Prometheus, K8s, dashboards and IRSA",
  () => {
    const cfg = readRepo(
      "infrastructure/observability/cloudwatch-exporter/config.yml",
    );
    for (const token of [
      "aws_namespace: AWS/WAFV2",
      "aws_metric_name: BlockedRequests",
      "aws_metric_name: AllowedRequests",
      "aws_dimensions: [WebACL, Rule, Region]",
    ]) {
      assert.ok(
        cfg.includes(token),
        `cloudwatch-exporter config missing ${token}`,
      );
    }
    const compose = readRepo("docker-compose.observability.yml");
    for (const token of [
      "cloudwatch-exporter:",
      "prom/cloudwatch-exporter:v0.18.0",
      "infrastructure/observability/cloudwatch-exporter/config.yml",
    ]) {
      assert.ok(compose.includes(token), `compose missing ${token}`);
    }
    const prom = readRepo(
      "infrastructure/observability/prometheus/prometheus.yml",
    );
    for (const token of [
      "job_name: cloudwatch-exporter",
      "cloudwatch-exporter:9106",
    ]) {
      assert.ok(prom.includes(token), `prometheus.yml missing ${token}`);
    }
    const k8s = readRepo(
      "infrastructure/kubernetes/observability/monitoring/cloudwatch-exporter.yaml",
    );
    for (const token of [
      "kind: ServiceAccount",
      "eks.amazonaws.com/role-arn",
      "larekmart-cloudwatch-exporter",
      "kind: ServiceMonitor",
      "release: kube-prometheus-stack",
      "AWS_REGION",
      "kind: NetworkPolicy",
    ]) {
      assert.ok(
        k8s.includes(token),
        `cloudwatch-exporter.yaml missing ${token}`,
      );
    }
    assert.ok(
      readRepo(
        "infrastructure/kubernetes/observability/monitoring/kustomization.yaml",
      ).includes("cloudwatch-exporter.yaml"),
      "monitoring kustomization missing cloudwatch-exporter.yaml",
    );
    const dashboardJson = readRepo(
      "infrastructure/observability/grafana/dashboards/security-posture.json",
    );
    const dashboardsYaml = readRepo(
      "infrastructure/kubernetes/observability/monitoring/dashboards.yaml",
    );
    for (const [label, content] of [
      ["security-posture.json", dashboardJson],
      ["monitoring/dashboards.yaml", dashboardsYaml],
    ]) {
      assert.ok(
        content.includes("sum(aws_wafv2_blocked_requests_sum) by (rule)"),
        `${label} WAF panel not aligned to aws_wafv2_blocked_requests_sum`,
      );
    }
    const irsa = readRepo(
      "infrastructure/terraform/modules/security/cloudwatch-exporter-irsa.tf",
    );
    for (const token of [
      "aws_iam_role",
      "AssumeRoleWithWebIdentity",
      "system:serviceaccount:observability:cloudwatch-exporter",
      "cloudwatch:ListMetrics",
      "larekmart-cloudwatch-exporter",
      "cloudwatch_exporter_role_arn",
    ]) {
      assert.ok(
        irsa.includes(token),
        `cloudwatch-exporter-irsa.tf missing ${token}`,
      );
    }
    assert.ok(
      readRepo("infrastructure/terraform/main.tf").includes(
        "enable_cloudwatch_exporter_irsa",
      ),
      "root main.tf not wiring enable_cloudwatch_exporter_irsa",
    );
    assert.ok(
      readRepo("infrastructure/terraform/outputs.tf").includes(
        "cloudwatch_exporter_role_arn",
      ),
      "root outputs missing cloudwatch_exporter_role_arn",
    );
  },
);

check(
  "GuardDuty and Security Hub findings route via EventBridge to SNS with optional PagerDuty/Slack",
  () => {
    const tf = readRepo(
      "infrastructure/terraform/modules/security/eventbridge-security-findings.tf",
    );
    for (const token of [
      "aws_cloudwatch_event_rule",
      '"aws.guardduty"',
      "GuardDuty Finding",
      '"aws.securityhub"',
      "Security Hub Findings - Imported",
      "Normalized",
      "aws_sns_topic",
      "aws_sns_topic_policy",
      "aws:SourceAccount",
      "aws:SourceArn",
      "aws_sns_topic_subscription",
      "aws_cloudwatch_event_connection",
      "aws_cloudwatch_event_api_destination",
      "https://events.pagerduty.com/v2/enqueue",
      "events:InvokeApiDestination",
      "input_transformer",
      "security_findings_pagerduty_routing_key",
      "security_findings_slack_webhook_url",
    ]) {
      assert.ok(
        tf.includes(token),
        `eventbridge-security-findings.tf missing ${token}`,
      );
    }
    const secVars = readRepo(
      "infrastructure/terraform/modules/security/variables.tf",
    );
    for (const token of [
      'variable "enable_security_findings_routing"',
      'variable "security_findings_min_severity"',
      'variable "security_findings_pagerduty_routing_key"',
      'variable "security_findings_slack_webhook_url"',
    ]) {
      assert.ok(secVars.includes(token), `security variables missing ${token}`);
    }
    const secOutputs = readRepo(
      "infrastructure/terraform/modules/security/outputs.tf",
    );
    for (const token of [
      "security_findings_topic_arn",
      "security_findings_guardduty_rule_arn",
      "security_findings_securityhub_rule_arn",
    ]) {
      assert.ok(
        secOutputs.includes(token),
        `security outputs missing ${token}`,
      );
    }
    const rootMain = readRepo("infrastructure/terraform/main.tf");
    assert.ok(
      rootMain.includes("enable_security_findings_routing"),
      "root main.tf not wiring findings routing",
    );
    const rootVars = readRepo("infrastructure/terraform/variables.tf");
    assert.ok(
      rootVars.includes('variable "security_findings_pagerduty_routing_key"'),
      "root variables missing security_findings_pagerduty_routing_key",
    );
    assert.ok(
      rootVars.includes('variable "security_findings_slack_webhook_url"'),
      "root variables missing security_findings_slack_webhook_url",
    );
    assert.ok(
      readRepo("infrastructure/terraform/outputs.tf").includes(
        "security_findings_topic_arn",
      ),
      "root outputs missing security_findings_topic_arn",
    );
  },
);

check(
  "cell overlays enable the sharded stock gatekeeper with a dedicated second shard",
  () => {
    const cache = readRepo(
      "infrastructure/kubernetes/cells/base/cell-cache.yaml",
    );
    assert.ok(
      cache.includes("name: cell-redis-stock-shard-1"),
      "cell-cache.yaml missing cell-redis-stock-shard-1 StatefulSet/Service",
    );
    for (const cell of ["cell-a", "cell-b"]) {
      const patch = readRepo(
        `infrastructure/kubernetes/cells/overlays/${cell}/common-config-patch.yaml`,
      );
      assert.ok(
        patch.includes("REDIS_STOCK_SHARD_URLS:"),
        `${cell} common-config-patch missing REDIS_STOCK_SHARD_URLS`,
      );
      assert.ok(
        patch.includes("cell-redis-stock-shard-1") &&
          patch.includes(`larekmart-${cell}`),
        `${cell} shard URL not scoped to ${cell}`,
      );
      assert.ok(
        patch.includes("REDIS_STOCK_SHARD_WEIGHTS:"),
        `${cell} common-config-patch missing REDIS_STOCK_SHARD_WEIGHTS`,
      );
    }
    const gaps = readRepo("docs/HYPERSCALE-READINESS-GAPS.md");
    assert.ok(
      gaps.includes("Sharded stock gatekeeper enabled in cell overlays"),
      "HYPERSCALE-READINESS-GAPS.md missing closed 1.7 entry",
    );
  },
);

// 5. Compliance framework matrix coverage
check("compliance matrix covers PCI DSS v4.0, HIPAA, and NIST CSF 2.0", () => {
  const compliance = readRepo("docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md");
  for (const token of [
    "**PCI DSS v4.0**",
    "**HIPAA**",
    "**NIST CSF 2.0**",
    "GV - Govern",
    "DE - Detect",
    "RC - Recover",
    "Enterprise security documentation map",
  ]) {
    assert.ok(compliance.includes(token), `compliance doc missing ${token}`);
  }
});

// 6. Runbooks and index cross-links
check("security runbooks exist and are linked from the runbook index", () => {
  const index = readRepo("docs/runbooks/INDEX.md");
  for (const rb of [
    "security-incidents.md",
    "ransomware-recovery.md",
    "digital-forensics.md",
  ]) {
    const full = `docs/runbooks/${rb}`;
    assert.ok(existsRepo(full), `missing runbook ${full}`);
    assert.ok(index.includes(`./${rb}`), `INDEX.md missing link to ${rb}`);
  }
  const forensics = readRepo("docs/runbooks/digital-forensics.md");
  for (const token of [
    "## 2. Evidence Sources",
    "## 3. Collection Procedure",
  ]) {
    assert.ok(
      forensics.includes(token),
      `digital-forensics.md missing ${token}`,
    );
  }
  assert.ok(
    /chain of custody/i.test(forensics),
    "digital-forensics.md missing chain of custody guidance",
  );
  const ransomware = readRepo("docs/runbooks/ransomware-recovery.md");
  for (const token of [
    "## 2. Containment",
    "## 3. Evidence Preservation",
    "## 5. Restore",
  ]) {
    assert.ok(
      ransomware.includes(token),
      `ransomware-recovery.md missing ${token}`,
    );
  }
});

check("DEVSECOPS-RUNBOOKS documents DNSSEC and WAF logging operations", () => {
  const runbooks = readRepo("docs/DEVSECOPS-RUNBOOKS.md");
  assert.ok(
    runbooks.includes("## 11. DNSSEC Enablement and WAF Logging Operations"),
    "missing § 11",
  );
  assert.ok(
    runbooks.includes("dns_dnssec_ds_record"),
    "missing DS record guidance",
  );
  assert.ok(
    runbooks.includes("aws-waf-logs-larekmart-"),
    "missing WAF log group guidance",
  );
});

// 7. Relative markdown links in enterprise docs resolve
check("relative links in enterprise security docs resolve", () => {
  const filesToCheck = [
    ...enterpriseDocs,
    "docs/runbooks/INDEX.md",
    "docs/runbooks/ransomware-recovery.md",
    "docs/runbooks/digital-forensics.md",
    "docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md",
    "docs/SECURITY.md",
  ];
  for (const rel of filesToCheck) {
    const content = readRepo(rel);
    const baseDir = path.dirname(path.join(REPO_ROOT, rel));
    for (const match of content.matchAll(
      /\]\(\.{1,2}\/[^)#\s]+(?:#[^)\s]*)?\)/g,
    )) {
      const rawTarget = match[0].slice(2, -1).split("#")[0];
      if (!rawTarget || rawTarget.startsWith("http")) continue;
      const resolved = path.resolve(baseDir, rawTarget);
      assert.ok(
        fs.existsSync(resolved),
        `${rel} links to missing file: ${rawTarget}`,
      );
    }
  }
});

// 8. Package script wiring
check("package.json exposes verify:enterprise-security", () => {
  const pkg = JSON.parse(readRepo("package.json"));
  assert.ok(
    pkg.scripts && pkg.scripts["verify:enterprise-security"],
    "package.json missing verify:enterprise-security script",
  );
  const testing = readRepo("docs/TESTING.md");
  assert.ok(
    testing.includes("pnpm verify:enterprise-security"),
    "docs/TESTING.md missing verify:enterprise-security gate",
  );
});

if (failures > 0) {
  console.error(
    `\nEnterprise security verification failed with ${failures} error(s).`,
  );
  process.exit(1);
}

console.log("\nOK: Enterprise security architecture validated");
