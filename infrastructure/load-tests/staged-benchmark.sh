#!/usr/bin/env bash
# =============================================================================
# Larekmart Staged Benchmark Harness
#
# Runs a staged marketplace benchmark with k6 and records infrastructure/result
# artifacts for every stage:
#
#   smoke     : 5% of Milestone-1 rates, 60s  (dry-run / CI sanity)
#   baseline  : 25% of Milestone-1 rates, 3m  (warm + baseline artifact)
#   target    : 100% of Milestone-1 rates, 5m (target-rate benchmark)
#   sustained : 100% of Milestone-1 rates, 15m + optional failure injection
#
# Each stage writes:
#   infrastructure/load-tests/results/<run-id>/<stage>-k6-summary.json
#   infrastructure/load-tests/results/<run-id>/<stage>-evidence.json
#   infrastructure/load-tests/results/<run-id>/<stage>-summary.md
#
# Usage:
#   GATEWAY_URL=https://staging-api.larekmart.com \
#   AUTH_TOKEN=... ADMIN_TOKEN=... \
#   STAGES=smoke,baseline,target,sustained \
#     ./infrastructure/load-tests/staged-benchmark.sh
#
#   # Run with failure injection during the sustained stage:
#   FAILURE_INJECTION=1 STAGES=sustained ./infrastructure/load-tests/staged-benchmark.sh
#
# Env:
#   GATEWAY_URL            target gateway (default http://localhost:8090)
#   STAGES                 comma list (default smoke,baseline,target,sustained)
#   FAILURE_INJECTION      1 to apply the chaos experiment during sustained
#   RESULT_DIR             output dir (default infrastructure/load-tests/results/<run-id>)
#   K6_SCALE_FACTOR_SMOKE  override stage scale factors if needed
# =============================================================================
set -euo pipefail

GATEWAY_URL="${GATEWAY_URL:-http://localhost:8090}"
STAGES="${STAGES:-smoke,baseline,target,sustained}"
FAILURE_INJECTION="${FAILURE_INJECTION:-0}"
K6_SCRIPT="${K6_SCRIPT:-infrastructure/load-tests/marketplace-mixed-benchmark-k6.js}"
NODE_BIN="${NODE_BIN:-node}"
NAMESPACE="${KUBECTL_NAMESPACE:-larekmart}"
RUN_ID="${BENCHMARK_RUN_ID:-$(date -u +%Y%m%dT%H%M%SZ)}"
RESULT_DIR="${RESULT_DIR:-infrastructure/load-tests/results/${RUN_ID}}"

mkdir -p "$RESULT_DIR"

K6_CMD=()
if command -v k6 >/dev/null 2>&1; then
  K6_CMD=(k6)
elif command -v docker >/dev/null 2>&1; then
  K6_CMD=(docker run --rm --network host -v "$(pwd):/work" -w /work -e GATEWAY_URL -e AUTH_TOKEN -e ADMIN_TOKEN -e SCALE_FACTOR -e DURATION -e HOT_PRODUCT_ID -e HOT_VARIANT_ID -e HOT_WAREHOUSE_ID grafana/k6:latest)
else
  echo "ERROR: neither k6 nor docker is available to run benchmarks." >&2
  exit 1
fi

stage_scale_factor() {
  case "$1" in
    smoke) echo "${K6_SCALE_FACTOR_SMOKE:-0.05}" ;;
    baseline) echo "${K6_SCALE_FACTOR_BASELINE:-0.25}" ;;
    target) echo "${K6_SCALE_FACTOR_TARGET:-1.0}" ;;
    sustained) echo "${K6_SCALE_FACTOR_SUSTAINED:-1.0}" ;;
    *) echo "0.05" ;;
  esac
}

stage_duration() {
  case "$1" in
    smoke) echo "${K6_DURATION_SMOKE:-60s}" ;;
    baseline) echo "${K6_DURATION_BASELINE:-3m}" ;;
    target) echo "${K6_DURATION_TARGET:-5m}" ;;
    sustained) echo "${K6_DURATION_SUSTAINED:-15m}" ;;
    *) echo "60s" ;;
  esac
}

apply_failure_injection() {
  if [ "$FAILURE_INJECTION" != "1" ]; then
    return 0
  fi
  echo "[harness] Applying in-load failure injection (benchmark-failure-injection)..."
  if command -v kubectl >/dev/null 2>&1; then
    kubectl apply -f infrastructure/chaos/benchmark-failure-injection.yaml || {
      echo "[harness] WARN: failure injection could not be applied (continuing without it)" >&2
      return 0
    }
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "${RESULT_DIR}/failure-injection-applied-at.txt"
  else
    echo "[harness] WARN: kubectl not found; skipping failure injection" >&2
  fi
}

