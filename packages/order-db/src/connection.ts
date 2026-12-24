import mongoose from "mongoose";

// Imported for its side effect: registering the model on the default connection, which
// is the connection `syncIndexes()` walks. Keep this in step with the models in `src/`.
import "./order-model";
import "./order-idempotency-model";
import "./outbox-model";
import "./saga-ack-model";

let isConnected = false;

/**
 * Whether to reconcile MongoDB's indexes with the Mongoose schemas on connect.
 *
 * `syncIndexes()` makes the database match the models: it creates indexes the schemas
 * declare and **drops every index no schema declares** (the `_id` index is always kept).
 *
 * Dropping is the whole point — Mongoose's default `autoIndex` only ever creates, so an
 * index removed from a schema lingers in the database forever as dead write overhead.
 * But dropping is also destructive by design: an index created directly in MongoDB, for
 * a query the schemas don't describe, will be removed. Because of that the sync is
 * opt-out outside production and opt-in inside it:
 *
 * - `MONGO_SYNC_INDEXES=true`  -> always sync, including production
 * - `MONGO_SYNC_INDEXES=false` -> never sync, in any environment
 * - unset                      -> sync everywhere except production
 *
 * Enable it in production only once you are confident no hand-managed indexes exist there.
 */
const shouldSyncIndexes = (): boolean => {
  const flag = process.env.MONGO_SYNC_INDEXES;

  if (flag === "true") return true;
  if (flag === "false") return false;

  return process.env.NODE_ENV !== "production";
};

/**
 * Reconciles the indexes in MongoDB with the schemas registered on the default
 * connection, logging anything that was dropped.
 *
 * Deliberately never throws: a failed sync leaves indexes missing (a performance
 * problem) rather than corrupting data, so it is logged and startup continues.
 */
export const syncOrderIndexes = async (): Promise<void> => {
  try {
    const dropped = await mongoose.connection.syncIndexes();
    const droppedCount = Object.values(dropped).reduce(
      (total, names) => total + names.length,
      0,
    );

    if (droppedCount > 0) {
      console.log(
        `Dropped ${droppedCount} index(es) not declared by the schemas:`,
        dropped,
      );
    } else {
      console.log("MongoDB indexes match the Mongoose schemas");
    }
  } catch (error) {
    console.error("MongoDB index sync failed:", error);
  }
};

export interface OrderDBConnectionOptions {
  readPreference?:
    | "primary"
    | "primaryPreferred"
    | "secondary"
    | "secondaryPreferred"
    | "nearest";
  maxPoolSize?: number;
  minPoolSize?: number;
}

/**
 * Verifies the connected MongoDB topology can run multi-document transactions.
 *
 * Transactions require a replica set or a sharded cluster (mongos). Saving an
 * order and its outbox event non-transactionally in production can leave them
 * permanently inconsistent, so production startup fails fast on standalone.
 */
export const assertOrderDBTransactionSupport = async (): Promise<void> => {
  const adminDb = mongoose.connection.db?.admin();
  if (!adminDb) {
    throw new Error(
      "Order database connection is not ready to verify transaction support",
    );
  }

  const hello = await adminDb.command({ hello: 1 });
  const supportsTransactions =
    typeof hello.setName === "string" || hello.msg === "isdbgrid";

  if (!supportsTransactions) {
    throw new Error(
      "Order service requires MongoDB transaction support (replica set or sharded cluster) in production",
    );
  }
};

export const connectOrderDB = async (options?: OrderDBConnectionOptions) => {
  if (isConnected) return;

  const mongoUrl = process.env.MONGO_URL || process.env.MONGODB_URI;
  if (!mongoUrl) {
    throw new Error("MONGO_URL (or MONGODB_URI) is not defined in env file!");
  }

  const connectOptions: mongoose.ConnectOptions = {
    maxPoolSize:
      options?.maxPoolSize ?? Number(process.env.MONGO_MAX_POOL_SIZE || 100),
    minPoolSize:
      options?.minPoolSize ?? Number(process.env.MONGO_MIN_POOL_SIZE || 5),
    readPreference:
      (options?.readPreference ??
        (process.env
          .MONGO_READ_PREFERENCE as mongoose.ConnectOptions["readPreference"])) ||
      "primaryPreferred",
  };

  try {
    await mongoose.connect(mongoUrl, connectOptions);

    if (process.env.NODE_ENV === "production") {
      try {
        await assertOrderDBTransactionSupport();
      } catch (txSupportError) {
        await mongoose.disconnect().catch(() => {});
        throw txSupportError;
      }
    }

    isConnected = true;
    console.log("Connected to MongoDB database successfully");

    if (shouldSyncIndexes()) {
      await syncOrderIndexes();
    }
  } catch (error) {
    console.error("MongoDB connection failed:", error);
    throw error;
  }
};

/**
 * Checks if the connected MongoDB instance is a sharded cluster (mongos router)
 * and enables horizontal sharding on the orders collection with a hashed userId shard key.
 * If running on a standalone or single-replica instance (e.g. dev/CI), it logs and exits cleanly.
 */
export const ensureOrderCollectionSharded = async (): Promise<{
  sharded: boolean;
  reason?: string;
}> => {
  try {
    const adminDb = mongoose.connection.db?.admin();
    if (!adminDb) {
      return { sharded: false, reason: "No active database connection" };
    }

    const serverStatus = await adminDb.command({ isMaster: 1 });
    // mongos returns msg: "isdbgrid" in isMaster / hello command
    if (serverStatus.msg !== "isdbgrid") {
      return {
        sharded: false,
        reason:
          "Standalone or replica set detected (not mongos router); sharding omitted.",
      };
    }

    const dbName = mongoose.connection.name || "order_db";
    try {
      await adminDb.command({ enableSharding: dbName });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("already enabled")) {
        throw error;
      }
    }

    const collections = [
      { name: `${dbName}.orders`, key: { userId: "hashed" } },
      {
        name: `${dbName}.seller_order_projections`,
        key: { sellerId: "hashed" },
      },
    ];
    let shardedCount = 0;
    const failures: string[] = [];

    for (const collection of collections) {
      try {
        await adminDb.command({
          shardCollection: collection.name,
          key: collection.key,
        });
        shardedCount++;
        console.log(
          `[order-db] Sharding enabled for ${collection.name} on ${JSON.stringify(collection.key)}`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("already sharded")) {
          shardedCount++;
        } else {
          failures.push(`${collection.name}: ${message}`);
        }
      }
    }

    if (failures.length > 0) {
      console.warn(
        "[order-db] Some collections were not sharded:",
        failures.join("; "),
      );
    }
    if (shardedCount === 0) {
      return {
        sharded: false,
        reason: failures.join("; ") || "No collections sharded",
      };
    }
    return {
      sharded: true,
      ...(failures.length > 0 ? { reason: failures.join("; ") } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      message.includes("already sharded") ||
      message.includes("already enabled")
    ) {
      return { sharded: true };
    }
    console.warn("[order-db] Sharding configuration check notice:", message);
    return { sharded: false, reason: message };
  }
};
