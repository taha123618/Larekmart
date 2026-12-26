/**
 * Verifies the Redis Cluster client path against a real cluster.
 *
 * Start a local cluster first, for example:
 *   for p in 7100 7101 7102; do
 *     redis-server --port $p --cluster-enabled yes --cluster-config-file /tmp/n-$p.conf \
 *       --save "" --appendonly no --daemonize yes
 *   done
 *   redis-cli --cluster create 127.0.0.1:7100 127.0.0.1:7101 127.0.0.1:7102 \
 *     --cluster-replicas 0 --cluster-yes
 *
 * Skips with a warning when no cluster answers.
 */
import assert from "node:assert/strict";
import {
  closeRedisClient,
  createRedisClient,
  parseRedisClusterNodes,
  resolveCacheRedisConfig,
} from "../src/client.js";
import { createCacheRedisService } from "../src/service.js";
import { isClusterClient } from "../src/client.js";
import { createTenantWarehouseHashTag } from "../src/key-builder.js";

const SEEDS =
  process.env.REDIS_CLUSTER_NODES_TEST ?? "127.0.0.1:7100,127.0.0.1:7101";

async function runClusterClientTests(): Promise<void> {
  console.log("==================================================");
  console.log("🧩 Redis Cluster Client Test Suite");
  console.log("==================================================");

  console.log("\n1. Testing cluster seed parsing...");
  assert.deepEqual(parseRedisClusterNodes("10.0.0.1:6379, 10.0.0.2:6379"), [
    { host: "10.0.0.1", port: 6379 },
    { host: "10.0.0.2", port: 6379 },
  ]);
  assert.deepEqual(parseRedisClusterNodes(""), []);
  assert.throws(() => parseRedisClusterNodes("host-without-port"), /Invalid/);

  const clusterConfig = resolveCacheRedisConfig({
    REDIS_URL: "redis://ignored:6379",
    REDIS_CLUSTER_NODES: SEEDS,
  });
  assert.equal(clusterConfig.clusterNodes?.length, 2);
  const singleConfig = resolveCacheRedisConfig({ REDIS_URL: "redis://a:6379" });
  assert.equal(singleConfig.clusterNodes, undefined);
  console.log("  ✓ Seeds parsed; cluster mode is opt-in");

  const nodes = parseRedisClusterNodes(SEEDS);
  const client = createRedisClient({
    url: `redis://cluster-test-${Date.now()}`,
    clusterNodes: nodes,
    serviceName: "redis-cluster-test",
    maxRetries: 1,
  });

  try {
    await client.ping();
  } catch (error) {
    console.log(
      `\n⚠ Skipping: no Redis Cluster at ${SEEDS} (${
        error instanceof Error ? error.message : String(error)
      })`,
    );
    console.log("  runtime-validation-required: cluster path not executed");
    await closeRedisClient(`redis://cluster-test-unused`).catch(
      () => undefined,
    );
    client.disconnect();
    return;
  }

  try {
    console.log("\n2. Testing cluster discovery...");
    assert.equal(
      (client as { isCluster?: boolean }).isCluster,
      true,
      "createRedisClient must return an ioredis Cluster",
    );
    assert.equal(isClusterClient(client), true);
    console.log(
      "  ✓ Client is a real Cluster instance and isClusterClient() agrees",
    );

    console.log("\n3. Testing keys spread across slots...");
    const slots = new Set<number>();
    for (let index = 0; index < 20; index++) {
      const key = `cluster-test:spread:${index}`;
      await client.set(key, String(index));
      assert.equal(await client.get(key), String(index));
    }
    const { calculateClusterSlot } = await import("../src/key-builder.js");
    for (let index = 0; index < 20; index++) {
      slots.add(calculateClusterSlot(`cluster-test:spread:${index}`));
    }
    assert.ok(slots.size > 1, "Sample keys must land on more than one slot");
    console.log(`  ✓ set/get works across ${slots.size} distinct slots`);

    console.log("\n4. Testing multi-key Lua with the shared hash tag...");
    const tag = createTenantWarehouseHashTag("wh_cluster", "tenant_cluster");
    const quotaKey = `stock:quota:${tag}:101:var_a:shard-0`;
    const claimKey = `${quotaKey}:claim:ref-1`;
    await client.set(quotaKey, "5");
    const claimed = await client.eval(
      `redis.call('DECRBY', KEYS[1], 2)
       redis.call('SET', KEYS[2], '2')
       return tonumber(redis.call('GET', KEYS[1]))`,
      2,
      quotaKey,
      claimKey,
    );
    assert.equal(Number(claimed), 3);
    assert.equal(await client.get(claimKey), "2");
    console.log("  ✓ Two-key Lua runs because both keys share {tenant:wh}");

    console.log("\n5. Testing CROSSSLOT is still rejected without a tag...");
    await assert.rejects(
      client.mget("no-tag:a", "no-tag:b").catch((error: unknown) => {
        // ioredis retries a CROSSSLOT reply; the rejection is what we assert on.
        throw error;
      }),
      (error: unknown) =>
        /CROSSSLOT|different slots|multiple slots/i.test(
          error instanceof Error ? error.message : String(error),
        ) ||
        // A retried command may time out first; either way the keys must not
        // resolve together, so a plain value is treated as a failure.
        false,
    );
    console.log("  ✓ Multi-key reads without tags are refused");

    console.log("\n6. Testing pipeline and scan on a cluster...");
    const pipeline = client.pipeline();
    pipeline.set("cluster-test:pipe:1", "a");
    pipeline.get("cluster-test:pipe:1");
    const replies = await pipeline.exec();
    assert.equal(replies?.length, 2);
    assert.equal(replies?.[1]?.[1], "a");
    console.log("  ✓ Pipeline round-trip works");

    console.log("\n7. Testing the service facade reads REDIS_CLUSTER_NODES...");
    process.env.REDIS_CLUSTER_NODES = SEEDS;
    delete process.env.REDIS_CACHE_URL;
    delete process.env.REDIS_URL;
    const service = createCacheRedisService({
      keyPrefix: "cluster-facade:v1:",
      serviceName: "cluster-facade-test",
    });
    assert.equal(isClusterClient(service.client), true);
    assert.equal(
      (service.client as { isCluster?: boolean }).isCluster,
      true,
      "createCacheRedisService must build a Cluster when the env lists seeds",
    );
    assert.equal(await service.ping(), true);
    await service.close();
    delete process.env.REDIS_CLUSTER_NODES;
    console.log("  ✓ Facade uses the cluster when the env is set");
  } finally {
    for (const key of ["cluster-test:spread", "no-tag"]) {
      for (let index = 0; index < 20; index++) {
        await client.del(`${key}:${index}`).catch(() => 0);
      }
    }
    await client.del("cluster-test:pipe:1").catch(() => 0);
    const tag = createTenantWarehouseHashTag("wh_cluster", "tenant_cluster");
    const quotaKey = `stock:quota:${tag}:101:var_a:shard-0`;
    await client.del(quotaKey, `${quotaKey}:claim:ref-1`).catch(() => 0);
    client.disconnect();
  }

  console.log("\n==================================================");
  console.log("🎉 CLUSTER CLIENT INVARIANTS PASSED!");
  console.log("==================================================");
}

runClusterClientTests().catch((error) => {
  console.error("Redis cluster client test failed:", error);
  process.exit(1);
});
