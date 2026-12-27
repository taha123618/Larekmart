#!/usr/bin/env bash
# =============================================================================
# Backup & restore drill (M5 multi-region DR)
#
# Runs the cell backup CronJobs, restores the resulting dump into an ephemeral
# scratch datastore, verifies core invariants, measures observed RPO/RTO, and
# emits a JSON report. --dry-run validates the manifests and prints the exact
# plan without requiring a cluster or fabricating measurements.
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
BACKUP_MANIFEST="${ROOT_DIR}/infrastructure/kubernetes/cells/base/cell-backup.yaml"

NAMESPACE="${NAMESPACE:-larekmart-cell-a}"
COMPONENT="${COMPONENT:-all}"
DRY_RUN=0
REPORT_PATH=""
RPO_OBJECTIVE_SECONDS="${RPO_OBJECTIVE_SECONDS:-3600}"
RTO_OBJECTIVE_SECONDS="${RTO_OBJECTIVE_SECONDS:-1800}"
STAMP="$(date -u +%Y%m%d%H%M%S)"
WORK_DIR=""
PG_STATUS="skipped"
PG_RPO="null"
PG_RTO="null"
PG_VIOLATIONS="null"
PG_PASSED="true"
MONGO_STATUS="skipped"
MONGO_RPO="null"
MONGO_RTO="null"
MONGO_COLLECTIONS="null"
MONGO_PASSED="true"
OVERALL_PASSED="true"

usage() {
  cat <<'EOF'
Usage: scripts/backup-restore-drill.sh [options]

Options:
  --dry-run                    Validate backup manifests and print the restore
                               plan; do not contact a cluster or write reports.
  --namespace <ns>             Cell namespace (default: larekmart-cell-a).
  --component <name>           postgres | mongodb | all (default: all).
  --rpo-seconds <n>            Maximum allowed backup age (default: 3600).
  --rto-seconds <n>            Maximum allowed restore + verify duration
                               (default: 1800).
  --report <path>              Write the drill JSON report to a file.
  -h, --help                   Show this help.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --namespace) NAMESPACE="${2:?--namespace requires a value}"; shift 2 ;;
    --component) COMPONENT="${2:?--component requires a value}"; shift 2 ;;
    --rpo-seconds) RPO_OBJECTIVE_SECONDS="${2:?--rpo-seconds requires a value}"; shift 2 ;;
    --rto-seconds) RTO_OBJECTIVE_SECONDS="${2:?--rto-seconds requires a value}"; shift 2 ;;
    --report) REPORT_PATH="${2:?--report requires a value}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$COMPONENT" in
  postgres|mongodb|all) ;;
  *) echo "Unsupported --component: $COMPONENT" >&2; exit 2 ;;
esac

log() { printf '[backup-restore-drill] %s\n' "$*"; }
fail() { printf '[backup-restore-drill] ERROR: %s\n' "$*" >&2; exit 1; }

run_cmd() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '[dry-run] %s\n' "$*"
  else
    "$@"
  fi
}

cleanup() {
  if [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]; then
    rm -rf "$WORK_DIR"
  fi
}
trap cleanup EXIT

validate_backup_manifests() {
  [[ -f "$BACKUP_MANIFEST" ]] || fail "missing backup manifest: ${BACKUP_MANIFEST}"
  for token in \
    "kind: PersistentVolumeClaim" \
    "name: cell-backup-storage" \
    "name: cell-postgres-backup" \
    "name: cell-mongodb-backup" \
    "pg_dumpall" \
    "gzip -f" \
    "mongodump" \
    "mongorestore" \
    "-mtime +7 -delete";
  do
    grep -q -- "$token" "$BACKUP_MANIFEST" || fail "backup manifest missing token: ${token}"
  done
}

