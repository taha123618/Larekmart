#!/usr/bin/env bash
# =============================================================================
# Bootstrap HashiCorp Vault dynamic database credentials (idempotent, opt-in)
#
# Prerequisites:
#   - A running Vault (managed cluster in staging/production; dev profile for local)
#   - `vault` CLI authenticated with an admin token (VAULT_ADDR / VAULT_TOKEN)
#   - A PostgreSQL superuser URL in VAULT_DB_ADMIN_URL (never printed/stored in git)
#
# This script does NOT contain secrets. It enables the database secrets engine,
# configures a PostgreSQL connection, and creates leased application roles used
# by the per-service ExternalSecret / VaultDynamicSecret templates.
# =============================================================================
set -euo pipefail

: "${VAULT_ADDR:?VAULT_ADDR is required}"
: "${VAULT_TOKEN:?VAULT_TOKEN is required (admin token, not stored in git)}"
: "${VAULT_DB_ADMIN_URL:?VAULT_DB_ADMIN_URL is required (postgres admin connection URL)}"

DB_MOUNT="${VAULT_DB_MOUNT:-database}"
APP_RW_ROLE="${VAULT_DB_APP_RW_ROLE:-larekmart-app-rw}"
APP_RO_ROLE="${VAULT_DB_APP_RO_ROLE:-larekmart-app-ro}"
ANALYTICS_RO_ROLE="${VAULT_DB_ANALYTICS_RO_ROLE:-larekmart-analytics-ro}"
RW_TTL="${VAULT_DB_RW_TTL:-1h}"
RW_MAX_TTL="${VAULT_DB_RW_MAX_TTL:-4h}"
RO_TTL="${VAULT_DB_RO_TTL:-4h}"
RO_MAX_TTL="${VAULT_DB_RO_MAX_TTL:-24h}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
POLICY_FILE="$(cd "${SCRIPT_DIR}/../infrastructure/security/vault/vault-policies" && pwd)/larekmart-workload.hcl"

echo "[vault] Enabling database secrets engine at ${DB_MOUNT}/ (idempotent)..."
if ! vault secrets list -format=json | grep -q "\"${DB_MOUNT}/\""; then
  vault secrets enable -path="${DB_MOUNT}" database
else
  echo "[vault] database engine already enabled at ${DB_MOUNT}/"
fi

echo "[vault] Configuring PostgreSQL connection (admin URL passed via env, never echoed)..."
vault write "${DB_MOUNT}/config/postgres" \
  plugin_name="postgresql-database-plugin" \
  allowed_roles="${APP_RW_ROLE},${APP_RO_ROLE},${ANALYTICS_RO_ROLE}" \
  connection_url="${VAULT_DB_ADMIN_URL}" >/dev/null

# Application read-write role: least-privilege DML on application schemas.
# Creation statements are templates; adjust schema ownership in each database.
CREATE_RW_SQL="CREATE ROLE \"{{name}}\" WITH LOGIN PASSWORD '{{password}}' VALID UNTIL '{{expiration}}'; GRANT USAGE ON SCHEMA public TO \"{{name}}\"; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO \"{{name}}\"; GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO \"{{name}}\";"
CREATE_RO_SQL="CREATE ROLE \"{{name}}\" WITH LOGIN PASSWORD '{{password}}' VALID UNTIL '{{expiration}}'; GRANT USAGE ON SCHEMA public TO \"{{name}}\"; GRANT SELECT ON ALL TABLES IN SCHEMA public TO \"{{name}}\";"

echo "[vault] Creating role ${APP_RW_ROLE} (ttl=${RW_TTL}, max_ttl=${RW_MAX_TTL})..."
vault write "${DB_MOUNT}/roles/${APP_RW_ROLE}" \
  db_name="postgres" \
  creation_statements="${CREATE_RW_SQL}" \
  default_ttl="${RW_TTL}" \
  max_ttl="${RW_MAX_TTL}" >/dev/null

echo "[vault] Creating role ${APP_RO_ROLE} (ttl=${RO_TTL}, max_ttl=${RO_MAX_TTL})..."
vault write "${DB_MOUNT}/roles/${APP_RO_ROLE}" \
  db_name="postgres" \
  creation_statements="${CREATE_RO_SQL}" \
  default_ttl="${RO_TTL}" \
  max_ttl="${RO_MAX_TTL}" >/dev/null

echo "[vault] Creating role ${ANALYTICS_RO_ROLE} (ttl=${RO_TTL}, max_ttl=${RO_MAX_TTL})..."
vault write "${DB_MOUNT}/roles/${ANALYTICS_RO_ROLE}" \
  db_name="postgres" \
  creation_statements="${CREATE_RO_SQL}" \
  default_ttl="${RO_TTL}" \
  max_ttl="${RO_MAX_TTL}" >/dev/null

if [[ -f "${POLICY_FILE}" ]]; then
  echo "[vault] Writing workload policy from ${POLICY_FILE}..."
  vault policy write larekmart-workload "${POLICY_FILE}" >/dev/null
fi

echo "[vault] Done. Dynamic credential paths:"
echo "  ${DB_MOUNT}/creds/${APP_RW_ROLE}"
echo "  ${DB_MOUNT}/creds/${APP_RO_ROLE}"
echo "  ${DB_MOUNT}/creds/${ANALYTICS_RO_ROLE}"
