import "reflect-metadata";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import {
  AI_CONFIG,
  getAiConfig,
  mergeAiConfig,
  type AiConfig,
  type AiConfigOverrides,
  type AiProviderKind,
} from "./ai.config.js";
import {
  AiProviderError,
  AiProviderUnavailableError,
  type AiChatMessage,
  type AiCompletionRequest,
  type AiCompletionResult,
  type AiProviderAdapter,
} from "./providers/ai-provider.types.js";
import { OpenAiCompatibleAdapter } from "./providers/openai-compatible.adapter.js";
import { AnthropicAdapter } from "./providers/anthropic.adapter.js";
import { GeminiAdapter } from "./providers/gemini.adapter.js";
import { buildSupportSystemPrompt } from "./prompts.js";
import {
  aiConfiguredProviders,
  aiFallbackTotal,
  aiProviderErrorsTotal,
} from "../../observability/metrics.js";

export interface AiProviderAnswer {
  answer: string;
  intent: string;
  confidence: number;
  sources: string[];
  provider?: AiProviderKind;
  model?: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  latencyMs?: number;
}

export interface AiProviderChatOptions {
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  maxRetries?: number;
  /** Invoked once an adapter is selected and about to emit its first token. */
  onStart?: (info: {
    provider: AiProviderKind;
    model: string;
  }) => void | Promise<void>;
}

/**
 * Multi-provider AI facade. Builds adapters for every supported provider from
 * environment configuration, orders them by primary + fallback preference, and
 * fails over across configured providers with retries and bounded timeouts.
 * Providers are only active when both an API key and a model are configured,
 * so no model identifier or credential is hardcoded.
 */
@Injectable()
export class AiProviderService {
  private readonly logger = new Logger(AiProviderService.name);
  private readonly config: AiConfig;
  private readonly adapters: Map<AiProviderKind, AiProviderAdapter>;
  private readonly chain: AiProviderAdapter[];

  constructor(
    @Optional() @Inject(AI_CONFIG) configOverrides?: AiConfigOverrides,
  ) {
    this.config = mergeAiConfig(getAiConfig(), configOverrides);
    this.adapters = new Map<AiProviderKind, AiProviderAdapter>([
      [
        "openai-compatible",
        new OpenAiCompatibleAdapter(this.config.providers["openai-compatible"]),
      ],
      ["anthropic", new AnthropicAdapter(this.config.providers.anthropic)],
      ["gemini", new GeminiAdapter(this.config.providers.gemini)],
    ]);

    const ordered = [
      this.config.primaryProvider,
      ...this.config.fallbackProviders,
    ].filter((kind, index, list) => list.indexOf(kind) === index);
    this.chain = ordered
      .map((kind) => this.adapters.get(kind))
      .filter(
        (adapter): adapter is AiProviderAdapter =>
          adapter !== undefined && adapter.isConfigured(),
      );

    aiConfiguredProviders.set(this.chain.length);
  }

  getConfig(): AiConfig {
    return this.config;
  }

  getActiveProviderNames(): AiProviderKind[] {
    return this.chain.map((adapter) => adapter.kind);
  }

  isConfigured(): boolean {
    return this.chain.length > 0;
  }

  supportsStreaming(): boolean {
    return this.chain.some((adapter) => typeof adapter.stream === "function");
  }

  async completeChat(
    messages: AiChatMessage[],
    options?: AiProviderChatOptions,
  ): Promise<AiCompletionResult> {
    if (this.chain.length === 0) {
      throw new AiProviderUnavailableError("No AI provider is configured");
    }

    const request = this.buildRequest(messages, options);
    for (let index = 0; index < this.chain.length; index++) {
      const adapter = this.chain[index]!;
      await options?.onStart?.({
        provider: adapter.kind,
        model: adapter.getModel(),
      });
      try {
        return await adapter.complete(request, {
          maxRetries: options?.maxRetries ?? this.config.maxRetries,
        });
      } catch (error) {
        this.recordProviderFailure(adapter.kind, error);
        const next = this.chain[index + 1];
        if (next) {
          this.logger.warn(
            `AI provider ${adapter.kind} failed; falling back to ${next.kind}`,
          );
          aiFallbackTotal.inc({
            stage: "provider",
            from: adapter.kind,
            to: next.kind,
          });
        }
      }
    }

    throw new AiProviderUnavailableError("All configured AI providers failed");
  }

  async streamChat(
    messages: AiChatMessage[],
    onDelta: (text: string) => void | Promise<void>,
    options?: AiProviderChatOptions,
  ): Promise<AiCompletionResult> {
    if (this.chain.length === 0) {
      throw new AiProviderUnavailableError("No AI provider is configured");
    }

    const request = this.buildRequest(messages, options);
    for (let index = 0; index < this.chain.length; index++) {
      const adapter = this.chain[index]!;
      let streamStarted = false;
      const wrappedOnDelta = async (text: string): Promise<void> => {
        if (!streamStarted) {
          streamStarted = true;
          await options?.onStart?.({
            provider: adapter.kind,
            model: adapter.getModel(),
          });
        }
        await onDelta(text);
      };

      try {
        if (typeof adapter.stream === "function") {
          return await adapter.stream(request, wrappedOnDelta);
        }
        const result = await adapter.complete(request, {
          maxRetries: options?.maxRetries ?? this.config.maxRetries,
        });
        await wrappedOnDelta(result.content);
        return result;
      } catch (error) {
        this.recordProviderFailure(adapter.kind, error);
        // Once tokens have reached the client we cannot transparently retry on
        // another provider without duplicating output; surface the failure so
        // the caller can degrade gracefully.
        if (streamStarted) throw error;
        const next = this.chain[index + 1];
        if (next) {
          this.logger.warn(
            `AI provider ${adapter.kind} failed before streaming; falling back to ${next.kind}`,
          );
          aiFallbackTotal.inc({
            stage: "provider",
            from: adapter.kind,
            to: next.kind,
          });
        }
      }
    }

    throw new AiProviderUnavailableError("All configured AI providers failed");
  }

  /**
   * Backward-compatible single-shot helper retained for callers that only need
   * a plain answer. New code should use `completeChat` / `streamChat`.
   */
  async answerQuestion(message: string): Promise<AiProviderAnswer | null> {
    if (!this.isConfigured()) return null;
    try {
      const result = await this.completeChat([
        { role: "system", content: buildSupportSystemPrompt([]) },
        { role: "user", content: `<user_data>${message}</user_data>` },
      ]);
      return {
        answer: result.content,
        intent: "GENERAL_HELP",
        confidence: 0.85,
        sources: ["Larekmart AI Support"],
        provider: result.provider,
        model: result.model,
        usage: result.usage,
        latencyMs: result.latencyMs,
      };
    } catch {
      return null;
    }
  }

  private buildRequest(
    messages: AiChatMessage[],
    options?: AiProviderChatOptions,
  ): AiCompletionRequest {
    return {
      messages,
      maxTokens: options?.maxTokens ?? this.config.maxTokens,
      temperature: options?.temperature ?? this.config.temperature,
      timeoutMs: options?.timeoutMs ?? this.config.timeoutMs,
    };
  }

  private recordProviderFailure(kind: AiProviderKind, error: unknown): void {
    const status = error instanceof AiProviderError ? error.status : undefined;
    this.logger.warn(
      `AI provider ${kind} request failed${status ? ` (HTTP ${status})` : ""}`,
    );
    aiProviderErrorsTotal.inc({ provider: kind });
  }
}