print_plan() {
  log "dry-run plan for namespace ${NAMESPACE} component=${COMPONENT}"
  log "objectives: RPO <= ${RPO_OBJECTIVE_SECONDS}s, RTO <= ${RTO_OBJECTIVE_SECONDS}s"
  if [[ "$COMPONENT" == "postgres" || "$COMPONENT" == "all" ]]; then
    printf '[dry-run] kubectl -n %s create job --from=cronjob/cell-postgres-backup postgres-drill-%s\n' "$NAMESPACE" "$STAMP"
    printf '[dry-run] kubectl -n %s wait --for=condition=complete job/postgres-drill-%s --timeout=%ss\n' "$NAMESPACE" "$STAMP" "$RTO_OBJECTIVE_SECONDS"
    printf '[dry-run] kubectl -n %s cp <backup-pod>:/backup/postgres/<latest>.sql.gz <workdir>/postgres.sql.gz\n' "$NAMESPACE"
    printf '[dry-run] kubectl -n %s run pg-restore-drill-%s --image=postgres:16-alpine --env=POSTGRES_HOST_AUTH_METHOD=trust\n' "$NAMESPACE" "$STAMP"
    printf '[dry-run] kubectl -n %s cp <workdir>/postgres.sql.gz pg-restore-drill-%s:/tmp/restore.sql.gz\n' "$NAMESPACE" "$STAMP"
    printf '[dry-run] kubectl -n %s exec pg-restore-drill-%s -- sh -c "gunzip -c /tmp/restore.sql.gz | psql -U postgres -v ON_ERROR_STOP=1 postgres"\n' "$NAMESPACE" "$STAMP"
    printf '[dry-run] verify restored databases, check inventory_items breakdown invariant == 0 violations\n'
    printf '[dry-run] kubectl -n %s delete pod pg-restore-drill-%s\n' "$NAMESPACE" "$STAMP"
  fi
  if [[ "$COMPONENT" == "mongodb" || "$COMPONENT" == "all" ]]; then
    printf '[dry-run] kubectl -n %s create job --from=cronjob/cell-mongodb-backup mongodb-drill-%s\n' "$NAMESPACE" "$STAMP"
    printf '[dry-run] kubectl -n %s wait --for=condition=complete job/mongodb-drill-%s --timeout=%ss\n' "$NAMESPACE" "$STAMP" "$RTO_OBJECTIVE_SECONDS"
    printf '[dry-run] kubectl -n %s cp <backup-pod>:/backup/mongodb/<latest>.archive <workdir>/mongodb.archive\n' "$NAMESPACE"
    printf '[dry-run] kubectl -n %s run mongo-restore-drill-%s --image=mongo:7.0\n' "$NAMESPACE" "$STAMP"
    printf '[dry-run] kubectl -n %s cp <workdir>/mongodb.archive mongo-restore-drill-%s:/tmp/restore.archive\n' "$NAMESPACE" "$STAMP"
    printf '[dry-run] kubectl -n %s exec mongo-restore-drill-%s -- mongorestore --archive=/tmp/restore.archive --gzip\n' "$NAMESPACE" "$STAMP"
    printf '[dry-run] verify restored databases contain collections\n'
    printf '[dry-run] kubectl -n %s delete pod mongo-restore-drill-%s\n' "$NAMESPACE" "$STAMP"
  fi
  log '{"drill":"backup-restore","mode":"dry-run","passed":null,"note":"no measurements fabricated"}'
}

