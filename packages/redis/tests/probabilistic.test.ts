import assert from "node:assert/strict";
import type { Redis } from "ioredis";
import {
  BloomFilter,
  CountMinSketch,
  CuckooFilter,
  hllAdd,
  hllCount,
  hllMerge,
} from "../src/probabilistic.js";

console.log("=== @repo/redis Probabilistic Data Structures Test Suite ===");

// 1. BloomFilter: zero false negatives + bounded false positive rate + serialization
const bloom = new BloomFilter({ expectedItems: 5000, falsePositiveRate: 0.01 });
for (let i = 0; i < 5000; i++) {
  bloom.add(`sku_${i}`);
}
for (let i = 0; i < 5000; i++) {
  assert.equal(
    bloom.mightContain(`sku_${i}`),
    true,
    `False negative for sku_${i}`,
  );
}
let falsePositives = 0;
const probes = 5000;
for (let i = 5000; i < 5000 + probes; i++) {
  if (bloom.mightContain(`sku_${i}`)) falsePositives++;
}
const fpr = falsePositives / probes;
assert.ok(fpr < 0.03, `FPR too high: ${fpr}`);

const restored = BloomFilter.fromBase64(
  bloom.toBase64(),
  bloom.bitCount,
  bloom.hashCount,
);
assert.equal(restored.mightContain("sku_42"), true);
console.log(
  `  ✔ BloomFilter verified (byteSize=${bloom.byteSize}B, FPR=${(fpr * 100).toFixed(2)}%)`,
);

// 2. CountMinSketch: never underestimates + accurate heavy hitters
const cms = new CountMinSketch({ epsilon: 0.002, delta: 0.01 });
cms.increment("prod_hot", 500);
for (let i = 0; i < 200; i++) {
  cms.increment(`prod_${i}`, 2);
}
assert.ok(cms.estimate("prod_hot") >= 500);
assert.ok(cms.estimate("prod_hot") <= 520);
assert.ok(cms.estimate("prod_1") >= 2);
console.log(
  `  ✔ CountMinSketch verified (width=${cms.width}, depth=${cms.depth}, byteSize=${cms.byteSize}B)`,
);

// 3. Redis HLL helpers with mock Redis client
const hllStore = new Map<string, Set<string>>();
const mockRedis = {
  async pfadd(key: string, ...items: string[]) {
    const set = hllStore.get(key) ?? new Set<string>();
    const before = set.size;
    for (const item of items) set.add(item);
    hllStore.set(key, set);
    return set.size > before ? 1 : 0;
  },
  async pfcount(...keys: string[]) {
    const merged = new Set<string>();
    for (const key of keys) {
      for (const item of hllStore.get(key) ?? []) merged.add(item);
    }
    return merged.size;
  },
  async pfmerge(dest: string, ...sources: string[]) {
    const merged = new Set<string>();
    for (const key of sources) {
      for (const item of hllStore.get(key) ?? []) merged.add(item);
    }
    hllStore.set(dest, merged);
    return "OK";
  },
  async expire() {
    return 1;
  },
} as unknown as Redis;

const changed1 = await hllAdd(
  mockRedis,
  "views:day1",
  ["u1", "u2", "u1"],
  86400,
);
const changed2 = await hllAdd(mockRedis, "views:day2", ["u2", "u3"], 86400);
assert.equal(changed1, true);
assert.equal(changed2, true);
assert.equal(await hllCount(mockRedis, "views:day1"), 2);
assert.equal(
  await hllMerge(mockRedis, "views:all", "views:day1", "views:day2"),
  true,
);
assert.equal(await hllCount(mockRedis, "views:all"), 3);
console.log("  ✔ Redis HLL helpers (hllAdd, hllCount, hllMerge) verified");

// 4. CuckooFilter: add, mightContain (zero false negatives), delete, bounded FPR, maxKicks
const cuckoo = new CuckooFilter({
  expectedItems: 5000,
  bucketSize: 4,
  fingerprintBits: 12,
  maxKicks: 500,
});
for (let i = 0; i < 5000; i++) {
  assert.equal(
    cuckoo.add(`session_${i}`),
    true,
    `Failed to insert session_${i} at loadFactor=${cuckoo.loadFactor.toFixed(3)}`,
  );
}
assert.equal(cuckoo.size, 5000);

for (let i = 0; i < 5000; i++) {
  assert.equal(
    cuckoo.mightContain(`session_${i}`),
    true,
    `False negative for session_${i}`,
  );
}

let cuckooFP = 0;
const cuckooProbes = 5000;
for (let i = 5000; i < 5000 + cuckooProbes; i++) {
  if (cuckoo.mightContain(`session_${i}`)) cuckooFP++;
}
const cuckooFpr = cuckooFP / cuckooProbes;
assert.ok(cuckooFpr < 0.01, `CuckooFilter FPR too high: ${cuckooFpr}`);

// Delete half the items and verify they are no longer reported (or at most rare fingerprint collisions)
let deletedCount = 0;
for (let i = 0; i < 2500; i++) {
  if (cuckoo.delete(`session_${i}`)) deletedCount++;
}
assert.equal(deletedCount, 2500);
assert.equal(cuckoo.size, 2500);
assert.equal(cuckoo.delete("never_inserted_xyz"), false);

let remainingDeletedHits = 0;
for (let i = 0; i < 2500; i++) {
  if (cuckoo.mightContain(`session_${i}`)) remainingDeletedHits++;
}
assert.ok(
  remainingDeletedHits / 2500 < 0.01,
  `Too many hits after delete: ${remainingDeletedHits}`,
);

// Remaining 2500 items must still be present
for (let i = 2500; i < 5000; i++) {
  assert.equal(
    cuckoo.mightContain(`session_${i}`),
    true,
    `Deleted item collided and evicted session_${i}`,
  );
}

// Bounded maxKicks: tiny filter eventually returns false when full
const tinyCuckoo = new CuckooFilter({
  expectedItems: 4,
  bucketSize: 2,
  fingerprintBits: 8,
  maxKicks: 10,
});
let insertedTiny = 0;
let hitFull = false;
for (let i = 0; i < 100; i++) {
  if (tinyCuckoo.add(`tiny_${i}`)) {
    insertedTiny++;
  } else {
    hitFull = true;
    break;
  }
}
assert.equal(hitFull, true, "Tiny CuckooFilter should return false when full");
assert.ok(insertedTiny > 0 && insertedTiny <= tinyCuckoo.capacity);

tinyCuckoo.clear();
assert.equal(tinyCuckoo.size, 0);
assert.equal(tinyCuckoo.mightContain("tiny_0"), false);

console.log(
  `  ✔ CuckooFilter verified (byteSize=${cuckoo.byteSize}B, FPR=${(cuckooFpr * 100).toFixed(3)}%, deleted=${deletedCount})`,
);
