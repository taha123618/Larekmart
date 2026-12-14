import {
  createCacheRedisService,
  createStateRedisService,
  type RedisService,
} from "@repo/redis";
import { env } from "../config/env.js";

let redisInstance: RedisService | null = null;
let stateRedisInstance: RedisService | null = null;

export function getRedisService(): RedisService {
  if (!redisInstance) {
    redisInstance = createCacheRedisService({
      url: process.env.REDIS_CACHE_URL ?? env.REDIS_URL,
      keyPrefix: env.REDIS_KEY_PREFIX,
      serviceName: "pricing-service",
    });
  }
  return redisInstance;
}

export function getStateRedisService(): RedisService {
  if (!stateRedisInstance) {
    stateRedisInstance = createStateRedisService({
      url: process.env.REDIS_STATE_URL ?? env.REDIS_URL,
      keyPrefix: env.REDIS_KEY_PREFIX,
      serviceName: "pricing-service-state",
    });
  }
  return stateRedisInstance;
}

export const redis = getRedisService();
export const stateRedis = getStateRedisService();
