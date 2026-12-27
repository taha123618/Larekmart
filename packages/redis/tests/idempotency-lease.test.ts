import assert from "node:assert/strict";
import { Redis } from "ioredis";
import {
  acquireIdempotencyLock,
  releaseIdempotencyLock,
  renewIdempotencyLease,
  startIdempotencyLeaseRenewal,
  type StoredIdempotencyRecord,
} from "../src/idempotency.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function runIdempotencyLeaseTests(): Promise<void> {
  console.log("==================================================");
  console.log("⚡ @repo/redis Idempotency Lease Regression Tests");
  console.log("==================================================");

  const client = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
    maxRetriesPerRequest: 2,
  });
  await client.ping();

  const prefix = `test:idempotency:lease:${Date.now()}:${Math.random().toString(36).slice(2)}`;

  try {
    // 1. A renewed lease must not be reclaimed using the immutable createdAt age
    console.log(
      "\n1. Testing renewed lease is not stolen after createdAt age...",
    );
    {
      const key = `${prefix}:renewed`;
      const lock = await acquireIdempotencyLock(client, key, {
        lockTtlMs: 150,
      });
      assert.equal(lock.status, "acquired", "Initial lock must be acquired");
      if (lock.status !== "acquired") throw new Error("unreachable");

      await sleep(70);
      const renewed = await renewIdempotencyLease(
        client,
        key,
        lock.ownerToken,
        1200,
      );
      assert.equal(renewed, true, "Owner must be able to renew its lease");

      const stored = JSON.parse(
        (await client.get(key)) ?? "{}",
      ) as StoredIdempotencyRecord;
      assert.equal(stored.state, "IN_PROGRESS");
      assert.equal(typeof stored.renewedAt, "number");
      assert.ok(
        (stored.leaseExpiresAt ?? 0) > Date.now(),
        "Renewal metadata must record a future lease expiry",
      );

      // Wait past the original 150ms createdAt-based TTL while the renewed
      // lease is still live. The old buggy reclamation compared createdAt age
      // and would steal this lock.
      await sleep(110);
      const contender = await acquireIdempotencyLock(client, key, {
        lockTtlMs: 1000,
      });
      assert.equal(
        contender.status,
        "conflict",
        "Live renewed lease must not be reclaimed based on createdAt age",
      );

      assert.equal(
        await renewIdempotencyLease(client, key, "wrong-owner", 500),
        false,
        "Non-owner must not renew the lease",
      );
      assert.equal(
        await renewIdempotencyLease(client, key, lock.ownerToken, 500),
        true,
        "Current owner must still renew the lease",
      );

      assert.equal(
        await releaseIdempotencyLock(client, key, {
          ownerToken: "wrong-owner",
        }),
        false,
        "Non-owner must not release the lease",
      );
      assert.equal(
        await releaseIdempotencyLock(client, key, {
          ownerToken: lock.ownerToken,
        }),
        true,
        "Current owner must release the lease",
      );
      console.log(
        "  ✓ Renewed lease survives createdAt age, owner-fenced renew/release verified",
      );
    }

    // 2. Stale in-progress record without expiry (PTTL = -1) is atomically reclaimed
    console.log("\n2. Testing stale lock with no TTL is reclaimed...");
    {
      const key = `${prefix}:stale`;
      const stale: StoredIdempotencyRecord = {
        state: "IN_PROGRESS",
        createdAt: Date.now() - 60_000,
        token: "stale-owner",
      };
      await client.set(key, JSON.stringify(stale));
      const lock = await acquireIdempotencyLock(client, key, {
        lockTtlMs: 500,
      });
      assert.equal(lock.status, "acquired", "Stale lock must be reclaimed");
      if (lock.status === "acquired") {
        assert.notEqual(lock.ownerToken, "stale-owner");
      }
      console.log("  ✓ Expired/no-TTL stale lock reclaimed atomically");
    }

    // 3. Live lease with old createdAt must not be reclaimed
    console.log(
      "\n3. Testing live lease with old createdAt remains protected...",
    );
    {
      const key = `${prefix}:live`;
      const live: StoredIdempotencyRecord = {
        state: "IN_PROGRESS",
        createdAt: Date.now() - 120_000,
        token: "live-owner",
      };
      await client.set(key, JSON.stringify(live), "PX", 5000);
      const contender = await acquireIdempotencyLock(client, key, {
        lockTtlMs: 500,
      });
      assert.equal(
        contender.status,
        "conflict",
        "Live lease must not be reclaimed regardless of createdAt age",
      );
      console.log("  ✓ Live lease stays protected");
    }

    // 4. Background renewal keeps lease alive and reports loss exactly once
    console.log("\n4. Testing startIdempotencyLeaseRenewal lifecycle...");
    {
      const key = `${prefix}:renewal-loop`;
      const lock = await acquireIdempotencyLock(client, key, {
        lockTtlMs: 300,
      });
      assert.equal(lock.status, "acquired");
      if (lock.status !== "acquired") throw new Error("unreachable");

      const lostEvents: string[] = [];
      const handle = startIdempotencyLeaseRenewal(
        client,
        key,
        lock.ownerToken,
        {
          lockTtlMs: 400,
          intervalMs: 40,
          onLeaseLost: (err) => lostEvents.push(err.name),
        },
      );

      await sleep(110);
      const pttl = await client.pttl(key);
      assert.equal(handle.hasLease(), true, "Lease must still be held");
      assert.equal(handle.failureCount(), 0);
      assert.ok(pttl > 200, "Background renewal must extend the TTL");

      // Simulate external lease loss (key cleared)
      await client.del(key);
      await sleep(150);

      assert.equal(handle.hasLease(), false, "Lost lease must be reported");
      assert.equal(handle.failureCount(), 1);
      assert.deepEqual(lostEvents, ["IdempotencyLeaseLostError"]);
      handle.stop();
      handle.stop();
      await sleep(80);
      assert.equal(lostEvents.length, 1, "onLeaseLost must fire exactly once");
      console.log(
        "  ✓ Background renewal extends lease and fires onLeaseLost once on loss",
      );
    }

    console.log(
      "\n==================================================\n🎉 All Idempotency Lease Regression Tests Passed\n==================================================",
    );
  } finally {
    const keys = await client.keys(`${prefix}:*`);
    if (keys.length > 0) {
      await client.del(...keys);
    }
    await client.quit();
  }
}

runIdempotencyLeaseTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("❌ Idempotency lease regression tests failed:", err);
    process.exit(1);
  });
