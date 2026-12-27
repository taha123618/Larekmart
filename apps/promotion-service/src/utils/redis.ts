import {
  createCacheRedisService,
  createStateRedisService,
  type RedisService,
} from "@repo/redis";
import { env } from "../config/env.js";

export const redis: RedisService = createCacheRedisService({
  url: process.env.REDIS_CACHE_URL ?? env.REDIS_URL,
  keyPrefix: env.REDIS_KEY_PREFIX,
  serviceName: "promotion-service",
});

export const stateRedis: RedisService = createStateRedisService({
  url: process.env.REDIS_STATE_URL ?? env.REDIS_URL,
  keyPrefix: env.REDIS_KEY_PREFIX,
  serviceName: "promotion-service-state",
});