run_postgres_drill() {
  local job_name="postgres-drill-${STAMP}"
  local pod_name
  local scratch_pod="pg-restore-drill-${STAMP}"
  local started elapsed age
  started="$(date -u +%s)"
  log "Starting PostgreSQL backup job ${job_name}"
  run_cmd kubectl -n "$NAMESPACE" create job --from=cronjob/cell-postgres-backup "$job_name"
  run_cmd kubectl -n "$NAMESPACE" wait --for=condition=complete "job/${job_name}" --timeout="${RTO_OBJECTIVE_SECONDS}s"
  pod_name="$(kubectl -n "$NAMESPACE" get pods -l "job-name=${job_name}" -o jsonpath='{.items[0].metadata.name}')"
  [[ -n "$pod_name" ]] || fail "unable to locate backup pod for ${job_name}"
  local dump_path dump_mtime
  dump_path="$(kubectl -n "$NAMESPACE" exec "$pod_name" -- sh -c 'ls -1t /backup/postgres/*.sql.gz | head -n1')"
  [[ -n "$dump_path" ]] || fail "no PostgreSQL dump found in backup storage"
  dump_mtime="$(kubectl -n "$NAMESPACE" exec "$pod_name" -- sh -c "date -u +%s -r '${dump_path}' 2>/dev/null || stat -c %Y '${dump_path}'")"
  age=$(( $(date -u +%s) - dump_mtime ))
  if (( age > RPO_OBJECTIVE_SECONDS )); then
    PG_PASSED="false"
    OVERALL_PASSED="false"
    fail "latest PostgreSQL backup is ${age}s old, exceeding RPO ${RPO_OBJECTIVE_SECONDS}s"
  fi
  mkdir -p "${WORK_DIR}/postgres"
  run_cmd kubectl -n "$NAMESPACE" cp "${pod_name}:${dump_path}" "${WORK_DIR}/postgres/restore.sql.gz"
  run_cmd kubectl -n "$NAMESPACE" run "$scratch_pod" --image=postgres:16-alpine \
    --env=POSTGRES_HOST_AUTH_METHOD=trust --restart=Never --command -- postgres
  run_cmd kubectl -n "$NAMESPACE" wait --for=condition=Ready "pod/${scratch_pod}" --timeout=180s
  run_cmd kubectl -n "$NAMESPACE" cp "${WORK_DIR}/postgres/restore.sql.gz" "${scratch_pod}:/tmp/restore.sql.gz"
  run_cmd kubectl -n "$NAMESPACE" exec "$scratch_pod" -- sh -c \
    'gunzip -c /tmp/restore.sql.gz | psql -U postgres -v ON_ERROR_STOP=1 postgres >/dev/null'
  local violations
  violations="$(kubectl -n "$NAMESPACE" exec -i "$scratch_pod" -- sh -s <<'REMOTE'
violations=0
for db in $(psql -U postgres -tAc "SELECT datname FROM pg_database WHERE datistemplate = false AND datname <> current_database()"); do
  exists=$(psql -U postgres -d "$db" -tAc "SELECT to_regclass('public.inventory_items') IS NOT NULL" 2>/dev/null || echo f)
  if [ "$exists" = "t" ]; then
    count=$(psql -U postgres -d "$db" -tAc "SELECT COUNT(*) FILTER (WHERE \"availableQuantity\" < 0 OR \"reservedQuantity\" < 0 OR \"soldQuantity\" < 0 OR (\"availableQuantity\" + \"reservedQuantity\" + \"soldQuantity\") <> quantity) FROM inventory_items")
    violations=$((violations + count))
  fi
done
echo "$violations"
REMOTE
)"
  violations="${violations//[[:space:]]/}"
  run_cmd kubectl -n "$NAMESPACE" delete pod "$scratch_pod" --ignore-not-found
  run_cmd kubectl -n "$NAMESPACE" delete job "$job_name" --ignore-not-found
  elapsed=$(( $(date -u +%s) - started ))
  PG_RPO="$age"
  PG_RTO="$elapsed"
  PG_VIOLATIONS="${violations:-0}"
  if [[ "${violations:-0}" != "0" ]]; then
    PG_PASSED="false"
    OVERALL_PASSED="false"
    PG_STATUS="failed"
    fail "restored PostgreSQL dump has ${violations} inventory invariant violation(s)"
  fi
  if (( elapsed > RTO_OBJECTIVE_SECONDS )); then
    PG_PASSED="false"
    OVERALL_PASSED="false"
    PG_STATUS="failed"
    fail "PostgreSQL restore drill took ${elapsed}s, exceeding RTO ${RTO_OBJECTIVE_SECONDS}s"
  fi
  PG_STATUS="passed"
  log "PostgreSQL restore drill passed: backup age ${age}s, restore ${elapsed}s, 0 invariant violations"
}

