#!/usr/bin/env bash
# =============================================================================
# Automated rollback helper for Larekmart workloads
#
# Supports Argo Rollouts (abort + undo) and plain Deployments (rollout undo).
# Safe by default: prints the commands with --dry-run; real execution requires
# explicit invocation without --dry-run.
#
# Usage:
#   ./scripts/rollback-deployment.sh <service> [revision] [--namespace ns] [--dry-run]
#
# Examples:
#   ./scripts/rollback-deployment.sh larekmart-api-gateway --dry-run
#   ./scripts/rollback-deployment.sh inventory-service 3
# =============================================================================
set -euo pipefail

SERVICE="${1:-}"
if [ -z "$SERVICE" ]; then
  echo "Usage: $0 <service> [revision] [--namespace <ns>] [--dry-run]" >&2
  exit 1
fi
shift

REVISION=""
NAMESPACE="larekmart"
DRY_RUN=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --namespace|-n)
      NAMESPACE="${2:-}"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    *)
      if [ -z "$REVISION" ] && [[ "$1" =~ ^[0-9]+$ ]]; then
        REVISION="$1"
      else
        echo "Unknown argument: $1" >&2
        exit 1
      fi
      shift
      ;;
  esac
done

run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "[dry-run] $*"
  else
    echo "[exec] $*"
    "$@"
  fi
}

ROLLOUT_NAME=""
case "$SERVICE" in
  api-gateway|larekmart-api-gateway) ROLLOUT_NAME="larekmart-api-gateway" ;;
esac

if [ -n "$ROLLOUT_NAME" ] && command -v kubectl >/dev/null 2>&1; then
  if kubectl get rollout "$ROLLOUT_NAME" -n "$NAMESPACE" >/dev/null 2>&1; then
    if command -v kubectl-argo-rollouts >/dev/null 2>&1; then
      run kubectl argo rollouts abort "$ROLLOUT_NAME" -n "$NAMESPACE"
      if [ -n "$REVISION" ]; then
        run kubectl argo rollouts undo "$ROLLOUT_NAME" -n "$NAMESPACE" --to-revision "$REVISION"
      else
        run kubectl argo rollouts undo "$ROLLOUT_NAME" -n "$NAMESPACE"
      fi
      run kubectl argo rollouts status "$ROLLOUT_NAME" -n "$NAMESPACE" --timeout 5m
    else
      echo "kubectl-argo-rollouts plugin not found; aborting via CRD status patch" >&2
      run kubectl patch rollout "$ROLLOUT_NAME" -n "$NAMESPACE" \
        --type merge -p '{"spec":{"abort":true}}'
    fi
    exit 0
  fi
fi

if [ -n "$REVISION" ]; then
  run kubectl rollout undo "deployment/${SERVICE}" -n "$NAMESPACE" --to-revision="$REVISION"
else
  run kubectl rollout undo "deployment/${SERVICE}" -n "$NAMESPACE"
fi
run kubectl rollout status "deployment/${SERVICE}" -n "$NAMESPACE" --timeout=5m
