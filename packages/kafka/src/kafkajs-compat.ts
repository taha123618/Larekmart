import path from "node:path";
import { createRequire } from "node:module";

export interface KafkaJsCompatResult {
  applied: boolean;
  reason?: string;
  socketFactory?: () => (options: any) => any;
}

let cachedResult: KafkaJsCompatResult | null = null;

/**
 * Isolated Node.js 20+ compatibility shim for KafkaJS 2.x.
 *
 * Addresses two upstream KafkaJS 2.2.x runtime defects under Node 20+:
 * 1. `RequestQueue.prototype.scheduleCheckPendingRequests` passes negative timeouts
 *    to `setTimeout`, causing `TimeoutNegativeWarning` and response-correlation races.
 * 2. `socket.write` can throw synchronous `ERR_STREAM_WRITE_AFTER_END` when a broker
 *    closes an idle/rebalancing connection while requests are still flushing.
 *
 * Safety & maintainability guards:
 * - Opt-out via `KAFKAJS_DISABLE_NODE20_PATCH=true`.
 * - Strictly version-gated to KafkaJS `2.x` (`package.json` major version check);
 *   no-ops automatically if upgraded to KafkaJS 3.x+ or an alternative client.
 * - Fails open without throwing if internal KafkaJS file layout changes.
 */
export function applyKafkaJsNode20Compat(): KafkaJsCompatResult {
  if (cachedResult) {
    return cachedResult;
  }

  if (process.env.KAFKAJS_DISABLE_NODE20_PATCH === "true") {
    cachedResult = {
      applied: false,
      reason: "disabled via KAFKAJS_DISABLE_NODE20_PATCH=true",
    };
    return cachedResult;
  }

  try {
    const req =
      typeof require !== "undefined" ? require : createRequire(import.meta.url);
    const kafkajsMain = req.resolve("kafkajs");
    const kafkajsRoot = path.dirname(kafkajsMain);

    // Version guard: only patch KafkaJS 2.x internals.
    const pkgPath = path.join(kafkajsRoot, "package.json");
    const pkg = req(pkgPath) as { version?: string };
    const version = String(pkg?.version || "");
    if (!version.startsWith("2.")) {
      cachedResult = {
        applied: false,
        reason: `skipped for unsupported kafkajs version "${version}" (expected 2.x)`,
      };
      return cachedResult;
    }

    // 1. Guard RequestQueue negative timeout scheduling
    const rqPath = path.join(kafkajsRoot, "src/network/requestQueue/index.js");
    const RequestQueue = req(rqPath);
    if (
      RequestQueue?.prototype?.scheduleCheckPendingRequests &&
      !(RequestQueue.prototype.scheduleCheckPendingRequests as any)._isPatched
    ) {
      const patchedSchedule = function (this: any) {
        const scheduleAt = (this.throttledUntil || 0) - Date.now();
        if ((!this.pending || this.pending.length === 0) && scheduleAt <= 0) {
          return;
        }
        if (!this.throttleCheckTimeoutId) {
          const timeoutMs = scheduleAt > 0 ? scheduleAt : 100;
          this.throttleCheckTimeoutId = setTimeout(() => {
            this.throttleCheckTimeoutId = null;
            this.checkPendingRequests();
          }, timeoutMs);
        }
      };
      (patchedSchedule as any)._isPatched = true;
      RequestQueue.prototype.scheduleCheckPendingRequests = patchedSchedule;
    }

    // 2. Wrap socketFactory via public KafkaJS `socketFactory` option rather than
    //    mutating Node's module cache globally.
    const sfPath = path.join(kafkajsRoot, "src/network/socketFactory.js");
    const originalFactoryModule = req(sfPath);
    let safeSocketFactory: (() => (options: any) => any) | undefined;

    if (typeof originalFactoryModule === "function") {
      safeSocketFactory = function () {
        const rawFactory = originalFactoryModule();
        return function (options: any) {
          const socket = rawFactory(options);
          const originalWrite = socket.write;
          socket.write = function (
            this: any,
            _chunk: any,
            encoding: any,
            cb: any,
          ) {
            if (this.destroyed || this.writableEnded || !this.writable) {
              if (typeof encoding === "function") encoding();
              else if (typeof cb === "function") cb();
              return false;
            }
            try {
              return originalWrite.apply(this, arguments as any);
            } catch (err: any) {
              if (
                err &&
                (err.code === "ERR_STREAM_WRITE_AFTER_END" ||
                  err.message?.includes("write after end"))
              ) {
                return false;
              }
              throw err;
            }
          };
          return socket;
        };
      };
    }

    cachedResult = {
      applied: true,
      socketFactory: safeSocketFactory,
    };
    return cachedResult;
  } catch (err) {
    cachedResult = {
      applied: false,
      reason: `fail-open: ${err instanceof Error ? err.message : String(err)}`,
    };
    return cachedResult;
  }
}
