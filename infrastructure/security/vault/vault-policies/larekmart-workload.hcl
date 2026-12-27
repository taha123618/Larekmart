# Vault dynamic secrets, workload identity, and mTLS completion evaluation
#
# Status: evaluation + phased readiness artifacts. Not wired into the base
# Kustomization or deployed automatically; apply only after the prerequisites
# in docs/VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md are satisfied.

path "secret/data/production/larekmart/cells/+/database" {
  capabilities = ["read"]
}
path "secret/data/production/larekmart/cells/+/auth" {
  capabilities = ["read"]
}
path "secret/data/production/larekmart/cells/+/payments" {
  capabilities = ["read"]
}
path "secret/data/production/larekmart/cells/+/cache" {
  capabilities = ["read"]
}
path "secret/data/production/larekmart/cells/+/search" {
  capabilities = ["read"]
}
path "secret/data/production/larekmart/cells/+/storage" {
  capabilities = ["read"]
}
path "secret/data/production/larekmart/cells/+/analytics" {
  capabilities = ["read"]
}
path "secret/data/production/larekmart/cells/+/security" {
  capabilities = ["read"]
}
path "secret/data/production/larekmart/analytics" {
  capabilities = ["read"]
}

# Dynamic database credentials (opt-in phase 1+). ESO/VaultDynamicSecret reads
# these paths; leases are renewable by the broker that requested them.
path "database/creds/larekmart-app-rw" {
  capabilities = ["read"]
}
path "database/creds/larekmart-app-ro" {
  capabilities = ["read"]
}
path "database/creds/larekmart-analytics-ro" {
  capabilities = ["read"]
}
path "sys/leases/renew" {
  capabilities = ["update"]
}
path "sys/leases/lookup" {
  capabilities = ["read"]
}

# Explicitly deny broad administrative surfaces.
path "sys/*" {
  capabilities = ["deny"]
}
path "database/config/*" {
  capabilities = ["deny"]
}
path "database/roles/*" {
  capabilities = ["deny"]
}
path "auth/*" {
  capabilities = ["deny"]
}
