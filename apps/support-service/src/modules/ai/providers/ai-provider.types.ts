import type { AiProviderKind } from "../ai.config.js";

export type { AiProviderKind };

export interface AiChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface AiCompletionRequest {
  messages: AiChatMessage[];
  maxTokens: number;
  temperature: number;
  timeoutMs: number;
}

export interface AiCompletionResult {
  content: string;
  provider: AiProviderKind;
  model: string;
  usage: AiTokenUsage;
  latencyMs: number;
}

export interface AiProviderLogger {
  warn(message: string): void;
}

export interface AiProviderAdapter {
  readonly kind: AiProviderKind;
  getModel(): string;
  isConfigured(): boolean;
  complete(
    request: AiCompletionRequest,
    options?: { maxRetries?: number },
  ): Promise<AiCompletionResult>;
  stream?(
    request: AiCompletionRequest,
    onDelta: (text: string) => void | Promise<void>,
  ): Promise<AiCompletionResult>;
}

export class AiProviderError extends Error {
  constructor(
    message: string,
    public readonly provider: AiProviderKind,
    public readonly status?: number,
    public readonly retryable: boolean = false,
  ) {
    super(message);
    this.name = "AiProviderError";
  }
}

export class AiProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiProviderUnavailableError";
  }
}

export class AiRateLimitExceededError extends Error {
  constructor(
    message: string,
    public readonly retryAfterSeconds: number,
    public readonly limit: number,
  ) {
    super(message);
    this.name = "AiRateLimitExceededError";
  }
}

export class AiQuotaExceededError extends Error {
  constructor(
    message: string,
    public readonly used: number,
    public readonly limit: number,
  ) {
    super(message);
    this.name = "AiQuotaExceededError";
  }
}
