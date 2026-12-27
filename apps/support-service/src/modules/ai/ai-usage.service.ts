import "reflect-metadata";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import crypto from "node:crypto";
import {
  cacheIncr,
  cacheRead,
  cacheSet,
  checkRateLimit,
  createKeyBuilder,
  type RedisClient,
} from "@repo/redis";
import type { AiSupportHistoryMessage } from "@repo/types";
import { RedisService } from "../../redis/redis.service.js";
import { aiCacheEventsTotal } from "../../observability/metrics.js";
import {
  AI_CONFIG,
  getAiConfig,
  mergeAiConfig,
  type AiConfig,
  type AiConfigOverrides,
} from "./ai.config.js";

const keys = createKeyBuilder("support:v1:ai:");
const RATE_LIMIT_WINDOW_SECONDS = 60;
const MAX_CONVERSATION_MESSAGES = 20;
const MAX_MEMORY_CACHE_ENTRIES = 200;
const MAX_MEMORY_CONVERSATIONS = 200;
const IDENTITY_HASH_LENGTH = 32;
const CACHE_KEY_HASH_LENGTH = 40;

export type AiUsageRejectionCode = "RATE_LIMITED" | "QUOTA_EXCEEDED";

export interface AiUsageAcquireOptions {
  /** Enforce the daily token quota (only meaningful when a model consumes tokens). */
  checkQuota?: boolean;
}

export interface AiUsageDecision {
  allowed: boolean;
  code?: AiUsageRejectionCode;
  retryAfterSeconds?: number;
  limit: number;
  remaining: number;
  quota?: { used: number; limit: number };
}

interface RateLimitOutcome {
  allowed: boolean;
  remaining: number;
  resetIn: number;
}

interface StoredConversation {
  messages: AiSupportHistoryMessage[];
  updatedAt: string;
}

interface MemoryEntry<T> {
  value: T;
  expiresAt: number;
}

function sha256(value: string, length: number): string {
  return crypto
    .createHash("sha256")
    .update(value)
    .digest("hex")
    .slice(0, length);
}

function safeConversationId(conversationId: string): string {
  return /^[a-zA-Z0-9_-]{8,64}$/.test(conversationId)
    ? conversationId
    : sha256(conversationId, 24);
}

/**
 * Shared AI runtime state: per-identity rate limits, daily token quotas,
 * response caching, request de-duplication (single-flight) and per-identity
 * conversation history. Uses Redis when configured and falls back to bounded
 * in-process state so local development and unit tests work without Redis.
 */
@Injectable()
export class AiUsageService {
  private readonly logger = new Logger(AiUsageService.name);
  private readonly config: AiConfig;

  private readonly memoryWindows = new Map<
    string,
    { count: number; resetAt: number }
  >();
  private readonly memoryCache = new Map<string, MemoryEntry<unknown>>();
  private readonly memoryConversations = new Map<
    string,
    MemoryEntry<StoredConversation>
  >();
  private readonly memoryDailyTokens = new Map<string, MemoryEntry<number>>();
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(
    @Optional() @Inject(RedisService) private readonly redis?: RedisService,
    @Optional() @Inject(AI_CONFIG) configOverrides?: AiConfigOverrides,
  ) {
    this.config = mergeAiConfig(getAiConfig(), configOverrides);
  }

  /**
   * Enforces the per-identity rate limit and, when requested, the daily token
   * quota before a request is allowed to reach an AI model.
   */
  async acquire(
    identity: string,
    options: AiUsageAcquireOptions = {},
  ): Promise<AiUsageDecision> {
    const idHash = sha256(identity || "anonymous", IDENTITY_HASH_LENGTH);
    const limit = this.config.rateLimitPerMinute;
    const rate = await this.consumeRateLimit(idHash, limit);

    if (!rate.allowed) {
      return {
        allowed: false,
        code: "RATE_LIMITED",
        retryAfterSeconds: rate.resetIn,
        limit,
        remaining: rate.remaining,
      };
    }

    if (options.checkQuota && this.config.dailyTokenQuota > 0) {
      const used = await this.getDailyTokensByHash(idHash);
      const quota = { used, limit: this.config.dailyTokenQuota };
      if (used >= this.config.dailyTokenQuota) {
        return {
          allowed: false,
          code: "QUOTA_EXCEEDED",
          limit,
          remaining: rate.remaining,
          quota,
        };
      }
      return { allowed: true, limit, remaining: rate.remaining, quota };
    }

    return { allowed: true, limit, remaining: rate.remaining };
  }

