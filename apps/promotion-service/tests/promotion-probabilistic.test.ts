import assert from "node:assert/strict";
import { CampaignProbabilisticTracker } from "../src/services/promotion-probabilistic.js";
import { redis } from "../src/utils/redis.js";

function createMockHllRedisClient() {
  const hllSets = new Map<string, Set<string>>();
  const expiries = new Map<string, number>();

  const client: any = {
    async pfadd(key: string, ...items: string[]) {
      let set = hllSets.get(key);
      if (!set) {
        set = new Set<string>();
        hllSets.set(key, set);
      }
      let changed = 0;
      for (const item of items) {
        if (!set.has(item)) {
          set.add(item);
          changed = 1;
        }
      }
      return changed;
    },
    async pfcount(...keys: string[]) {
      const union = new Set<string>();
      for (const key of keys) {
        const set = hllSets.get(key);
        if (set) {
          for (const item of set) union.add(item);
        }
      }
      return union.size;
    },
    async expire(key: string, ttlSeconds: number) {
      expiries.set(key, ttlSeconds);
      return 1;
    },
  };

  return { client, expiries };
}

export async function runProbabilisticTests() {
  console.log("=== promotion-service CuckooFilter & HyperLogLog Tests ===");

  // 1. CuckooFilter: add, mightContain, delete per (campaignId, userId)
  const tracker = new CampaignProbabilisticTracker(1024);
  const campaignA = "cmp_flash_01";
  const campaignB = "cmp_flash_02";
  const user1 = "usr_alice";
  const user2 = "usr_bob";

  assert.equal(tracker.hasCampaignUserAttempt(campaignA, user1), false);
  assert.equal(tracker.recordCampaignUserAttempt(campaignA, user1), true);
  assert.equal(tracker.hasCampaignUserAttempt(campaignA, user1), true);
  assert.equal(tracker.hasCampaignUserAttempt(campaignA, user2), false);
  assert.equal(tracker.hasCampaignUserAttempt(campaignB, user1), false);

  // Delete on rollback / release restores mightContain -> false
  assert.equal(tracker.removeCampaignUserAttempt(campaignA, user1), true);
  assert.equal(tracker.hasCampaignUserAttempt(campaignA, user1), false);
  assert.equal(tracker.removeCampaignUserAttempt(campaignA, user1), false);

  // Multi-use reference counting: 2 adds -> 1 delete still present -> 2nd delete removes
  tracker.recordCampaignUserAttempt(campaignA, user2);
  tracker.recordCampaignUserAttempt(campaignA, user2);
  assert.equal(tracker.removeCampaignUserAttempt(campaignA, user2), true);
  assert.equal(tracker.hasCampaignUserAttempt(campaignA, user2), true);
  assert.equal(tracker.removeCampaignUserAttempt(campaignA, user2), true);
  assert.equal(tracker.hasCampaignUserAttempt(campaignA, user2), false);

  const stats = tracker.getFilterStats();
  assert.ok(stats.capacity >= 1024);
  assert.equal(stats.size, 0);
  assert.ok(stats.byteSize > 0);
  console.log("  ✔ CuckooFilter (add, mightContain, delete) verified");

  // 2. HyperLogLog: hllAdd / hllCount with mock Redis client
  const { client: mockRedis, expiries } = createMockHllRedisClient();
  const changed1 = await tracker.trackCampaignUniqueUser(
    campaignA,
    user1,
    mockRedis,
    3600,
  );
  const changedDuplicate = await tracker.trackCampaignUniqueUser(
    campaignA,
    user1,
    mockRedis,
    3600,
  );
  const changed2 = await tracker.trackCampaignUniqueUser(
    campaignA,
    user2,
    mockRedis,
    3600,
  );

  assert.equal(changed1, true);
  assert.equal(changedDuplicate, false);
  assert.equal(changed2, true);
  assert.equal(
    expiries.get(tracker.getCampaignUniqueUsersKey(campaignA)),
    3600,
  );

  const countA = await tracker.getCampaignUniqueUsers(campaignA, mockRedis);
  assert.equal(countA, 2);

  await tracker.trackCampaignUniqueUser(campaignB, user2, mockRedis);
  await tracker.trackCampaignUniqueUser(campaignB, "usr_charlie", mockRedis);
  const combinedCount = await tracker.getCombinedCampaignUniqueUsers(
    [campaignA, campaignB],
    mockRedis,
  );
  assert.equal(combinedCount, 3);
  console.log(
    "  ✔ HyperLogLog (hllAdd, hllCount, union) verified with mock client",
  );

  // 3. Live Redis HyperLogLog check if Redis is connected
  if (redis.client.status === "ready" || redis.client.status === "connect") {
    const liveCampaignId = `cmp_hll_live_${Date.now()}`;
    await tracker.trackCampaignUniqueUser(
      liveCampaignId,
      "u_1",
      redis.client,
      60,
    );
    await tracker.trackCampaignUniqueUser(
      liveCampaignId,
      "u_1",
      redis.client,
      60,
    );
    await tracker.trackCampaignUniqueUser(
      liveCampaignId,
      "u_2",
      redis.client,
      60,
    );
    const liveCount = await tracker.getCampaignUniqueUsers(
      liveCampaignId,
      redis.client,
    );
    assert.equal(liveCount, 2);
    await redis.client.del(tracker.getCampaignUniqueUsersKey(liveCampaignId));
    console.log("  ✔ Live Redis HyperLogLog PFADD/PFCOUNT verified");
  }
}

const isDirectRun =
  process.argv[1]?.endsWith("promotion-probabilistic.test.ts") ?? false;
if (isDirectRun) {
  runProbabilisticTests()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
