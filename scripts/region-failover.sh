#!/usr/bin/env bash
# =============================================================================
# Regional failover / rollback control (M5 multi-region DR)
#
# Promotes the passive region (eu-west-1 / cell-b) by applying the failover
# routing table, rolling the gateway, switching edge traffic, and verifying
# readiness within the declared RTO. Revert restores the active-passive table
# and returns traffic to us-east-1.
#
# Supports --dry-run so CI and operators can review every mutating command
# without a cluster. Use --skip-lag-check only with an explicit incident waiver.
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
MULTI_REGION_DIR="${ROOT_DIR}/infrastructure/kubernetes/multi-region"

ACTION="status"
PRIMARY_REGION="${PRIMARY_REGION:-us-east-1}"
TARGET_REGION="${TARGET_REGION:-eu-west-1}"
NAMESPACE="${NAMESPACE:-}"
DRY_RUN=0
SKIP_LAG_CHECK=0
MAX_REPLICATION_LAG_SECONDS="${MAX_REPLICATION_LAG_SECONDS:-60}"
RTO_TIMEOUT_SECONDS="${RTO_TIMEOUT_SECONDS:-1800}"
REPORT_PATH=""

FAILOVER_MANIFEST="${MULTI_REGION_DIR}/failover/region-routing-table.yaml"
ROLLBACK_MANIFEST="${MULTI_REGION_DIR}/failover/rollback-routing-table.yaml"
BASE_MANIFEST="${MULTI_REGION_DIR}/base/region-routing-table.yaml"
GATEWAY_DEPLOYMENT="larekmart-api-gateway"

usage() {
  cat <<'EOF'
Usage: scripts/region-failover.sh [promote|revert|status] [options]

Options:
  --dry-run                    Print mutating commands without executing them.
  --target-region <id>         Passive region to promote (default: eu-west-1).
  --namespace <ns>             Namespace of the target region cell
                               (default: larekmart-cell-b for eu-west-1).
  --skip-lag-check             Skip the pre-promotion replication lag RPO gate.
  --max-lag-seconds <n>        Allowed replication lag before promotion (default: 60).
  --rto-timeout-seconds <n>    Rollout/RTO timeout budget (default: 1800).
  --report <path>              Write the failover JSON report to a file.
  -h, --help                   Show this help.

Environment overrides:
  EDGE_TRAFFIC_SWITCH_CMD      Command that switches global DNS/edge traffic to
                               the promoted region gateway.
  TARGET_GATEWAY_URL           Health-check base URL for the promoted gateway.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    promote|revert|status) ACTION="$1"; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --target-region) TARGET_REGION="${2:?--target-region requires a value}"; shift 2 ;;
    --namespace) NAMESPACE="${2:?--namespace requires a value}"; shift 2 ;;
    --skip-lag-check) SKIP_LAG_CHECK=1; shift ;;
    --max-lag-seconds) MAX_REPLICATION_LAG_SECONDS="${2:?--max-lag-seconds requires a value}"; shift 2 ;;
    --rto-timeout-seconds) RTO_TIMEOUT_SECONDS="${2:?--rto-timeout-seconds requires a value}"; shift 2 ;;
    --report) REPORT_PATH="${2:?--report requires a value}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "$NAMESPACE" ]]; then
  case "$TARGET_REGION" in
    eu-west-1) NAMESPACE="larekmart-cell-b" ;;
    us-east-1) NAMESPACE="larekmart-cell-a" ;;
    *) NAMESPACE="larekmart-${TARGET_REGION}" ;;
  esac
fi

log() { printf '[region-failover] %s\n' "$*"; }
fail() { printf '[region-failover] ERROR: %s\n' "$*" >&2; exit 1; }

run_cmd() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '[dry-run] %s\n' "$*"
  else
    "$@"
  fi
}

require_file() {
  [[ -f "$1" ]] || fail "missing required manifest: $1"
}

validate_routes() {
  local file="$1"
  require_file "$file"
  grep -q '"mode": "active-passive"' "$file" || fail "${file} must be active-passive"
  grep -q "\"activeRegion\": \"${PRIMARY_REGION}\"" "$file" || fail "${file} activeRegion must be ${PRIMARY_REGION}"
  grep -q '"rpoSeconds"' "$file" || fail "${file} missing rpoSeconds objectives"
  grep -q '"rtoSeconds"' "$file" || fail "${file} missing rtoSeconds objectives"
}

