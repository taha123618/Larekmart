/**
 * Central configuration for the AI support module. All provider credentials,
 * model identifiers, limits, and pricing are environment-driven — nothing
 * sensitive is hardcoded. Providers are only considered active when both an
 * API key and a model identifier are configured.
 */

export type AiProviderKind = "openai-compatible" | "anthropic" | "gemini";

/** Nest DI token for the resolved AI configuration. */
export const AI_CONFIG = Symbol("AI_CONFIG");

export interface AiProviderSettings {
  apiKey: string;
  model: string;
  baseUrl: string;
}

export interface AiConfig {
  primaryProvider: AiProviderKind;
  fallbackProviders: AiProviderKind[];
  providers: Record<AiProviderKind, AiProviderSettings>;
  timeoutMs: number;
  maxRetries: number;
  maxTokens: number;
  temperature: number;
  rateLimitPerMinute: number;
  dailyTokenQuota: number;
  cacheTtlSeconds: number;
  conversationTtlSeconds: number;
  maxHistoryMessages: number;
  inputPricePer1kUsd: number;
  outputPricePer1kUsd: number;
}

export type AiConfigOverrides = Partial<Omit<AiConfig, "providers">> & {
  providers?: Partial<Record<AiProviderKind, Partial<AiProviderSettings>>>;
};

const DEFAULT_BASE_URLS: Record<AiProviderKind, string> = {
  "openai-compatible": "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com",
};

function parseProviderKind(value: string | undefined): AiProviderKind | null {
  switch ((value ?? "").trim().toLowerCase()) {
    case "openai":
    case "openai-compatible":
      return "openai-compatible";
    case "anthropic":
    case "claude":
      return "anthropic";
    case "gemini":
    case "google":
      return "gemini";
    default:
      return null;
  }
}

function readString(
  source: Record<string, string | undefined>,
  key: string,
  fallback = "",
): string {
  const value = source[key];
  return typeof value === "string" ? value.trim() : fallback;
}

function readNumber(
  source: Record<string, string | undefined>,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = readString(source, key, "");
  // Treat missing/blank env vars as unset; Number("") would otherwise coerce
  // to 0 and silently clamp every numeric setting to its minimum (including
  // disabling rate limits, quotas, and caching).
  if (raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function getAiConfig(
  source: Record<string, string | undefined> = process.env,
): AiConfig {
  const primaryProvider =
    parseProviderKind(source.AI_PROVIDER) ?? "openai-compatible";
  const fallbackProviders = readString(source, "AI_FALLBACK_PROVIDERS")
    .split(",")
    .map((entry) => parseProviderKind(entry))
    .filter((entry): entry is AiProviderKind => entry !== null)
    .filter((entry) => entry !== primaryProvider);

  const providers: Record<AiProviderKind, AiProviderSettings> = {
    "openai-compatible": {
      apiKey: readString(source, "AI_API_KEY"),
      model: readString(source, "AI_MODEL"),
      baseUrl:
        readString(source, "AI_BASE_URL") ||
        DEFAULT_BASE_URLS["openai-compatible"],
    },
    anthropic: {
      apiKey: readString(source, "ANTHROPIC_API_KEY"),
      model: readString(source, "ANTHROPIC_MODEL"),
      baseUrl:
        readString(source, "ANTHROPIC_BASE_URL") || DEFAULT_BASE_URLS.anthropic,
    },
    gemini: {
      apiKey:
        readString(source, "GEMINI_API_KEY") ||
        readString(source, "GOOGLE_API_KEY"),
      model: readString(source, "GEMINI_MODEL"),
      baseUrl:
        readString(source, "GEMINI_BASE_URL") || DEFAULT_BASE_URLS.gemini,
    },
  };

  return {
    primaryProvider,
    fallbackProviders,
    providers,
    timeoutMs: Math.round(
      readNumber(source, "AI_TIMEOUT_MS", 10_000, 1_000, 60_000),
    ),
    maxRetries: Math.round(readNumber(source, "AI_MAX_RETRIES", 1, 0, 3)),
    maxTokens: Math.round(readNumber(source, "AI_MAX_TOKENS", 300, 32, 2_048)),
    temperature: readNumber(source, "AI_TEMPERATURE", 0.3, 0, 1),
    rateLimitPerMinute: Math.round(
      readNumber(source, "AI_RATE_LIMIT_PER_MINUTE", 20, 0, 10_000),
    ),
    dailyTokenQuota: Math.round(
      readNumber(source, "AI_DAILY_TOKEN_QUOTA", 50_000, 0, 100_000_000),
    ),
    cacheTtlSeconds: Math.round(
      readNumber(source, "AI_CACHE_TTL_SECONDS", 300, 0, 86_400),
    ),
    conversationTtlSeconds: Math.round(
      readNumber(source, "AI_CONVERSATION_TTL_SECONDS", 1_800, 60, 86_400),
    ),
    maxHistoryMessages: Math.round(
      readNumber(source, "AI_MAX_HISTORY_MESSAGES", 8, 0, 20),
    ),
    inputPricePer1kUsd: readNumber(
      source,
      "AI_INPUT_PRICE_PER_1K_USD",
      0,
      0,
      1_000,
    ),
    outputPricePer1kUsd: readNumber(
      source,
      "AI_OUTPUT_PRICE_PER_1K_USD",
      0,
      0,
      1_000,
    ),
  };
}

export function mergeAiConfig(
  base: AiConfig,
  overrides?: AiConfigOverrides,
): AiConfig {
  if (!overrides) return base;
  const { providers, ...topLevel } = overrides;
  const mergedProviders: Record<AiProviderKind, AiProviderSettings> = {
    "openai-compatible": {
      ...base.providers["openai-compatible"],
      ...(providers?.["openai-compatible"] ?? {}),
    },
    anthropic: {
      ...base.providers.anthropic,
      ...(providers?.anthropic ?? {}),
    },
    gemini: {
      ...base.providers.gemini,
      ...(providers?.gemini ?? {}),
    },
  };
  return {
    ...base,
    ...topLevel,
    providers: mergedProviders,
  };
}

export function isProviderConfigured(settings: AiProviderSettings): boolean {
  return settings.apiKey.length > 0 && settings.model.length > 0;
}
