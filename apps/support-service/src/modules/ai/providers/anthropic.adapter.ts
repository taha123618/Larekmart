import type { AiProviderSettings } from "../ai.config.js";
import {
  AiProviderError,
  type AiCompletionRequest,
  type AiCompletionResult,
  type AiProviderAdapter,
  type AiTokenUsage,
} from "./ai-provider.types.js";
import { postJsonWithRetry } from "./http.js";

interface AnthropicPayload {
  content?: Array<{ type?: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
}

const ANTHROPIC_VERSION = "2023-06-01";

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/**
 * Adapter for Anthropic's Messages API. System messages are hoisted into the
 * dedicated `system` field; remaining turns map to user/assistant messages.
 */
export class AnthropicAdapter implements AiProviderAdapter {
  readonly kind = "anthropic" as const;

  constructor(private readonly settings: AiProviderSettings) {}

  getModel(): string {
    return this.settings.model;
  }

  isConfigured(): boolean {
    return this.settings.apiKey.length > 0 && this.settings.model.length > 0;
  }

  async complete(
    request: AiCompletionRequest,
    options?: { maxRetries?: number },
  ): Promise<AiCompletionResult> {
    const start = Date.now();
    const system = request.messages
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n\n");
    const conversation = request.messages
      .filter((message) => message.role !== "system")
      .map((message) => ({
        role: message.role === "assistant" ? "assistant" : "user",
        content: message.content,
      }));

    const payload = await postJsonWithRetry<AnthropicPayload>({
      provider: this.kind,
      url: `${stripTrailingSlash(this.settings.baseUrl)}/v1/messages`,
      headers: {
        "x-api-key": this.settings.apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: {
        model: this.settings.model,
        max_tokens: request.maxTokens,
        temperature: request.temperature,
        ...(system ? { system } : {}),
        messages: conversation,
      },
      timeoutMs: request.timeoutMs,
      maxRetries: options?.maxRetries ?? 1,
    });

    const content = (payload.content ?? [])
      .filter(
        (block) => block.type === "text" && typeof block.text === "string",
      )
      .map((block) => block.text ?? "")
      .join("")
      .trim();

    if (!content) {
      throw new AiProviderError(
        `Provider ${this.kind} returned an empty response`,
        this.kind,
        undefined,
        false,
      );
    }

    const promptTokens = Math.max(
      0,
      Number(payload.usage?.input_tokens ?? 0) || 0,
    );
    const completionTokens = Math.max(
      0,
      Number(payload.usage?.output_tokens ?? 0) || 0,
    );
    const usage: AiTokenUsage = {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
    };

    return {
      content,
      provider: this.kind,
      model: this.settings.model,
      usage,
      latencyMs: Date.now() - start,
    };
  }
}
