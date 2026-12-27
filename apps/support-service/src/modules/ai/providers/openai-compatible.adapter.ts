import type { AiProviderSettings } from "../ai.config.js";
import {
  AiProviderError,
  type AiCompletionRequest,
  type AiCompletionResult,
  type AiProviderAdapter,
  type AiTokenUsage,
} from "./ai-provider.types.js";
import {
  backoffDelay,
  describeError,
  isRetryableStatus,
  postJsonWithRetry,
  sleep,
} from "./http.js";

interface OpenAiCompletionPayload {
  choices?: Array<{
    message?: { content?: string | null };
    delta?: { content?: string | null };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function normalizeUsage(usage: OpenAiCompletionPayload["usage"]): AiTokenUsage {
  const promptTokens = Math.max(0, Number(usage?.prompt_tokens ?? 0) || 0);
  const completionTokens = Math.max(
    0,
    Number(usage?.completion_tokens ?? 0) || 0,
  );
  const totalTokens =
    Math.max(0, Number(usage?.total_tokens ?? 0) || 0) ||
    promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens };
}

function extractContent(payload: OpenAiCompletionPayload): string {
  return payload.choices?.[0]?.message?.content?.trim() ?? "";
}

/**
 * Adapter for the OpenAI-compatible chat completions API (OpenAI, Azure
 * OpenAI, OpenRouter, vLLM, Ollama, and similar gateways). Supports true SSE
 * streaming with usage accounting when `stream_options.include_usage` is
 * honoured by the upstream provider.
 */
export class OpenAiCompatibleAdapter implements AiProviderAdapter {
  readonly kind = "openai-compatible" as const;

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
    const payload = await postJsonWithRetry<OpenAiCompletionPayload>({
      provider: this.kind,
      url: `${stripTrailingSlash(this.settings.baseUrl)}/chat/completions`,
      headers: { Authorization: `Bearer ${this.settings.apiKey}` },
      body: {
        model: this.settings.model,
        messages: request.messages,
        temperature: request.temperature,
        max_tokens: request.maxTokens,
        stream: false,
      },
      timeoutMs: request.timeoutMs,
      maxRetries: options?.maxRetries ?? 1,
    });

    const content = extractContent(payload);
    if (!content) {
      throw new AiProviderError(
        `Provider ${this.kind} returned an empty response`,
        this.kind,
        undefined,
        false,
      );
    }

    return {
      content,
      provider: this.kind,
      model: this.settings.model,
      usage: normalizeUsage(payload.usage),
      latencyMs: Date.now() - start,
    };
  }

  async stream(
    request: AiCompletionRequest,
    onDelta: (text: string) => void | Promise<void>,
  ): Promise<AiCompletionResult> {
    const start = Date.now();
    const url = `${stripTrailingSlash(this.settings.baseUrl)}/chat/completions`;
    const body = {
      model: this.settings.model,
      messages: request.messages,
      temperature: request.temperature,
      max_tokens: request.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
    };

    const maxAttempts = 2;
    let lastError: unknown;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      let streamingStarted = false;
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            Authorization: `Bearer ${this.settings.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(request.timeoutMs),
        });

        if (!response.ok) {
          await response.text().catch(() => "");
          const retryable = isRetryableStatus(response.status);
          const err = new AiProviderError(
            `Provider ${this.kind} returned HTTP ${response.status}`,
            this.kind,
            response.status,
            retryable,
          );
          if (!retryable || attempt === maxAttempts - 1) throw err;
          lastError = err;
          await sleep(backoffDelay(attempt));
          continue;
        }

        if (!response.body) {
          return this.complete(request);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let content = "";
        let usage: AiTokenUsage = {
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.length > 0) streamingStarted = true;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            let chunk: OpenAiCompletionPayload;
            try {
              chunk = JSON.parse(data) as OpenAiCompletionPayload;
            } catch {
              continue;
            }
            const delta = chunk.choices?.[0]?.delta?.content;
            if (delta) {
              content += delta;
              await onDelta(delta);
            }
            if (chunk.usage) {
              usage = normalizeUsage(chunk.usage);
            }
          }
        }

        if (!content.trim()) {
          throw new AiProviderError(
            `Provider ${this.kind} returned an empty stream`,
            this.kind,
            undefined,
            false,
          );
        }

        return {
          content,
          provider: this.kind,
          model: this.settings.model,
          usage,
          latencyMs: Date.now() - start,
        };
      } catch (error) {
        const providerError =
          error instanceof AiProviderError
            ? error
            : new AiProviderError(
                `Provider ${this.kind} stream failed: ${describeError(error)}`,
                this.kind,
                undefined,
                !streamingStarted,
              );
        if (
          !providerError.retryable ||
          streamingStarted ||
          attempt === maxAttempts - 1
        ) {
          throw providerError;
        }
        lastError = providerError;
        await sleep(backoffDelay(attempt));
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(`Provider ${this.kind} stream failed`);
  }
}
