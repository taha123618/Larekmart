#!/usr/bin/env bash
# =============================================================================
# OWASP ZAP Baseline DAST Scan — Larekmart
# -----------------------------------------------------------------------------
# Runs the OWASP ZAP baseline (passive + safe active) scan against a running
# Larekmart target (staging API gateway or storefront) and writes HTML/JSON/MD
# reports to security/zap-reports/.
#
# Usage:
#   bash scripts/zap-scan.sh https://staging.larekmart.example
#   ZAP_TARGET_URL=http://localhost:8080 bash scripts/zap-scan.sh
#
# Environment overrides:
#   ZAP_TARGET_URL     Target URL (alternative to positional argument)
#   ZAP_IMAGE          Pinned ZAP baseline image (default below)
#   ZAP_AUTH_HEADER    Optional header for authenticated scans (NEVER logged)
#   ZAP_REPORT_DIR     Output directory (default: security/zap-reports)
#   ZAP_STDERR         Passed to ZAP's -z config (default: "-config api.disablekey=true")
#
# Exit codes: 0 = pass (or warnings only), 1 = FAIL alerts, 2 = usage/setup error.
# =============================================================================
set -euo pipefail

ZAP_IMAGE="${ZAP_IMAGE:-ghcr.io/zaproxy/zap-baseline:2.15.0}"
ZAP_TARGET_URL="${1:-${ZAP_TARGET_URL:-}}"
ZAP_REPORT_DIR="${ZAP_REPORT_DIR:-security/zap-reports}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ -z "${ZAP_TARGET_URL}" ]]; then
  echo "Usage: bash scripts/zap-scan.sh <target-url>" >&2
  echo "   or: ZAP_TARGET_URL=<target-url> bash scripts/zap-scan.sh" >&2
  exit 2
fi

if [[ ! "${ZAP_TARGET_URL}" =~ ^https?:// ]]; then
  echo "ERROR: target URL must start with http:// or https://" >&2
  exit 2
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker is required to run the ZAP baseline container." >&2
  exit 2
fi

mkdir -p "${REPO_ROOT}/${ZAP_REPORT_DIR}"
REPORT_DIR_ABS="${REPO_ROOT}/${ZAP_REPORT_DIR}"

echo "================================================================="
echo "🛡️  Larekmart OWASP ZAP Baseline DAST Scan"
echo "    Target : ${ZAP_TARGET_URL}"
echo "    Image  : ${ZAP_IMAGE}"
echo "    Reports: ${ZAP_REPORT_DIR}/"
echo "================================================================="

DOCKER_ARGS=(
  --rm
  --network host
  -v "${REPORT_DIR_ABS}:/zap/wrk:rw"
)

# Optional auth header is injected via an env-file-style entry so the value is
# never echoed to stdout or persisted in shell history by this script.
if [[ -n "${ZAP_AUTH_HEADER:-}" ]]; then
  DOCKER_ARGS+=(-e ZAP_AUTH_HEADER)
fi

set +e
docker run "${DOCKER_ARGS[@]}" "${ZAP_IMAGE}" \
  -t "${ZAP_TARGET_URL}" \
  -J zap-report.json \
  -r zap-report.html \
  -w zap-report.md \
  -I \
  -z "${ZAP_STDERR:--config api.disablekey=true}"
ZAP_EXIT=$?
set -e

case "${ZAP_EXIT}" in
  0)
    echo "✔ ZAP baseline completed with no FAIL alerts."
    ;;
  1)
    echo "✖ ZAP baseline reported FAIL alerts — review ${ZAP_REPORT_DIR}/zap-report.html" >&2
    ;;
  2)
    echo "⚠ ZAP baseline completed with WARN alerts (non-blocking). Review ${ZAP_REPORT_DIR}/zap-report.html"
    ;;
  *)
    echo "✖ ZAP baseline scan failed to complete (exit ${ZAP_EXIT})." >&2
    exit 2
    ;;
esac

echo "Reports written to: ${ZAP_REPORT_DIR}/"
exit "${ZAP_EXIT}"