validate_failover_manifest() {
  validate_routes "$FAILOVER_MANIFEST"
  grep -q '"enabled": true' "$FAILOVER_MANIFEST" || fail "failover manifest must enable failover"
  grep -q "\"promotedRegion\": \"${TARGET_REGION}\"" "$FAILOVER_MANIFEST" || fail "failover manifest must promote ${TARGET_REGION}"
  grep -q "\"id\": \"${TARGET_REGION}\"" "$FAILOVER_MANIFEST" || fail "target region ${TARGET_REGION} not declared"
  local failover_owners
  failover_owners="$(grep -c "\"failoverOwner\": \"${TARGET_REGION}\"" "$FAILOVER_MANIFEST" || true)"
  if [[ "${failover_owners}" -lt 8 ]]; then
    fail "failoverOwner=${TARGET_REGION} declared for only ${failover_owners} domain(s); expected all 8"
  fi
}

validate_rollback_manifest() {
  validate_routes "$ROLLBACK_MANIFEST"
  grep -q '"enabled": false' "$ROLLBACK_MANIFEST" || fail "rollback manifest must disable failover"
  if grep -q '"promotedRegion"' "$ROLLBACK_MANIFEST"; then
    fail "rollback manifest must not set promotedRegion"
  fi
}

check_replication_lag() {
  if [[ "$SKIP_LAG_CHECK" -eq 1 ]]; then
    log "Skipping replication lag gate (--skip-lag-check)"
    return
  fi
  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '[dry-run] kubectl -n %s exec statefulset/cell-postgres -- psql -U postgres -tAc "SELECT COALESCE(CEIL(EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp()))), 0)::bigint"\n' "$NAMESPACE"
    printf '[dry-run] enforce replication lag <= %ss before promotion\n' "$MAX_REPLICATION_LAG_SECONDS"
    return
  fi
  command -v kubectl >/dev/null 2>&1 || fail "kubectl is required for live failover"
  local lag
  lag="$(kubectl -n "$NAMESPACE" exec statefulset/cell-postgres -- psql -U postgres -tAc \
    "SELECT COALESCE(CEIL(EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp()))), 0)::bigint" \
    2>/dev/null | tr -d '[:space:]' || true)"
  if [[ -z "$lag" || ! "$lag" =~ ^[0-9]+$ ]]; then
    fail "unable to measure replication lag in ${NAMESPACE}; pass --skip-lag-check only with an explicit waiver"
  fi
  if (( lag > MAX_REPLICATION_LAG_SECONDS )); then
    fail "replication lag ${lag}s exceeds allowed RPO ${MAX_REPLICATION_LAG_SECONDS}s"
  fi
  log "Replication lag ${lag}s <= ${MAX_REPLICATION_LAG_SECONDS}s"
}

emit_report() {
  local action="$1" elapsed="$2" status="$3"
  local payload
  payload="$(printf '{"action":"%s","status":"%s","primaryRegion":"%s","targetRegion":"%s","namespace":"%s","failoverEnabled":%s,"maxReplicationLagSeconds":%s,"rtoTimeoutSeconds":%s,"elapsedSeconds":%s,"dryRun":%s,"generatedAt":"%s"}' \
    "$action" "$status" "$PRIMARY_REGION" "$TARGET_REGION" "$NAMESPACE" \
    "$([[ "$action" == "promote" ]] && echo true || echo false)" \
    "$MAX_REPLICATION_LAG_SECONDS" "$RTO_TIMEOUT_SECONDS" "$elapsed" \
    "$([[ "$DRY_RUN" -eq 1 ]] && echo true || echo false)" \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)")"
  log "$payload"
  if [[ -n "$REPORT_PATH" ]]; then
    if [[ "$DRY_RUN" -eq 1 ]]; then
      printf '[dry-run] write failover report to %s\n' "$REPORT_PATH"
    else
      mkdir -p "$(dirname "$REPORT_PATH")"
      printf '%s\n' "$payload" > "$REPORT_PATH"
    fi
  fi
}

check_gateway_health() {
  local base_url="$1"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '[dry-run] curl -fsS --max-time 10 %s/health/ready\n' "$base_url"
    return
  fi
  command -v curl >/dev/null 2>&1 || fail "curl is required for live health checks"
  curl -fsS --max-time 10 "${base_url}/health/ready" >/dev/null \
    || fail "gateway health check failed for ${base_url}"
  log "Gateway ready at ${base_url}"
}

