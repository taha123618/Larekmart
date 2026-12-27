#!/usr/bin/env bash
# =============================================================================
# kube-bench — CIS Kubernetes Benchmark Validation — Larekmart
# -----------------------------------------------------------------------------
# Schedules the official kube-bench Job (pinned image) in the target cluster,
# captures the CIS benchmark report, and cleans up the Job.
#
# Usage:
#   bash scripts/kube-bench.sh
#
# Environment overrides:
#   KUBE_BENCH_IMAGE        Pinned kube-bench image (default below)
#   KUBE_BENCH_NAMESPACE    Namespace for the Job (default: kube-bench)
#   KUBE_BENCH_ARGS         Arguments passed to kube-bench (default: empty → auto-detect)
#   KUBE_BENCH_TIMEOUT      kubectl wait timeout in seconds (default: 300)
#   KUBE_BENCH_REPORT_DIR   Output directory (default: security/kube-bench)
#   KUBE_BENCH_KEEP_JOB     Set to "1" to keep the Job for debugging
#   KUBE_CONTEXT            Optional kubectl context (--context)
#
# Notes:
#   - Requires kubectl with cluster access and permission to create Jobs in the
#     target namespace. This script is NOT executed in CI — it is an operational
#     check run after cluster creation and on every cluster upgrade.
#   - Remediate Critical findings within 7 days, others within 30 days
#     (docs/DEVSECOPS-RUNBOOKS.md#cis-kubernetes-benchmark-runbook).
# =============================================================================
set -euo pipefail

KUBE_BENCH_IMAGE="${KUBE_BENCH_IMAGE:-aquasec/kube-bench:v0.8.0}"
KUBE_BENCH_NAMESPACE="${KUBE_BENCH_NAMESPACE:-kube-bench}"
KUBE_BENCH_ARGS="${KUBE_BENCH_ARGS:-}"
KUBE_BENCH_TIMEOUT="${KUBE_BENCH_TIMEOUT:-300}"
KUBE_BENCH_REPORT_DIR="${KUBE_BENCH_REPORT_DIR:-security/kube-bench}"
KUBE_BENCH_KEEP_JOB="${KUBE_BENCH_KEEP_JOB:-0}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v kubectl >/dev/null 2>&1; then
  echo "ERROR: kubectl is required to run kube-bench against a cluster." >&2
  exit 2
fi

KUBECTL=(kubectl)
if [[ -n "${KUBE_CONTEXT:-}" ]]; then
  KUBECTL+=(--context "${KUBE_CONTEXT}")
fi

mkdir -p "${REPO_ROOT}/${KUBE_BENCH_REPORT_DIR}"
REPORT_FILE="${REPO_ROOT}/${KUBE_BENCH_REPORT_DIR}/kube-bench-$(date -u +%Y%m%dT%H%M%SZ).log"

JOB_NAME="kube-bench-$(date -u +%s)"
MANIFEST="$(mktemp)"
trap 'rm -f "${MANIFEST}"' EXIT

cat > "${MANIFEST}" <<EOF
apiVersion: v1
kind: Namespace
metadata:
  name: ${KUBE_BENCH_NAMESPACE}
  labels:
    app.kubernetes.io/name: kube-bench
    pod-security.kubernetes.io/enforce: privileged
---
apiVersion: batch/v1
kind: Job
metadata:
  name: ${JOB_NAME}
  namespace: ${KUBE_BENCH_NAMESPACE}
  labels:
    app.kubernetes.io/name: kube-bench
    app.kubernetes.io/part-of: larekmart
spec:
  backoffLimit: 0
  ttlSecondsAfterFinished: 3600
  template:
    metadata:
      labels:
        app.kubernetes.io/name: kube-bench
    spec:
      restartPolicy: Never
      hostPID: true
      tolerations:
        - operator: Exists
      containers:
        - name: kube-bench
          image: ${KUBE_BENCH_IMAGE}
          command: ["sh", "-c"]
          args: ["exec kube-bench ${KUBE_BENCH_ARGS}"]
          securityContext:
            privileged: true
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
          resources:
            requests:
              cpu: "100m"
              memory: "128Mi"
            limits:
              cpu: "500m"
              memory: "512Mi"
          volumeMounts:
            - name: var-lib-kubelet
              mountPath: /var/lib/kubelet
              readOnly: true
            - name: etc-kubernetes
              mountPath: /etc/kubernetes
              readOnly: true
            - name: etc-systemd
              mountPath: /etc/systemd
              readOnly: true
            - name: lib-systemd
              mountPath: /lib/systemd
              readOnly: true
            - name: var-lib-etcd
              mountPath: /var/lib/etcd
              readOnly: true
      volumes:
        - name: var-lib-kubelet
          hostPath:
            path: /var/lib/kubelet
        - name: etc-kubernetes
          hostPath:
            path: /etc/kubernetes
            type: DirectoryOrCreate
        - name: etc-systemd
          hostPath:
            path: /etc/systemd
            type: DirectoryOrCreate
        - name: lib-systemd
          hostPath:
            path: /lib/systemd
            type: DirectoryOrCreate
        - name: var-lib-etcd
          hostPath:
            path: /var/lib/etcd
            type: DirectoryOrCreate
EOF

echo "================================================================="
echo "🛡️  Larekmart kube-bench — CIS Kubernetes Benchmark"
echo "    Image    : ${KUBE_BENCH_IMAGE}"
echo "    Namespace: ${KUBE_BENCH_NAMESPACE}"
echo "    Job      : ${JOB_NAME}"
echo "================================================================="

"${KUBECTL[@]}" apply -f "${MANIFEST}"

echo "Waiting for Job to finish (timeout ${KUBE_BENCH_TIMEOUT}s)..."
set +e
"${KUBECTL[@]}" -n "${KUBE_BENCH_NAMESPACE}" wait \
  --for=condition=complete "job/${JOB_NAME}" \
  --timeout="${KUBE_BENCH_TIMEOUT}s"
WAIT_EXIT=$?
set -e

# Capture logs regardless of completion status so partial results are kept.
"${KUBECTL[@]}" -n "${KUBE_BENCH_NAMESPACE}" logs "job/${JOB_NAME}" > "${REPORT_FILE}" 2>&1 || true

echo "Report saved to: ${KUBE_BENCH_REPORT_DIR}/$(basename "${REPORT_FILE}")"
echo ""
echo "Summary (PASS/FAIL/WARN):"
grep -E "== Summary|^[0-9]+ " "${REPORT_FILE}" | head -20 || true

if [[ "${KUBE_BENCH_KEEP_JOB}" != "1" ]]; then
  "${KUBECTL[@]}" -n "${KUBE_BENCH_NAMESPACE}" delete "job/${JOB_NAME}" --ignore-not-found >/dev/null
fi

if [[ "${WAIT_EXIT}" -ne 0 ]]; then
  echo "⚠ kube-bench Job did not reach completion within ${KUBE_BENCH_TIMEOUT}s." >&2
  exit 1
fi

echo "✔ kube-bench run completed. Review ${REPORT_FILE} for FAIL findings."