  /** Records token consumption against the caller's daily quota. */
  async addDailyTokens(identity: string, tokens: number): Promise<number> {
    const delta = Math.max(0, Math.floor(tokens));
    const idHash = sha256(identity || "anonymous", IDENTITY_HASH_LENGTH);
    if (delta === 0) return this.getDailyTokensByHash(idHash);

    const key = this.tokenKey(idHash);
    const client = this.stateClient();
    if (client) {
      const value = await cacheIncr(client, key, 86_400);
      if (value !== null) return value;
    }

    const now = Date.now();
    const entry = this.memoryDailyTokens.get(key);
    if (!entry || entry.expiresAt <= now) {
      this.memoryDailyTokens.set(key, {
        value: delta,
        expiresAt: now + 86_400_000,
      });
      return delta;
    }
    entry.value += delta;
    return entry.value;
  }

  async getDailyTokenUsage(identity: string): Promise<number> {
    const idHash = sha256(identity || "anonymous", IDENTITY_HASH_LENGTH);
    return this.getDailyTokensByHash(idHash);
  }

  /** Returns a cached answer if present and still fresh. */
  async getCachedAnswer<T>(cacheKey: string): Promise<T | null> {
    const key = keys.namespace(
      "cache",
      sha256(cacheKey, CACHE_KEY_HASH_LENGTH),
    );
    const client = this.cacheClient();
    if (client) {
      const result = await cacheRead<T>(client, key);
      if (result.status === "hit") {
        aiCacheEventsTotal.inc({ result: "hit" });
        return result.value;
      }
      if (result.status === "miss") {
        aiCacheEventsTotal.inc({ result: "miss" });
        return null;
      }
      aiCacheEventsTotal.inc({ result: "error" });
      const fallback = this.memoryCache.get(key);
      return fallback && fallback.expiresAt > Date.now()
        ? (fallback.value as T)
        : null;
    }

    const entry = this.memoryCache.get(key);
    if (entry && entry.expiresAt > Date.now()) {
      aiCacheEventsTotal.inc({ result: "hit" });
      return entry.value as T;
    }
    aiCacheEventsTotal.inc({ result: "miss" });
    return null;
  }

  async setCachedAnswer<T>(
    cacheKey: string,
    value: T,
    ttlSeconds?: number,
  ): Promise<void> {
    const ttl = ttlSeconds ?? this.config.cacheTtlSeconds;
    if (ttl <= 0) return;

    const key = keys.namespace(
      "cache",
      sha256(cacheKey, CACHE_KEY_HASH_LENGTH),
    );
    const client = this.cacheClient();
    if (client) {
      await cacheSet(client, key, value, ttl);
      return;
    }

    if (this.memoryCache.size >= MAX_MEMORY_CACHE_ENTRIES) {
      const oldest = this.memoryCache.keys().next().value;
      if (oldest !== undefined) this.memoryCache.delete(oldest);
    }
    this.memoryCache.set(key, {
      value,
      expiresAt: Date.now() + ttl * 1000,
    });
  }

  /**
   * Collapses concurrent identical work into one execution. Followers await the
   * leader's promise instead of issuing duplicate model calls.
   */
  async runSingleFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const flightKey = sha256(key, CACHE_KEY_HASH_LENGTH);
    const existing = this.inFlight.get(flightKey) as Promise<T> | undefined;
    if (existing) return existing;

