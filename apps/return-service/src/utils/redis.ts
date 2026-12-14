/**
 * Return-service Redis handle.
 *
 * Everything Redis-related for this service is declared here once, through
 * `@repo/redis`'s per-service facade: the connection, the `return:v1:` key
 * namespace, health check, and distributed cluster leader locking for the outbox sweeper.
 */
import {
  createCacheRedisService,
  createStateRedisService,
} from "@repo/redis";
import type { RedisService } from "@repo/redis";
import { env } from "../config/env.js";

export const REDIS_URL =
  process.env.REDIS_CACHE_URL ?? env.REDIS_URL ?? "redis://localhost:6379";

export const redis: RedisService = createCacheRedisService({
  url: REDIS_URL,
  keyPrefix: "return:v1:",
  serviceName: "return-service",
  logger: console,
});

export const stateRedis: RedisService = createStateRedisService({
  url: process.env.REDIS_STATE_URL ?? REDIS_URL,
  keyPrefix: "return:v1:",
  serviceName: "return-service-state",
  logger: console,
});
