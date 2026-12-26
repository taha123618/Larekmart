# 0008 — Zero-Trust Workload Identity Between Cells and Regions

- **Status**: Proposed
- **Date**: 2026-12-25
- **Evaluation**: `docs/VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md` (option analysis, phased rollout, and readiness artifacts for workload identity and dynamic secrets)

## Context

Larekmart already enforces a zero-trust perimeter at the API gateway (client identity
headers stripped, identity derived from Clerk Bearer tokens) and isolates pods with
default-deny NetworkPolicies per cell. Intra-cluster and cross-cell calls currently
rely on NetworkPolicy plus a shared `x-internal-secret` verified with a constant-time
comparison.

That baseline does not give each workload a cryptographic identity. A compromised pod
that can reach another workload can present the shared secret, and cross-region
traffic has no per-workload mTLS. As the platform adds more cells and regions, shared
secrets do not scale to per-workload least-privilege authorization.

## Decision

Adopt **mTLS with SPIFFE/SPIRE workload identity** for pod-to-pod and cross-cell /
cross-region traffic, rolled out incrementally:

1. **Identity**: every workload receives a SPIFFE ID derived from its Kubernetes
   ServiceAccount (for example
   `spiffe://cluster.local/ns/larekmart-cell-a/sa/order-service`).
2. **Transport**: a service mesh or SPIRE-agent-issued short-lived certificates
   protect in-cluster and cross-cluster traffic; plaintext HTTP between services is
   rejected in enforcing cells.
3. **Authorization**: `AuthorizationPolicy`/`NetworkPolicy` rules allow only declared
   callers (for example gateway → order-service, order-service → inventory-service),
   replacing the shared `x-internal-secret` as the primary authorization mechanism.
4. **Migration**: keep the NetworkPolicy + `x-internal-secret` baseline during the
   transition; enable mTLS first in a single cell, then promote it across cells and
   regions once callers are verified.

## Consequences

### Benefits

- Per-workload cryptographic identity and least-privilege authorization.
- No shared secret to rotate or leak across 28+ services.
- Cross-cell and cross-region calls become auditable and tamper-evident.
- Aligns with the zero-trust posture already required at the API gateway.

### Trade-offs and costs

- Adds a control-plane component (mesh or SPIRE) and sidecar/agent overhead to every
  pod, increasing CPU/memory and operational complexity.
- Requires certificate rotation and a rollout plan that avoids breaking existing
  in-cluster callers and health probes.
- Must be phased: enforcing mode too early in a cell can break legitimate flows and
  is not permitted until every caller is verified.

### Boundaries

- The API gateway remains the trust boundary for external client traffic; workload
  identity does not replace Clerk authentication.
- This ADR is proposed and not yet implemented; current manifests continue to rely on
  NetworkPolicy and constant-time `x-internal-secret` checks until the rollout begins.
  The phased evaluation and readiness artifacts live in
  `docs/VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md`; the opt-in pilot manifests stay
  outside the base Kustomization until rollout.

## Rollout

1. Pilot in `cell-b` (passive region) with a permissive policy that logs would-be
   denials.
2. Add explicit allow rules for every declared service-to-service path and verify no
   legitimate traffic is denied.
3. Switch the pilot cell to enforcing mode and run the chaos schedules from
   `infrastructure/chaos/schedules/`.
4. Promote to `cell-a` and then to the multi-region overlays.
