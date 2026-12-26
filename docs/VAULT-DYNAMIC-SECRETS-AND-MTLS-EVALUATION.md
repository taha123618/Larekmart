# Vault Dynamic Secrets & mTLS Completion — Evaluation

Status: **evaluated, phased adoption recommended (not yet enforced in production)**
Companion documents: `docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md § 4`,
`docs/adr/0008-zero-trust-workload-identity.md`, `docs/DATA-PRIVACY.md § 2`,
`docs/DEVSECOPS-RUNBOOKS.md § 2`.

---

## 1. Current State (verified in repository)

| Capability                   | Current implementation                                                                                                                                                                            | Evidence                                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| External secret delivery     | External Secrets Operator; default `SecretStore` uses AWS Secrets Manager; `ClusterSecretStore` points at Vault (`https://vault.internal:8200`, kv v2, Kubernetes auth role `larekmart-workload`) | `infrastructure/kubernetes/base/secrets/secret-store.yaml`                                                   |
| Secret sync/rotation         | Hourly ESO refresh (`refreshInterval: 1h`), generated secrets annotated for Reloader; rotation is operator-driven                                                                                 | `infrastructure/kubernetes/base/secrets/external-secrets.yaml`; runbook § 2                                  |
| Cell-scoped Vault paths      | Per-cell paths `production/larekmart/cells/<cell>/{database,auth,payments,cache,search,storage,analytics,security}` plus `production/larekmart/analytics`                                         | `infrastructure/kubernetes/cells/overlays/cell-{a,b}/external-secret.yaml`, base external-secrets            |
| Dynamic database credentials | **Not enabled.** Passwords (`POSTGRES_PASSWORD`, `MYSQL_PASSWORD`, `MONGODB_URI`, `REDIS_PASSWORD`, `CLICKHOUSE_PASSWORD`) are static KV values                                                   | No `database/creds/*` usage; `postgres-dynamic-credential-external-secret.yaml` is a reference template only |
| Local Vault                  | Opt-in dev server via `docker compose -f docker-compose.security.yml --profile vault up -d` (in-memory, never for staging/production)                                                             | `docker-compose.security.yml`                                                                                |
| Workload identity & mTLS     | **Not enforced.** Pod-to-pod trust is default-deny `NetworkPolicy` + shared `x-internal-secret` (constant-time compare at services and gateway). ADR 0008 is **Proposed**                         | `docs/adr/0008-zero-trust-workload-identity.md`, `network-policies/network-policies.yaml`                    |
| ServiceAccounts              | `automountServiceAccountToken: false` enforced cluster-wide (documented `prometheus-adapter` exception)                                                                                           | Kustomize patch; `rbac/service-accounts.yaml`                                                                |

**Gap summary.** Static database passwords are long-lived shared secrets: rotation requires coordinated
restarts, and any leaked credential remains valid until rotated. Shared `x-internal-secret` proves
gateway-to-service origin but not per-workload identity, and a compromised pod that can reach another
service could present the shared secret. Neither gap is exploitable through the public perimeter (gateway
strips client headers and verifies Clerk JWTs), but both increase lateral-movement blast radius.

---

## 2. Vault Dynamic Secrets — Options Evaluated

| Option                                                                  | Mechanism                                                                                                          | Pros                                                                                                                | Cons / Risks                                                                                                                                                               | Fit                         |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| A. Keep static KV v2 (status quo)                                       | ESO reads `secret/data/...`, hourly refresh                                                                        | Zero runtime change; works with PgBouncer pooling and Prisma connection pools                                       | Long-lived shared passwords; manual rotation; no per-service DB role separation                                                                                            | Baseline only               |
| B. Vault `database` secrets engine + ESO `VaultDynamicSecret` generator | Vault creates short-lived DB roles (TTL 1h–4h, max 4h–24h) per lease; ESO refreshes secret and Reloader rolls pods | Unique credential per lease; automatic revocation; least-privilege roles (rw/ro/analytics-ro); audit trail in Vault | DB connections grow with lease churn; PgBouncer needs `auth_query` or auth file reload; Prisma/Drizzle pools must reconnect on rotation; Mongo/Redis need separate plugins | **Recommended, Phase 1+**   |
| C. Vault Agent / CSI driver injects credentials                         | Sidecar/CSI mounts lease file; application reloads                                                                 | No Kubernetes Secret persisted; lease renewal in-process                                                            | Adds sidecar/volume overhead across 28+ services; Node/Go/Python clients need reload plumbing; harder with existing ESO/Reloader flow                                      | Alternative, not first step |
| D. Dynamic creds for Kafka (SASL/OAuth)                                 | Vault issues short-lived broker credentials                                                                        | Removes static SASL passwords                                                                                       | Strimzi/Kafka OAuth integration out of scope; requires broker-side token listener                                                                                          | Later phase                 |