run_mongodb_drill() {
  local job_name="mongodb-drill-${STAMP}"
  local pod_name
  local scratch_pod="mongo-restore-drill-${STAMP}"
  local started elapsed age
  started="$(date -u +%s)"
  log "Starting MongoDB backup job ${job_name}"
  run_cmd kubectl -n "$NAMESPACE" create job --from=cronjob/cell-mongodb-backup "$job_name"
  run_cmd kubectl -n "$NAMESPACE" wait --for=condition=complete "job/${job_name}" --timeout="${RTO_OBJECTIVE_SECONDS}s"
  pod_name="$(kubectl -n "$NAMESPACE" get pods -l "job-name=${job_name}" -o jsonpath='{.items[0].metadata.name}')"
  [[ -n "$pod_name" ]] || fail "unable to locate backup pod for ${job_name}"
  local archive_path archive_mtime
  archive_path="$(kubectl -n "$NAMESPACE" exec "$pod_name" -- sh -c 'ls -1t /backup/mongodb/*.archive | head -n1')"
  [[ -n "$archive_path" ]] || fail "no MongoDB archive found in backup storage"
  archive_mtime="$(kubectl -n "$NAMESPACE" exec "$pod_name" -- sh -c "date -u +%s -r '${archive_path}' 2>/dev/null || stat -c %Y '${archive_path}'")"
  age=$(( $(date -u +%s) - archive_mtime ))
  if (( age > RPO_OBJECTIVE_SECONDS )); then
    MONGO_PASSED="false"
    OVERALL_PASSED="false"
    fail "latest MongoDB backup is ${age}s old, exceeding RPO ${RPO_OBJECTIVE_SECONDS}s"
  fi
  mkdir -p "${WORK_DIR}/mongodb"
  run_cmd kubectl -n "$NAMESPACE" cp "${pod_name}:${archive_path}" "${WORK_DIR}/mongodb/restore.archive"
  run_cmd kubectl -n "$NAMESPACE" run "$scratch_pod" --image=mongo:7.0 --restart=Never --command -- mongod --bind_ip_all
  run_cmd kubectl -n "$NAMESPACE" wait --for=condition=Ready "pod/${scratch_pod}" --timeout=180s
  run_cmd kubectl -n "$NAMESPACE" cp "${WORK_DIR}/mongodb/restore.archive" "${scratch_pod}:/tmp/restore.archive"
  run_cmd kubectl -n "$NAMESPACE" exec "$scratch_pod" -- mongorestore --archive=/tmp/restore.archive --gzip --quiet
  local collections
  collections="$(kubectl -n "$NAMESPACE" exec "$scratch_pod" -- mongosh --quiet --eval '
    const dbs = db.adminCommand({ listDatabases: 1 }).databases
      .filter((d) => !["admin", "config", "local"].includes(d.name));
    let total = 0;
    for (const d of dbs) {
      total += db.getSiblingDB(d.name).getCollectionNames().length;
    }
    print(total);
  ')"
  collections="${collections//[[:space:]]/}"
  run_cmd kubectl -n "$NAMESPACE" delete pod "$scratch_pod" --ignore-not-found
  run_cmd kubectl -n "$NAMESPACE" delete job "$job_name" --ignore-not-found
  elapsed=$(( $(date -u +%s) - started ))
  MONGO_RPO="$age"
  MONGO_RTO="$elapsed"
  MONGO_COLLECTIONS="${collections:-0}"
  if [[ "${collections:-0}" -lt 1 ]]; then
    MONGO_PASSED="false"
    OVERALL_PASSED="false"
    MONGO_STATUS="failed"
    fail "restored MongoDB archive contains no collections"
  fi
  if (( elapsed > RTO_OBJECTIVE_SECONDS )); then
    MONGO_PASSED="false"
    OVERALL_PASSED="false"
    MONGO_STATUS="failed"
    fail "MongoDB restore drill took ${elapsed}s, exceeding RTO ${RTO_OBJECTIVE_SECONDS}s"
  fi
  MONGO_STATUS="passed"
  log "MongoDB restore drill passed: backup age ${age}s, restore ${elapsed}s, ${collections} collection(s)"
}

emit_report() {
  local payload
  payload="$(printf '{"drill":"backup-restore","mode":"live","namespace":"%s","generatedAt":"%s","objectives":{"rpoSeconds":%s,"rtoSeconds":%s},"components":{"postgres":{"status":"%s","measuredRpoSeconds":%s,"measuredRtoSeconds":%s,"invariantViolations":%s,"passed":%s},"mongodb":{"status":"%s","measuredRpoSeconds":%s,"measuredRtoSeconds":%s,"restoredCollections":%s,"passed":%s}},"passed":%s}' \
    "$NAMESPACE" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    "$RPO_OBJECTIVE_SECONDS" "$RTO_OBJECTIVE_SECONDS" \
    "$PG_STATUS" "$PG_RPO" "$PG_RTO" "$PG_VIOLATIONS" "$PG_PASSED" \
    "$MONGO_STATUS" "$MONGO_RPO" "$MONGO_RTO" "$MONGO_COLLECTIONS" "$MONGO_PASSED" \
    "$OVERALL_PASSED")"
  log "$payload"
  if [[ -n "$REPORT_PATH" ]]; then
    if [[ "$DRY_RUN" -eq 1 ]]; then
      printf '[dry-run] write drill report to %s\n' "$REPORT_PATH"
    else
      mkdir -p "$(dirname "$REPORT_PATH")"
      printf '%s\n' "$payload" > "$REPORT_PATH"
    fi
  fi
}

validate_backup_manifests
if [[ "$DRY_RUN" -eq 1 ]]; then
  print_plan
  exit 0
fi

command -v kubectl >/dev/null 2>&1 || fail "kubectl is required for live restore drills"
WORK_DIR="$(mktemp -d)"
if [[ "$COMPONENT" == "postgres" || "$COMPONENT" == "all" ]]; then
  run_postgres_drill
fi
if [[ "$COMPONENT" == "mongodb" || "$COMPONENT" == "all" ]]; then
  run_mongodb_drill
fi
emit_report
if [[ "$OVERALL_PASSED" != "true" ]]; then
  exit 1
fi