clear_failure_injection() {
  if [ "$FAILURE_INJECTION" != "1" ]; then
    return 0
  fi
  if command -v kubectl >/dev/null 2>&1; then
    kubectl delete -f infrastructure/chaos/benchmark-failure-injection.yaml \
      --ignore-not-found=true >/dev/null 2>&1 || true
    echo "[harness] Failure injection cleared"
  fi
}

trap clear_failure_injection EXIT

echo "[harness] Run ID: ${RUN_ID}"
echo "[harness] Target: ${GATEWAY_URL}"
echo "[harness] Stages: ${STAGES}"
echo "[harness] Results: ${RESULT_DIR}"

PREVIOUS_EVIDENCE=""
IFS=',' read -ra STAGE_LIST <<< "$STAGES"
for raw_stage in "${STAGE_LIST[@]}"; do
  STAGE="$(echo "$raw_stage" | tr -d '[:space:]')"
  [ -z "$STAGE" ] && continue
  SCALE_FACTOR="$(stage_scale_factor "$STAGE")"
  DURATION="$(stage_duration "$STAGE")"
  SUMMARY_FILE="${RESULT_DIR}/${STAGE}-k6-summary.json"
  LOG_FILE="${RESULT_DIR}/${STAGE}-k6.log"

  echo ""
  echo "[harness] === Stage: ${STAGE} (SCALE_FACTOR=${SCALE_FACTOR}, DURATION=${DURATION}) ==="

  if [ "$STAGE" = "sustained" ] && [ "$FAILURE_INJECTION" = "1" ]; then
    (
      sleep "${FAILURE_INJECTION_DELAY_SECONDS:-120}"
      apply_failure_injection
    ) > "${LOG_FILE}.injection" 2>&1 &
    INJECTION_PID=$!
  fi

  set +e
  SCALE_FACTOR="$SCALE_FACTOR" DURATION="$DURATION" "${K6_CMD[@]}" run \
    --summary-export "$SUMMARY_FILE" \
    -e GATEWAY_URL="$GATEWAY_URL" \
    -e SCALE_FACTOR="$SCALE_FACTOR" \
    -e DURATION="$DURATION" \
    -e AUTH_TOKEN="${AUTH_TOKEN:-}" \
    -e ADMIN_TOKEN="${ADMIN_TOKEN:-}" \
    -e HOT_PRODUCT_ID="${HOT_PRODUCT_ID:-99999}" \
    -e HOT_VARIANT_ID="${HOT_VARIANT_ID:-flash-sale-v1}" \
    -e HOT_WAREHOUSE_ID="${HOT_WAREHOUSE_ID:-pk_khi_01}" \
    "$K6_SCRIPT" > "$LOG_FILE" 2>&1
  K6_EXIT=$?
  set -e

  if [ "$STAGE" = "sustained" ] && [ "${INJECTION_PID:-}" != "" ]; then
    wait "$INJECTION_PID" 2>/dev/null || true
    unset INJECTION_PID
  fi

  echo "[harness] k6 exit=${K6_EXIT} (log: ${LOG_FILE})"

  INJECTION_DESC=""
  if [ "$STAGE" = "sustained" ] && [ "$FAILURE_INJECTION" = "1" ]; then
    INJECTION_DESC="benchmark-failure-injection (api-gateway pod-kill during sustained load)"
  fi

  COLLECT_ARGS=(
    "scripts/collect-benchmark-evidence.mjs"
    "--stage" "$STAGE"
    "--run-id" "$RUN_ID"
    "--out" "$RESULT_DIR"
    "--k6-summary" "$SUMMARY_FILE"
  )
  if [ -n "$INJECTION_DESC" ]; then
    COLLECT_ARGS+=("--failure-injection" "$INJECTION_DESC")
  fi
  if [ -n "$PREVIOUS_EVIDENCE" ] && [ -f "$PREVIOUS_EVIDENCE" ]; then
    COLLECT_ARGS+=("--baseline" "$PREVIOUS_EVIDENCE")
  fi

  set +e
  "$NODE_BIN" "${COLLECT_ARGS[@]}"
  COLLECT_EXIT=$?
  set -e
  echo "[harness] evidence collector exit=${COLLECT_EXIT}"

  PREVIOUS_EVIDENCE="${RESULT_DIR}/${STAGE}-evidence.json"

  if [ "$COLLECT_EXIT" -eq 2 ]; then
    echo "[harness] ABORT: inventory invariant violation detected in stage ${STAGE}" >&2
    exit 2
  fi
  if [ "$K6_EXIT" -ne 0 ]; then
    echo "[harness] WARN: k6 thresholds failed in stage ${STAGE} (see ${LOG_FILE})" >&2
  fi
done

echo ""
echo "[harness] Staged benchmark complete. Artifacts: ${RESULT_DIR}"
ls -1 "$RESULT_DIR"
