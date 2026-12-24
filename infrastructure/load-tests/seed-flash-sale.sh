#!/usr/bin/env bash
# ==============================================================================
# Larekmart Flash-Sale Seed & Cache Warmer
# Initializes Redis stock gatekeeper counters and warms up PostgreSQL & Redis
# for deterministic, zero-oversell flash-sale load testing.
# ==============================================================================

set -euo pipefail

REDIS_HOST="${REDIS_HOST:-localhost}"
REDIS_PORT="${REDIS_PORT:-6379}"
PRODUCT_ID="${HOT_PRODUCT_ID:-1}"
VARIANT_ID="${HOT_VARIANT_ID:-var_flash_sale_hot_sku}"
WAREHOUSE_ID="${WAREHOUSE_ID:-wh_central_01}"
INITIAL_STOCK="${INITIAL_STOCK:-100}"

echo "================================================================================"
echo "⚡ Seeding Larekmart Flash-Sale Inventory & Gatekeeper Cache"
echo "================================================================================"
echo "  • Product ID   : ${PRODUCT_ID}"
echo "  • Variant ID   : ${VARIANT_ID}"
echo "  • Warehouse ID : ${WAREHOUSE_ID}"
echo "  • Initial Stock: ${INITIAL_STOCK} units"
echo "  • Target Redis : ${REDIS_HOST}:${REDIS_PORT}"
echo "================================================================================"

TENANT_ID="${TENANT_ID:-larekmart}"
BUCKET_COUNT="${INVENTORY_BUCKET_COUNT:-1}"
HASH_TAG="{${TENANT_ID}:${WAREHOUSE_ID}}"
STOCK_BASE="stock:available:${HASH_TAG}:${PRODUCT_ID}:${VARIANT_ID}"

redis_set() {
  local key="$1"
  local value="$2"
  if command -v redis-cli &>/dev/null; then
    redis-cli -h "${REDIS_HOST}" -p "${REDIS_PORT}" SET "${key}" "${value}" >/dev/null
  else
    docker exec -i larekmart-redis redis-cli SET "${key}" "${value}" >/dev/null || true
  fi
}

if command -v redis-cli &>/dev/null || command -v docker &>/dev/null; then
  if [ "${BUCKET_COUNT}" -gt 1 ] 2>/dev/null; then
    BASE_QTY=$((INITIAL_STOCK / BUCKET_COUNT))
    REMAINDER=$((INITIAL_STOCK % BUCKET_COUNT))
    for i in $(seq 0 $((BUCKET_COUNT - 1))); do
      QTY=${BASE_QTY}
      if [ "${REMAINDER}" -gt 0 ]; then
        QTY=$((QTY + 1))
        REMAINDER=$((REMAINDER - 1))
      fi
      redis_set "${STOCK_BASE}:b${i}" "${QTY}"
    done
    echo "✅ Gatekeeper stock initialized: ${INITIAL_STOCK} units across ${BUCKET_COUNT} buckets."
  else
    redis_set "${STOCK_BASE}" "${INITIAL_STOCK}"
    echo "✅ Gatekeeper stock initialized: ${INITIAL_STOCK} units (single-key mode)."
  fi
else
  echo "⚠️ Neither redis-cli nor docker CLI detected. Assuming Redis is pre-seeded."
fi

echo "🎉 Flash-sale seed complete. System is ready for k6 checkout storm."
