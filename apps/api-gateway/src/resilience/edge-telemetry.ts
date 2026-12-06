import { CountMinSketch, hllAdd, hllCount } from "@repo/redis";
import { redis } from "../utils/redis.js";

const EDGE_HLL_TTL_SECONDS = 7 * 24 * 60 * 60;

export const edgeIpFrequencySketch = new CountMinSketch({
  epsilon: 0.002,
  delta: 0.01,
});

function dailyVisitorHllKey(day?: string): string {
  const isoDay = day || new Date().toISOString().slice(0, 10);
  return redis.keys.simple(`hll:dau:${isoDay}`);
}

/**
 * Records edge request frequency in Count-Min Sketch and unique visitor in Redis HyperLogLog.
 */
export function recordEdgeTraffic(clientIp: string, visitorId?: string): void {
  if (clientIp) {
    edgeIpFrequencySketch.increment(clientIp);
  }
  if (visitorId && redis.client?.status === "ready") {
    void hllAdd(
      redis.client,
      dailyVisitorHllKey(),
      visitorId,
      EDGE_HLL_TTL_SECONDS,
    ).catch(() => {});
  }
}

export function getEstimatedIpTraffic(clientIp: string): number {
  return clientIp ? edgeIpFrequencySketch.estimate(clientIp) : 0;
}

export async function getApproxDailyActiveVisitors(
  day?: string,
): Promise<number> {
  return hllCount(redis.client, dailyVisitorHllKey(day));
}
