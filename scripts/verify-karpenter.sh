#!/usr/bin/env bash
# =============================================================================
# Karpenter installation & manifest validation gate
#
# Verifies that the Terraform Karpenter module (controller IRSA, node role,
# instance profile, Helm release, discovery tags) and the cluster-scoped
# NodePool / EC2NodeClass manifests stay consistent with the EKS cluster
# naming (`larekmart-eks` by default).
#
# Exit 0 = valid, non-zero = violations found.
# Usage: ./scripts/verify-karpenter.sh [repoRoot]
# =============================================================================
set -euo pipefail

REPO_ROOT="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
cd "$REPO_ROOT"

FAIL=0
fail() { echo "FAIL: $1" >&2; FAIL=1; }
ok() { echo "OK: $1"; }

TERRAFORM_DIR="infrastructure/terraform"
MODULE_DIR="$TERRAFORM_DIR/modules/karpenter"
NODEPOOL_MANIFEST="infrastructure/kubernetes/base/autoscaling/karpenter-nodepool.yaml"

for f in \
  "$MODULE_DIR/main.tf" \
  "$MODULE_DIR/variables.tf" \
  "$MODULE_DIR/outputs.tf" \
  "$TERRAFORM_DIR/main.tf" \
  "$TERRAFORM_DIR/variables.tf" \
  "$NODEPOOL_MANIFEST"; do
  [ -f "$f" ] || fail "missing required file $f"
done

if [ "$FAIL" -ne 0 ]; then
  exit 1
fi

# --- Terraform module wiring -------------------------------------------------
grep -q 'module "karpenter"' "$TERRAFORM_DIR/main.tf" \
  || fail "root main.tf does not declare module \"karpenter\""
grep -q 'enable_karpenter' "$TERRAFORM_DIR/main.tf" \
  || fail "root main.tf does not gate Karpenter with enable_karpenter"
grep -q 'enable_karpenter' "$TERRAFORM_DIR/variables.tf" \
  || fail "root variables.tf missing enable_karpenter"
grep -q 'oidc_provider_arn' "$TERRAFORM_DIR/main.tf" \
  || fail "root main.tf does not pass EKS OIDC provider ARN to Karpenter"

# Controller IRSA + least privilege
grep -q 'sts:AssumeRoleWithWebIdentity' "$MODULE_DIR/main.tf" \
  || fail "Karpenter controller role lacks IRSA trust policy"
grep -q 'system:serviceaccount:karpenter:karpenter' "$MODULE_DIR/main.tf" \
  || fail "Karpenter controller IRSA subject does not target karpenter/karpenter"
for perm in ec2:RunInstances ec2:TerminateInstances ec2:CreateLaunchTemplate eks:DescribeCluster iam:PassRole sqs:ReceiveMessage; do
  grep -q "$perm" "$MODULE_DIR/main.tf" \
    || fail "Karpenter controller policy missing $perm"
done

# Node role + instance profile naming contract used by EC2NodeClass
grep -q 'name = "${var.cluster_name}-karpenter-node"' "$MODULE_DIR/main.tf" \
  || fail "node role/instance profile naming drifted from \${cluster_name}-karpenter-node"
grep -q 'aws_iam_instance_profile" "node"' "$MODULE_DIR/main.tf" \
  || fail "Karpenter module does not create the node instance profile"
grep -q 'oci://public.ecr.aws/karpenter' "$MODULE_DIR/main.tf" \
  || fail "Karpenter controller Helm release not using official OCI chart"
grep -q 'settings.clusterName' "$MODULE_DIR/main.tf" \
  || fail "Karpenter Helm release missing settings.clusterName"
grep -q 'settings.interruptionQueue' "$MODULE_DIR/main.tf" \
  || fail "Karpenter Helm release missing settings.interruptionQueue"

# Discovery tags on VPC private subnets and EKS cluster security group
grep -q 'karpenter.sh/discovery' "$TERRAFORM_DIR/modules/vpc/main.tf" \
  || fail "VPC private subnets missing karpenter.sh/discovery tag"
grep -q 'karpenter.sh/discovery' "$TERRAFORM_DIR/modules/eks/main.tf" \
  || fail "EKS cluster security group missing karpenter.sh/discovery tag"

# --- NodePool / EC2NodeClass invariants --------------------------------------
if grep -q 'ACCOUNT_ID' "$NODEPOOL_MANIFEST"; then
  fail "EC2NodeClass still contains an ACCOUNT_ID placeholder"
fi

# NodePool and EC2NodeClass are cluster-scoped: no metadata.namespace allowed.
if awk '/^kind: (NodePool|EC2NodeClass)/{f=1} f&&/^---/{f=0} f&&/^  namespace:/{print}' "$NODEPOOL_MANIFEST" | grep -q .; then
  fail "NodePool/EC2NodeClass must not declare metadata.namespace (cluster-scoped CRDs)"
fi

grep -q 'kind: NodePool' "$NODEPOOL_MANIFEST" || fail "missing Karpenter NodePool"
grep -q 'kind: EC2NodeClass' "$NODEPOOL_MANIFEST" || fail "missing Karpenter EC2NodeClass"
grep -q 'consolidationPolicy' "$NODEPOOL_MANIFEST" || fail "NodePool missing consolidationPolicy"
grep -q 'budgets:' "$NODEPOOL_MANIFEST" || fail "NodePool missing disruption budgets"
grep -q 'expireAfter' "$NODEPOOL_MANIFEST" || fail "NodePool missing node expiry"
grep -q 'kubernetes.io/zone' "$NODEPOOL_MANIFEST" || fail "NodePool missing zone requirements"
grep -q 'karpenter.sh/capacity-type' "$NODEPOOL_MANIFEST" || fail "NodePool missing capacity-type requirement"
grep -q 'amiFamily: AL2023' "$NODEPOOL_MANIFEST" || fail "EC2NodeClass must use AL2023 AMI family"
grep -q 'httpTokens: required' "$NODEPOOL_MANIFEST" || fail "EC2NodeClass must enforce IMDSv2 (httpTokens: required)"
grep -q 'encrypted: true' "$NODEPOOL_MANIFEST" || fail "EC2NodeClass root volume must be encrypted"
grep -q 'karpenter.sh/discovery: larekmart-eks' "$NODEPOOL_MANIFEST" \
  || fail "EC2NodeClass discovery tag must match cluster_name larekmart-eks"
grep -q 'instanceProfile: larekmart-eks-karpenter-node' "$NODEPOOL_MANIFEST" \
  || fail "EC2NodeClass instanceProfile must match module instance profile name"
grep -q 'nodeClassRef' "$NODEPOOL_MANIFEST" || fail "NodePool missing nodeClassRef"

# --- Optional terraform formatting gate --------------------------------------
if command -v terraform >/dev/null 2>&1; then
  if terraform fmt -check "$MODULE_DIR" "$TERRAFORM_DIR/main.tf" "$TERRAFORM_DIR/variables.tf" "$TERRAFORM_DIR/outputs.tf" >/dev/null; then
    ok "terraform fmt -check passed for Karpenter module"
  else
    fail "terraform fmt -check failed (run: terraform fmt -recursive infrastructure/terraform)"
  fi
fi

if [ "$FAIL" -ne 0 ]; then
  echo "Karpenter validation FAILED" >&2
  exit 1
fi

ok "Karpenter Terraform module, discovery tags, NodePool and EC2NodeClass validated"