**Important constraints specific to Larekmart**

- **PgBouncer**: services connect through PgBouncer (`docker/pgbouncer/pgbouncer.ini`). Dynamic roles are
  created at runtime per lease. PgBouncer in `session`/`transaction` mode requires an `auth_query` or
  `auth_file` reload; without it new dynamic users fail to authenticate. Prefer `auth_query` with a
  security-definer lookup function, or point dynamic-credential paths at direct Postgres until PgBouncer
  is configured.
- **Prisma / Drizzle pools**: long-lived pools cache credentials. Pair ESO refresh with pod rollout
  (Reloader annotation already present on generated secrets) or short max connection lifetimes.
- **Bootstrap credentials**: the DB superuser, Vault root/recovery material, and the Vault Kubernetes-auth
  bootstrap role must remain static/break-glass — never dynamic.
- **Financial services**: payment/payout/commission services can adopt read-only dynamic roles first;
  writing roles with short TTL require careful migration/outbox transaction handling.
- **Multi-engine**: only PostgreSQL is covered by the template and bootstrap script. MongoDB (order/cart),
  Redis, and ClickHouse need separate Vault database plugins/roles before rollout to those services.
- **Local dev**: keep static `.env` values; dynamic secrets are staging/production only.

**Decision (recommended):** adopt Option B incrementally for PostgreSQL-backed services with tenant-scoped
least-privilege roles; keep Option A for non-DB secrets (Clerk, Stripe, internal secrets) and for local
development. Do not use dynamic credentials for bootstrap/break-glass accounts.

---

## 3. mTLS & Workload Identity — Options Evaluated

| Option                                             | Mechanism                                                                                                       | Pros                                                                                                                   | Cons / Risks                                                                                                                          | Fit                      |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| A. Status quo: NetworkPolicy + `x-internal-secret` | Gateway strips/client headers; services compare shared secret constant-time                                     | Already deployed and tested (DAST); low overhead                                                                       | Shared bearer secret, no per-workload identity, no encryption-in-transit inside cluster, no cross-cell caller authorization           | Baseline only            |
| B. Istio ambient mode (ztunnel)                    | Per-node L4 mTLS without sidecars; `PeerAuthentication STRICT`; L7 `AuthorizationPolicy` with SPIFFE principals | No per-pod sidecar overhead; low-latency; works for HTTP and raw TCP; native SPIFFE identities tied to ServiceAccounts | Requires control plane (istiod + per-node ztunnel) and CNI integration; ambient L7 policies need waypoint proxies for HTTP attributes | **Recommended, Phase 2** |
| C. Linkerd                                         | Per-pod proxy (or per-pod cert) with automatic mTLS                                                             | Simpler egress policy model; SPIRE-based identity                                                                      | Sidecar resource overhead across 28+ services and multiple cells; per-pod rollout                                                     | Viable alternative       |
| D. SPIRE + cert-manager + application TLS          | Workload API issued SVIDs; apps terminate TLS themselves                                                        | No mesh; explicit identity                                                                                             | 28+ services across Node/Go/Python must implement cert reload, listener TLS, and authorization; highest engineering cost              | Not preferred            |
| E. cert-manager-only internal TLS                  | ClusterIssuer certificates mounted per service                                                                  | Familiar cert-manager workflow                                                                                         | No automatic rotation-aware mTLS identity/authorization; manual SANs; does not provide L7 caller policy                               | Not sufficient alone     |

**Decision (recommended):** adopt **Istio ambient mode** as the target transport, piloted in `cell-b`
per ADR 0008, keeping `NetworkPolicy` + `x-internal-secret` during transition. Service-to-service
authorization uses SPIFFE principals derived from ServiceAccounts; afterward, `x-internal-secret` is
reduced to gateway/transport defense-in-depth and is never an administrative escalation path.

---

## 4. Phased Rollout Plan & Readiness

