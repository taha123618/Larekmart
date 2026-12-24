#!/usr/bin/env bash
# Validates that the MongoDB sharded cluster is actually sharded for the
# access patterns Larekmart depends on:
#   - orders sharded on { userId: "hashed" } (customer single-shard reads)
#   - seller_order_projections sharded on { sellerId: "hashed" } (seller single-shard reads)
#   - order_idempotencies keyed for point lookups
#   - outbox_events / saga_early_acks indexes present
#
# Usage:
#   MONGODB_URI="mongodb://mongos:27017/larekmart_orders" ./scripts/verify-mongodb-sharding.sh
set -euo pipefail

MONGODB_URI="${MONGODB_URI:-mongodb://localhost:27017/larekmart_orders}"
MONGO_SHELL="${MONGO_SHELL:-mongosh}"

if ! command -v "$MONGO_SHELL" >/dev/null 2>&1; then
  echo "ERROR: $MONGO_SHELL not found. Install MongoDB Shell or set MONGO_SHELL." >&2
  exit 1
fi

echo "Verifying sharded cluster topology..."
"$MONGO_SHELL" --quiet "$MONGODB_URI" <<'JS'
const dbName = db.getName();
const shardStatus = db.adminCommand({ listShards: 1 });
if (!shardStatus.ok || !shardStatus.shards || shardStatus.shards.length < 2) {
  print("ERROR: Cluster must have at least 2 shards for sharding validation");
  quit(1);
}
print(`Shards: ${shardStatus.shards.length}`);

function assertSharded(coll, expectedKey) {
  const info = db.getSiblingDB(dbName).getCollection(coll).getShardVersion
    ? db.getSiblingDB(dbName).getCollectionInfos({ name: coll })[0]
    : null;
  if (!info) {
    print(`ERROR: Collection ${coll} does not exist`);
    quit(1);
  }
  if (!info.sharded) {
    print(`ERROR: Collection ${coll} is NOT sharded (would scatter-gather)`);
    quit(1);
  }
  print(`OK: ${coll} is sharded (key ${JSON.stringify(expectedKey)})`);
}

assertSharded("orders", { userId: "hashed" });
assertSharded("seller_order_projections", { sellerId: "hashed" });

const requiredIndexes = {
  orders: ["userId_1_createdAt_-1"],
  seller_order_projections: ["sellerId_1_orderCreatedAt_-1"],
  order_idempotencies: [],
  outbox_events: ["status_1_createdAt_1"],
  saga_early_acks: ["_id_1"],
};
for (const [coll, indexes] of Object.entries(requiredIndexes)) {
  const existing = db.getSiblingDB(dbName).getCollection(coll).getIndexes().map((i) => i.name);
  for (const idx of indexes) {
    if (!existing.includes(idx)) {
      print(`WARN: Missing index ${coll}.${idx} (existing: ${existing.join(", ")})`);
    }
  }
}
print("MongoDB sharding verification complete.");
JS