switch_edge_traffic() {
  local command="${1:-}"
  if [[ -n "$command" ]]; then
    log "Switching edge traffic: ${command}"
    if [[ "$DRY_RUN" -eq 1 ]]; then
      printf '[dry-run] %s\n' "$command"
    else
      bash -c "$command"
    fi
  else
    log "EDGE_TRAFFIC_SWITCH_CMD not set; switch API DNS/edge routing manually to the target region gateway"
  fi
}

promote() {
  if [[ "$TARGET_REGION" == "$PRIMARY_REGION" ]]; then
    fail "cannot promote the active primary region ${PRIMARY_REGION}"
  fi
  validate_failover_manifest
  grep -A1 "\"id\": \"${TARGET_REGION}\"" "$FAILOVER_MANIFEST" | grep -q '"role": "passive"' \
    || fail "target region ${TARGET_REGION} must be passive before promotion"
  check_replication_lag
  local started elapsed
  started="$(date -u +%s)"
  log "Promoting passive region ${TARGET_REGION} in namespace ${NAMESPACE}"
  run_cmd kubectl apply -f "$FAILOVER_MANIFEST"
  run_cmd kubectl -n "$NAMESPACE" rollout restart "deployment/${GATEWAY_DEPLOYMENT}"
  run_cmd kubectl -n "$NAMESPACE" rollout status "deployment/${GATEWAY_DEPLOYMENT}" --timeout="${RTO_TIMEOUT_SECONDS}s"
  switch_edge_traffic "${EDGE_TRAFFIC_SWITCH_CMD:-}"
  check_gateway_health "${TARGET_GATEWAY_URL:-https://api.${TARGET_REGION}.larekmart.com}"
  elapsed=$(( $(date -u +%s) - started ))
  if (( elapsed > RTO_TIMEOUT_SECONDS )); then
    fail "failover completed in ${elapsed}s, exceeding RTO ${RTO_TIMEOUT_SECONDS}s"
  fi
  local status="completed"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    status="dry-run"
  fi
  emit_report "promote" "$elapsed" "$status"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    log "Dry-run complete for failover to ${TARGET_REGION}"
  else
    log "Failover to ${TARGET_REGION} completed in ${elapsed}s (RTO budget ${RTO_TIMEOUT_SECONDS}s)"
  fi
}

revert() {
  validate_rollback_manifest
  local started elapsed
  started="$(date -u +%s)"
  log "Reverting failover in namespace ${NAMESPACE}; returning ownership to ${PRIMARY_REGION}"
  run_cmd kubectl apply -f "$ROLLBACK_MANIFEST"
  run_cmd kubectl -n "$NAMESPACE" rollout restart "deployment/${GATEWAY_DEPLOYMENT}"
  run_cmd kubectl -n "$NAMESPACE" rollout status "deployment/${GATEWAY_DEPLOYMENT}" --timeout="${RTO_TIMEOUT_SECONDS}s"
  switch_edge_traffic "${EDGE_TRAFFIC_SWITCH_BACK_CMD:-${EDGE_TRAFFIC_SWITCH_CMD:-}}"
  check_gateway_health "${PRIMARY_GATEWAY_URL:-https://api.${PRIMARY_REGION}.larekmart.com}"
  elapsed=$(( $(date -u +%s) - started ))
  local status="completed"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    status="dry-run"
  fi
  emit_report "revert" "$elapsed" "$status"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    log "Dry-run complete for failover revert"
  else
    log "Failover reverted in ${elapsed}s"
  fi
}

status() {
  log "steady-state manifest: ${BASE_MANIFEST}"
  log "failover manifest: ${FAILOVER_MANIFEST}"
  log "rollback manifest: ${ROLLBACK_MANIFEST}"
  if [[ "$DRY_RUN" -eq 1 ]] || ! command -v kubectl >/dev/null 2>&1; then
    if [[ -f "$FAILOVER_MANIFEST" ]]; then
      grep -E '"(mode|activeRegion|enabled|promotedRegion)"' "$FAILOVER_MANIFEST" || true
    fi
    return
  fi
  local table
  table="$(kubectl -n "$NAMESPACE" get configmap region-routing-table -o jsonpath='{.data.region-routing-table\.json}')"
  printf '%s\n' "$table" | grep -E '"(mode|activeRegion|enabled|promotedRegion)"' || true
}

case "$ACTION" in
  promote) promote ;;
  revert) revert ;;
  status) status ;;
esac