| Phase | Scope                                            | Deliverable / exit criteria                                                                                                                                                                                                                                                    | Status                                                |
| ----- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| 0     | Baseline                                         | Static KV secrets via ESO, NetworkPolicy, constant-time internal secret, DAST gates                                                                                                                                                                                            | **Implemented**                                       |
| 1     | Vault dynamic DB creds (staging)                 | `scripts/vault-configure-dynamic-db.sh` run against staging Vault; PgBouncer `auth_query` configured; one non-financial service (e.g. `chat-service` or `support-service`) consumes `VaultDynamicSecret` template; verify rotation/lease renewal and rollback to static secret | **Artifacts ready; runtime-validation-required**      |
| 2     | Dynamic DB creds (production, PostgreSQL first)  | Per-cell `database/creds` roles; read-only first then read-write; audit lease issuance; break-glass procedure documented in runbook                                                                                                                                            | Planned                                               |
| 3     | mTLS pilot in `cell-b`                           | Install istiod + ztunnel (ambient); apply `infrastructure/security/mtls/istio-ambient-pilot.yaml` in permissive/log mode first; observe would-be denies; add per-caller `AuthorizationPolicy`; switch to `STRICT`; run chaos schedules                                         | **Pilot manifest ready; runtime-validation-required** |
| 4     | mTLS enforcing across cells/regions              | Promote to `cell-a` and multi-region overlays; remove shared-secret reliance as primary authz; document SVID rotation and trust-bundle distribution                                                                                                                            | Planned                                               |
| 5     | Extend dynamic creds to MongoDB/Redis/ClickHouse | Vault plugins/roles per engine; app reconnect strategies; PgBouncer/connection budgets updated                                                                                                                                                                                 | Planned                                               |

**Prerequisites before Phase 1/3 can start**

1. Staging Vault reachable with Kubernetes auth role bound to `external-secrets-sa` (`larekmart-workload`)
   and a DB admin account available only in Vault/bootstrap.
2. PgBouncer authentication configured for dynamic roles (or excluded for the pilot service).
3. Service connection pool settings allow reconnect on credential rotation (max lifetime, retry).
4. Istio ambient install values approved for capacity (per-node ztunnel CPU/memory) and CNI compatibility.
5. Runbook updates for lease/rotation troubleshooting, rollback to static KV, and emergency break-glass.
6. `docs/DEVSECOPS-RUNBOOKS.md § 2` rotation schedule updated with dynamic credential TTLs.

---

## 5. Artifacts Added

- `infrastructure/security/vault/vault-policies/larekmart-workload.hcl` — least-privilege KV reads
  (cell paths + analytics) and dynamic credential paths; denies `sys/*`, `database/config/*`,
  `database/roles/*`, `auth/*`.
- `scripts/vault-configure-dynamic-db.sh` — idempotent Vault bootstrap for the PostgreSQL database
  secrets engine (roles `larekmart-app-rw`, `larekmart-app-ro`, `larekmart-analytics-ro`; TTLs via env;
  admin URL from env, never echoed).
- `infrastructure/security/vault/templates/postgres-dynamic-credential-external-secret.yaml` —
  reference `VaultDynamicSecret` generator + `ExternalSecret` template (not wired into base Kustomize).
- `infrastructure/security/mtls/istio-ambient-pilot.yaml` — reference `PeerAuthentication STRICT` +
  gateway-to-services `AuthorizationPolicy` pilot for `larekmart-cell-b` (not wired into base Kustomize).
- `scripts/verify-vault-mtls-readiness.mjs` — static checks that the policy, script, and templates remain
  hardened and that the base Kustomization does not implicitly enable pilot artifacts.

None of these artifacts are enabled by default. No live Vault, Kubernetes, or mesh validation was
performed in this session.

---

## 6. Residual Risks & Decisions Deferred

- Vault availability becomes a runtime dependency for credential issuance: dynamic leases require
  renewal; ESO outage must not immediately break running pods (cached K8s Secrets remain valid until TTL).
- Dynamic DB credentials multiply connections if pods restart frequently; reconcile with per-service
  connection budgets (`infrastructure/kubernetes/base/configmaps/workload-connection-budgets.yaml`).
- mTLS rollout must account for readiness/liveness probes and internal health checks; pilot in
  permissive mode and verify probe traffic before STRICT.
- Cloud-provider choice for managed Vault (HashiCorp HCP vs self-hosted) remains an infrastructure
  decision outside this repository's code evidence; sealing/unseal and backup/restore procedures must be
  documented before production dynamic secrets.
- Multi-engine dynamic credentials (MySQL/Mongo/Redis/ClickHouse) and Kafka OAuth remain planned.
