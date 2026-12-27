import type { AiProviderSettings } from "../ai.config.js";
import {
  AiProviderError,
  type AiCompletionRequest,
  type AiCompletionResult,
  type AiProviderAdapter,
  type AiTokenUsage,
} from "./ai-provider.types.js";
import { postJsonWithRetry } from "./http.js";

interface GeminiPayload {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
  }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/**
 * Adapter for the Google Gemini generateContent API. The API key is sent via
 * the `x-goog-api-key` header rather than a query string so it never appears
 * in URL logs or tracing attributes.
 */
export class GeminiAdapter implements AiProviderAdapter {
  readonly kind = "gemini" as const;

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
    const systemText = request.messages
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n\n");
    const contents = request.messages
      .filter((message) => message.role !== "system")
      .map((message) => ({
        role: message.role === "assistant" ? "model" : "user",
        parts: [{ text: message.content }],
      }));

    const payload = await postJsonWithRetry<GeminiPayload>({
      provider: this.kind,
      url: `${stripTrailingSlash(this.settings.baseUrl)}/v1beta/models/${encodeURIComponent(
        this.settings.model,
      )}:generateContent`,
      headers: { "x-goog-api-key": this.settings.apiKey },
      body: {
        ...(systemText
          ? { systemInstruction: { parts: [{ text: systemText }] } }
          : {}),
        contents,
        generationConfig: {
          temperature: request.temperature,
          maxOutputTokens: request.maxTokens,
        },
      },
      timeoutMs: request.timeoutMs,
      maxRetries: options?.maxRetries ?? 1,
    });

    const content = (payload.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? "")
      .join("")
      .trim();

    if (!content) {
      const blockReason = payload.promptFeedback?.blockReason;
      throw new AiProviderError(
        `Provider ${this.kind} returned an empty response${blockReason ? ` (blocked: ${blockReason})` : ""}`,
        this.kind,
        undefined,
        false,
      );
    }

    const promptTokens = Math.max(
      0,
      Number(payload.usageMetadata?.promptTokenCount ?? 0) || 0,
    );
    const completionTokens = Math.max(
      0,
      Number(payload.usageMetadata?.candidatesTokenCount ?? 0) || 0,
    );
    const totalTokens =
      Math.max(0, Number(payload.usageMetadata?.totalTokenCount ?? 0) || 0) ||
      promptTokens + completionTokens;
    const usage: AiTokenUsage = {
      promptTokens,
      completionTokens,
      totalTokens,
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