    const promise = (async () => {
      try {
        return await fn();
      } finally {
        this.inFlight.delete(flightKey);
      }
    })();
    this.inFlight.set(flightKey, promise);
    return promise;
  }

  async getConversation(
    identity: string,
    conversationId: string,
  ): Promise<AiSupportHistoryMessage[]> {
    const key = this.conversationKey(identity, conversationId);
    const client = this.stateClient();
    if (client) {
      const result = await cacheRead<StoredConversation>(client, key);
      if (result.status === "hit" && Array.isArray(result.value.messages)) {
        return result.value.messages;
      }
      return [];
    }

    const entry = this.memoryConversations.get(key);
    if (!entry || entry.expiresAt <= Date.now()) return [];
    return entry.value.messages;
  }

  async appendConversation(
    identity: string,
    conversationId: string,
    messages: AiSupportHistoryMessage[],
  ): Promise<AiSupportHistoryMessage[]> {
    if (messages.length === 0) {
      return this.getConversation(identity, conversationId);
    }

    const key = this.conversationKey(identity, conversationId);
    const existing = await this.getConversation(identity, conversationId);
    const merged = [...existing, ...messages]
      .map((message) => ({
        role: message.role,
        content: message.content.slice(0, 2000),
      }))
      .slice(-MAX_CONVERSATION_MESSAGES);
    const stored: StoredConversation = {
      messages: merged,
      updatedAt: new Date().toISOString(),
    };
    const ttl = this.config.conversationTtlSeconds;

    const client = this.stateClient();
    if (client) {
      await cacheSet(client, key, stored, ttl);
      return merged;
    }

    if (this.memoryConversations.size >= MAX_MEMORY_CONVERSATIONS) {
      const oldest = this.memoryConversations.keys().next().value;
      if (oldest !== undefined) this.memoryConversations.delete(oldest);
    }
    this.memoryConversations.set(key, {
      value: stored,
      expiresAt: Date.now() + ttl * 1000,
    });
    return merged;
  }

  /** Clears in-process fallback state. Intended for tests. */
  clearLocalState(): void {
    this.memoryWindows.clear();
    this.memoryCache.clear();
    this.memoryConversations.clear();
    this.memoryDailyTokens.clear();
    this.inFlight.clear();
  }

  private cacheClient(): RedisClient | null {
    try {
      return this.redis?.getClient() ?? null;
    } catch {
      return null;
    }
  }

  private stateClient(): RedisClient | null {
    try {
      return this.redis?.getStateClient() ?? null;
    } catch {
      return null;
    }
  }

  private async consumeRateLimit(
    idHash: string,
    limit: number,
  ): Promise<RateLimitOutcome> {
    if (limit <= 0) {
      return { allowed: true, remaining: 0, resetIn: 0 };
    }

    const key = keys.namespace("rl", idHash);
    const client = this.stateClient();
    if (client) {
      try {
        const result = await checkRateLimit(client, {
          key,
          maxRequests: limit,
          windowSeconds: RATE_LIMIT_WINDOW_SECONDS,
        });
        return {
          allowed: result.allowed,
          remaining: result.remaining,
          resetIn: result.resetIn,
        };
      } catch (error) {
        this.logger.warn(
          `AI rate limiter unavailable; using in-memory window (${
            error instanceof Error ? error.name : "unknown"
          })`,
        );
      }
    }

    const now = Date.now();
    const windowMs = RATE_LIMIT_WINDOW_SECONDS * 1000;
    let entry = this.memoryWindows.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      this.memoryWindows.set(key, entry);
    }
    entry.count += 1;
    return {
      allowed: entry.count <= limit,
      remaining: Math.max(0, limit - entry.count),
      resetIn: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }

  private dayStamp(): string {
    return new Date().toISOString().slice(0, 10);
  }

  private tokenKey(idHash: string, day = this.dayStamp()): string {
    return keys.namespace("tokens", day, idHash);
  }

  private async getDailyTokensByHash(idHash: string): Promise<number> {
    const key = this.tokenKey(idHash);
    const client = this.stateClient();
    if (client) {
      try {
        const raw = await client.get(key);
        if (raw !== null) {
          const parsed = Number.parseInt(raw, 10);
          if (Number.isFinite(parsed) && parsed > 0) return parsed;
          return 0;
        }
      } catch {
        // Fall through to the in-memory counter below.
      }
    }

    const entry = this.memoryDailyTokens.get(key);
    if (!entry || entry.expiresAt <= Date.now()) return 0;
    return entry.value;
  }

  private conversationKey(identity: string, conversationId: string): string {
    return keys.namespace(
      "conv",
      sha256(identity || "anonymous", IDENTITY_HASH_LENGTH),
      safeConversationId(conversationId),
    );
  }
}
