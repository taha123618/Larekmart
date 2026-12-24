#!/usr/bin/env bash
# =============================================================================
# Applies the repository branch protection policy to protected branches.
#
# Requires: GitHub CLI authenticated with admin rights (`gh auth status`).
# Protected branches: main, staging.
#
# Usage:
#   ./scripts/apply-branch-protection.sh [owner/repo] [--dry-run]
#
# The desired policy lives in infrastructure/ci/branch-protection.json and is
# validated by scripts/verify-ci-governance.mjs in CI.
# =============================================================================
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
POLICY_FILE="$REPO_ROOT/infrastructure/ci/branch-protection.json"
REPO="${1:-}"
DRY_RUN=0
if [ "${2:-}" = "--dry-run" ] || [ "${1:-}" = "--dry-run" ]; then
  DRY_RUN=1
fi
if [ "${1:-}" = "--dry-run" ]; then
  REPO=""
fi

if [ ! -f "$POLICY_FILE" ]; then
  echo "Policy file missing: $POLICY_FILE" >&2
  exit 1
fi

if [ -z "$REPO" ]; then
  REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
fi

for BRANCH in main staging; do
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "[dry-run] gh api -X PUT repos/${REPO}/branches/${BRANCH}/protection --input ${POLICY_FILE}"
  else
    echo "[apply] Protecting branch ${BRANCH} in ${REPO}"
    gh api -X PUT "repos/${REPO}/branches/${BRANCH}/protection" \
      --input "$POLICY_FILE" >/dev/null
    echo "OK: branch protection applied to ${BRANCH}"
  fi
done

echo "Branch protection policy applied from ${POLICY_FILE}"
