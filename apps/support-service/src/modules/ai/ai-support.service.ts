import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import type {
  AiSupportHistoryMessage,
  AiSupportIntent,
  AiSupportMessageInput,
  AiSupportProviderId,
  AiSupportResponse,
  AiSupportStreamEvent,
  AiSupportUsage,
} from "@repo/types";
import { AiProviderService } from "./ai-provider.service.js";
import type { AiConfig } from "./ai.config.js";
import { AiUsageService } from "./ai-usage.service.js";
import {
  AiProviderUnavailableError,
  AiQuotaExceededError,
  AiRateLimitExceededError,
  type AiCompletionResult,
  type AiTokenUsage,
} from "./providers/ai-provider.types.js";
import { SUPPORT_PROMPT_VERSION, buildSupportMessages } from "./prompts.js";
import {
  KnowledgeRetrievalService,
  normalizeQueryForCache,
  type KnowledgeMatch,
} from "./retrieval/knowledge-retrieval.service.js";
import { AiSafetyService } from "./safety/ai-safety.service.js";
import {
  aiEstimatedCostUsdTotal,
  aiFallbackTotal,
  aiInjectionBlockedTotal,
  aiRequestsTotal,
  aiRequestDurationMs,
  aiTokensTotal,
} from "../../observability/metrics.js";

export interface AiSupportInquiryRecord {
  id: string;
  timestamp: string;
  query: string;
  intent: string;
  confidence: number;
  action?: string;
  autoResolved: boolean;
}

export interface AiSupportMetrics {
  totalInquiries: number;
  autoResolved: number;
  escalatedToTicket: number;
  autoResolutionRate: number;
  averageConfidence: number;
  intentBreakdown: Record<string, number>;
  providerBreakdown: Record<string, number>;
  totalTokens: number;
  estimatedCostUsd: number;
  recentInquiries: AiSupportInquiryRecord[];
}

export interface AiSupportMlopsStatus {
  service: string;
  modelVersion: string;
  baselineConfidence: number;
  currentAverageConfidence: number;
  confidenceDriftDelta: number;
  fallbackRate: number;
  driftStatus: "OK" | "MODERATE_DRIFT" | "HIGH_DRIFT";
  averageLatencyMs: number;
  totalInferences: number;
  activeProviders: string[];
  promptVersion: string;
  totalTokens: number;
  estimatedCostUsd: number;
  cacheHits: number;
}

export interface AiSupportExecutionOptions {
  /** Verified caller identity used for rate limits, quotas, and conversation isolation. */
  identity?: string;
  /** When provided, emits structured SSE-friendly events (meta, delta, done). */
  onEvent?: (event: AiSupportStreamEvent) => void | Promise<void>;
}

interface CachedAnswerPayload {
  answer: string;
  intent: AiSupportIntent;
  confidence: number;
  sources: string[];
  suggestedAction?: AiSupportResponse["suggestedAction"];
  provider: AiSupportProviderId;
  model: string;
}

const LLM_ANSWER_CONFIDENCE = 0.85;
const GENERIC_ANSWER_CONFIDENCE = 0.5;
const GENERAL_HELP_INTENT: AiSupportIntent = "GENERAL_HELP";
const DETERMINISTIC_MODEL = "deterministic-kb";
const SAFETY_MODEL = "safety-filter";
const SAFETY_REFUSAL_ANSWER =
  "I can only help with questions about Larekmart orders, shipping, returns, payments, and seller onboarding. Please ask a support-related question, or open a support ticket if you need human assistance.";
const GENERAL_HELP_ANSWER =
  "I'm here to help with your orders, shipping, returns, and payment questions. If you need dedicated human support with an existing order or account issue, you can escalate this conversation directly to our customer support team to open a support ticket.";

@Injectable()
export class AiSupportService {
  private readonly logger = new Logger(AiSupportService.name);
  private readonly modelVersion = "larekmart-support-kb-v3.0";
  private readonly baselineConfidence = 0.85;

  private readonly provider?: AiProviderService;
  private readonly retrieval: KnowledgeRetrievalService;
  private readonly safety: AiSafetyService;
  private readonly usage?: AiUsageService;

  // Metrics start at zero — no synthetic seeded inquiries.
  private totalInquiries = 0;
  private autoResolved = 0;
  private escalatedToTicket = 0;
  private confidenceSum = 0;
  private latencySumMs = 0;
  private totalTokens = 0;
  private estimatedCostUsd = 0;
  private cacheHits = 0;
  private readonly intentBreakdown: Record<string, number> = {};
  private readonly providerBreakdown: Record<string, number> = {};
  private readonly recentInquiries: AiSupportInquiryRecord[] = [];

  constructor(
    @Optional() @Inject(AiProviderService) aiProvider?: AiProviderService,
    @Optional()
    @Inject(KnowledgeRetrievalService)
    retrieval?: KnowledgeRetrievalService,
    @Optional() @Inject(AiSafetyService) safety?: AiSafetyService,
    @Optional() @Inject(AiUsageService) usage?: AiUsageService,
  ) {
    this.provider = aiProvider;
    this.retrieval = retrieval ?? new KnowledgeRetrievalService();
    this.safety = safety ?? new AiSafetyService();
    this.usage = usage;
  }

  isLlmEnabled(): boolean {
    return Boolean(this.provider?.isConfigured());
  }

  async answerQuestion(
    input: AiSupportMessageInput,
    options: AiSupportExecutionOptions = {},
  ): Promise<AiSupportResponse> {
    const startNs = process.hrtime.bigint();
    const identity = options.identity?.trim() || "anonymous";
    const conversationId = input.conversationId ?? randomUUID();
    const emit = async (event: AiSupportStreamEvent): Promise<void> => {
      if (!options.onEvent) return;
      try {
        await options.onEvent(event);
      } catch {
        // Client disconnected mid-stream; keep completing so metrics and
        // conversation state stay accurate.
      }
    };

    // 1. Rate limit and (for model-backed answers) daily token quota.
    if (this.usage) {
      const decision = await this.usage.acquire(identity, {
        checkQuota: this.isLlmEnabled(),
      });
      if (!decision.allowed) {
        if (decision.code === "QUOTA_EXCEEDED") {
          throw new AiQuotaExceededError(
            "Daily AI assistant token quota reached",
            decision.quota?.used ?? 0,
            decision.quota?.limit ?? 0,
          );
        }
        throw new AiRateLimitExceededError(
          "AI assistant rate limit exceeded",
          Math.max(1, decision.retryAfterSeconds ?? 60),
          decision.limit,
        );
      }
    }

    // 2. Prompt-injection screening before any text reaches a model.
    const sanitized = this.safety.sanitizeInput(input.message);
    if (sanitized.blocked) {
      const rule = sanitized.reasons[0] ?? "unknown";
      aiInjectionBlockedTotal.inc({ rule });
      const response = this.buildSafetyRefusal(conversationId);
      const latencyMs = this.elapsedMs(startNs);
      this.recordInquiry({
        query: sanitized.text,
        intent: response.intent,
        confidence: response.confidence,
        action: response.suggestedAction,
        autoResolved: false,
        provider: "safety_filter",
        latencyMs,
      });
      await emit({
        type: "meta",
        conversationId,
        provider: "safety_filter",
        model: SAFETY_MODEL,
        intent: response.intent,
        promptVersion: SUPPORT_PROMPT_VERSION,
      });
      await emit({ type: "delta", text: response.answer });
      await emit({ type: "done", response });
      return response;
    }

    const queryText = sanitized.text;
    const contextHints = this.buildContextHints(input);
    const matches = this.retrieval.retrieve(queryText, 3);
    const topMatch = matches[0]?.item;
    const predictedIntent: AiSupportIntent =
      topMatch?.intent ?? GENERAL_HELP_INTENT;

    // 3. Conversation history: server-persisted turns take precedence over
    //    client-supplied history so state survives reloads and stays isolated
    //    per identity.
    const history = await this.resolveHistory(identity, input, conversationId);
    const llmEnabled = this.isLlmEnabled();
    const cacheKey = this.buildCacheKey(queryText, contextHints, history);

    // 4. Response cache for model-backed answers.
    if (this.usage && llmEnabled) {
      const cached =
        await this.usage.getCachedAnswer<CachedAnswerPayload>(cacheKey);
      if (cached) {
        this.cacheHits += 1;
        const response: AiSupportResponse = {
          answer: cached.answer,
          intent: cached.intent,
          confidence: cached.confidence,
          sources: cached.sources,
          canEscalate: true,
          suggestedAction: cached.suggestedAction,
          provider: cached.provider,
          model: cached.model,
          cached: true,
          degraded: false,
          promptVersion: SUPPORT_PROMPT_VERSION,
          conversationId,
        };
        const latencyMs = this.elapsedMs(startNs);
        this.recordInquiry({
          query: queryText,
          intent: response.intent,
          confidence: response.confidence,
          action: response.suggestedAction,
          autoResolved: cached.confidence >= 0.7,
          provider: cached.provider,
          latencyMs,
        });
        await this.persistConversation(
          identity,
          conversationId,
          queryText,
          response.answer,
        );
        await emit({
          type: "meta",
          conversationId,
          provider: cached.provider,
          model: cached.model,
          intent: response.intent,
          promptVersion: SUPPORT_PROMPT_VERSION,
        });
        await emit({ type: "delta", text: response.answer });
        await emit({ type: "done", response });
        return response;
      }
    }

    // 5. Model-backed answer with graceful degradation to the knowledge base.
    const provider = this.provider;
    const providerConfig = provider?.getConfig();
    if (llmEnabled && provider && providerConfig) {
      const messages = buildSupportMessages({
        message: queryText,
        history,
        matches,
        contextHints,
        maxHistoryMessages: providerConfig.maxHistoryMessages,
      });

      let completion: AiCompletionResult | null = null;
      try {
        if (options.onEvent) {
          const streamHandler = async (delta: string): Promise<void> => {
            const cleaned = this.safety.sanitizeStreamChunk(delta);
            if (!cleaned) return;
            await emit({ type: "delta", text: cleaned });
          };
          completion = await provider.streamChat(messages, streamHandler, {
            onStart: async ({ provider: kind, model }) => {
              await emit({
                type: "meta",
                conversationId,
                provider: kind as AiSupportProviderId,
                model,
                intent: predictedIntent,
                promptVersion: SUPPORT_PROMPT_VERSION,
              });
            },
          });
        } else if (this.usage) {
          completion = await this.usage.runSingleFlight(
            `answer:${cacheKey}`,
            () => provider.completeChat(messages),
          );
        } else {
          completion = await provider.completeChat(messages);
        }
      } catch (error) {
        this.logger.warn(
          `AI provider call failed; degrading to knowledge base (${
            error instanceof Error ? error.name : "unknown"
          })`,
        );
        aiFallbackTotal.inc({
          stage: "knowledge_base",
          reason:
            error instanceof AiProviderUnavailableError
              ? "provider_unavailable"
              : "provider_error",
        });
        completion = null;
      }

      if (completion) {
        const validated = this.safety.sanitizeOutput(completion.content);
        if (validated.text) {
          const costUsd = this.estimateCost(completion.usage, providerConfig);
          const usage: AiSupportUsage = {
            promptTokens: completion.usage.promptTokens,
            completionTokens: completion.usage.completionTokens,
            totalTokens: completion.usage.totalTokens,
            estimatedCostUsd: costUsd,
          };
          this.recordTokenUsage(completion.provider, completion.usage, costUsd);
          if (this.usage && usage.totalTokens > 0) {
            await this.usage.addDailyTokens(identity, usage.totalTokens);
          }

          const confidence = LLM_ANSWER_CONFIDENCE;
          const response: AiSupportResponse = {
            answer: validated.text,
            intent: predictedIntent,
            confidence,
            sources: topMatch?.sources ?? ["Larekmart AI Support"],
            canEscalate: true,
            suggestedAction: topMatch?.action ?? "OPEN_TICKET",
            provider: completion.provider,
            model: completion.model,
            cached: false,
            degraded: false,
            promptVersion: SUPPORT_PROMPT_VERSION,
            conversationId,
            usage,
          };
          const latencyMs = this.elapsedMs(startNs);
          const autoResolved = confidence >= 0.7;
          this.recordInquiry({
            query: queryText,
            intent: response.intent,
            confidence,
            action: response.suggestedAction,
            autoResolved,
            provider: completion.provider,
            latencyMs,
          });
          if (this.usage) {
            await this.usage.setCachedAnswer<CachedAnswerPayload>(cacheKey, {
              answer: validated.text,
              intent: response.intent,
              confidence,
              sources: response.sources ?? [],
              suggestedAction: response.suggestedAction,
              provider: completion.provider,
              model: completion.model,
            });
          }
          await this.persistConversation(
            identity,
            conversationId,
            queryText,
            response.answer,
          );
          await emit({ type: "done", response });
          return response;
        }

        this.logger.warn(
          "AI provider output rejected by output safety filter; degrading to knowledge base",
        );
        aiFallbackTotal.inc({
          stage: "knowledge_base",
          reason: "output_rejected",
        });
      }
    }

    // 6. Deterministic knowledge base (default mode or graceful degradation).
    const degraded = llmEnabled;
    const response = this.buildKnowledgeBaseResponse(
      matches,
      conversationId,
      degraded,
    );
    const latencyMs = this.elapsedMs(startNs);
    const autoResolved =
      response.confidence >= 0.7 && response.suggestedAction !== "OPEN_TICKET";
    this.recordInquiry({
      query: queryText,
      intent: response.intent,
      confidence: response.confidence,
      action: response.suggestedAction,
      autoResolved,
      provider: "knowledge_base",
      latencyMs,
    });
    await this.persistConversation(
      identity,
      conversationId,
      queryText,
      response.answer,
    );
    await emit({
      type: "meta",
      conversationId,
      provider: "knowledge_base",
      model: DETERMINISTIC_MODEL,
      intent: response.intent,
      promptVersion: SUPPORT_PROMPT_VERSION,
    });
    await emit({ type: "delta", text: response.answer });
    await emit({ type: "done", response });
    return response;
  }

  getMlopsStatus(): AiSupportMlopsStatus {
    const total = Math.max(this.totalInquiries, 1);
    const currentAvgConf =
      Math.round((this.confidenceSum / total) * 1000) / 1000;
    const driftDelta =
      Math.round((currentAvgConf - this.baselineConfidence) * 1000) / 1000;
    const generalHelpCount = this.intentBreakdown.GENERAL_HELP ?? 0;
    const fallbackRate = Math.round((generalHelpCount / total) * 1000) / 1000;

    let driftStatus: AiSupportMlopsStatus["driftStatus"] = "OK";
    if (driftDelta <= -0.2 || fallbackRate >= 0.4) {
      driftStatus = "HIGH_DRIFT";
    } else if (driftDelta <= -0.1 || fallbackRate >= 0.25) {
      driftStatus = "MODERATE_DRIFT";
    }

    return {
      service: "support-service",
      modelVersion: this.modelVersion,
      baselineConfidence: this.baselineConfidence,
      currentAverageConfidence: currentAvgConf,
      confidenceDriftDelta: driftDelta,
      fallbackRate,
      driftStatus,
      averageLatencyMs: Math.round((this.latencySumMs / total) * 1000) / 1000,
      totalInferences: this.totalInquiries,
      activeProviders: this.provider?.getActiveProviderNames() ?? [],
      promptVersion: SUPPORT_PROMPT_VERSION,
      totalTokens: this.totalTokens,
      estimatedCostUsd: this.estimatedCostUsd,
      cacheHits: this.cacheHits,
    };
  }

  getMetrics(): AiSupportMetrics {
    const total = this.totalInquiries;
    return {
      totalInquiries: total,
      autoResolved: this.autoResolved,
      escalatedToTicket: this.escalatedToTicket,
      autoResolutionRate:
        total > 0 ? Math.round((this.autoResolved / total) * 100) : 0,
      averageConfidence:
        total > 0 ? Math.round((this.confidenceSum / total) * 100) / 100 : 0,
      intentBreakdown: { ...this.intentBreakdown },
      providerBreakdown: { ...this.providerBreakdown },
      totalTokens: this.totalTokens,
      estimatedCostUsd: this.estimatedCostUsd,
      recentInquiries: [...this.recentInquiries],
    };
  }

  private buildSafetyRefusal(conversationId: string): AiSupportResponse {
    return {
      answer: SAFETY_REFUSAL_ANSWER,
      intent: GENERAL_HELP_INTENT,
      confidence: 0.4,
      sources: [],
      canEscalate: true,
      suggestedAction: "OPEN_TICKET",
      provider: "safety_filter",
      model: SAFETY_MODEL,
      cached: false,
      degraded: false,
      promptVersion: SUPPORT_PROMPT_VERSION,
      conversationId,
    };
  }

  private buildKnowledgeBaseResponse(
    matches: KnowledgeMatch[],
    conversationId: string,
    degraded: boolean,
  ): AiSupportResponse {
    const top = matches[0];
    if (top) {
      const confidence =
        Math.round(Math.min(0.7 + top.score * 0.1, 0.98) * 100) / 100;
      return {
        answer: top.item.answer,
        intent: top.item.intent,
        confidence,
        sources: [...top.item.sources],
        canEscalate: true,
        suggestedAction: top.item.action,
        provider: "knowledge_base",
        model: DETERMINISTIC_MODEL,
        cached: false,
        degraded,
        promptVersion: SUPPORT_PROMPT_VERSION,
        conversationId,
      };
    }
    return {
      answer: GENERAL_HELP_ANSWER,
      intent: GENERAL_HELP_INTENT,
      confidence: GENERIC_ANSWER_CONFIDENCE,
      sources: ["Larekmart Support Helpdesk"],
      canEscalate: true,
      suggestedAction: "OPEN_TICKET",
      provider: "knowledge_base",
      model: DETERMINISTIC_MODEL,
      cached: false,
      degraded,
      promptVersion: SUPPORT_PROMPT_VERSION,
      conversationId,
    };
  }

  private buildContextHints(input: AiSupportMessageInput): string[] {
    const hints: string[] = [];
    const addHint = (label: string, raw: string | undefined): void => {
      if (!raw) return;
      const cleaned = this.safety.sanitizeStreamChunk(raw).slice(0, 100);
      if (!cleaned) return;
      if (this.safety.sanitizeInput(raw).blocked) return;
      hints.push(`${label}=${cleaned}`);
    };
    addHint("orderId", input.context?.orderId ?? input.orderId);
    addHint("productId", input.context?.productId);
    addHint("category", input.context?.category);
    return hints;
  }

  private buildCacheKey(
    queryText: string,
    contextHints: string[],
    history: AiSupportHistoryMessage[],
  ): string {
    const historyDigest = history
      .slice(-2)
      .map((entry) => `${entry.role}:${entry.content}`)
      .join("|");
    return [
      SUPPORT_PROMPT_VERSION,
      normalizeQueryForCache(queryText),
      contextHints.join(";"),
      historyDigest,
    ].join("::");
  }

  private async resolveHistory(
    identity: string,
    input: AiSupportMessageInput,
    conversationId: string,
  ): Promise<AiSupportHistoryMessage[]> {
    const clientHistory = (input.history ?? [])
      .map((entry) => ({
        role: entry.role,
        content: this.safety
          .sanitizeStreamChunk(entry.content)
          .trim()
          .slice(0, 2000),
      }))
      .filter((entry) => entry.content.length > 0);

    if (this.usage && input.conversationId) {
      const stored = await this.usage.getConversation(identity, conversationId);
      if (stored.length > 0) return stored;
    }
    return clientHistory;
  }

  private async persistConversation(
    identity: string,
    conversationId: string,
    userText: string,
    assistantText: string,
  ): Promise<void> {
    if (!this.usage) return;
    try {
      await this.usage.appendConversation(identity, conversationId, [
        { role: "user", content: userText.slice(0, 2000) },
        { role: "assistant", content: assistantText.slice(0, 2000) },
      ]);
    } catch (error) {
      this.logger.warn(
        `Failed to persist AI conversation (${
          error instanceof Error ? error.name : "unknown"
        })`,
      );
    }
  }

  private recordInquiry(params: {
    query: string;
    intent: AiSupportIntent;
    confidence: number;
    action?: string;
    autoResolved: boolean;
    provider: AiSupportProviderId;
    latencyMs: number;
  }): void {
    const safeQuery = this.safety.redactForAudit(params.query);
    this.totalInquiries += 1;
    this.confidenceSum += params.confidence;
    this.latencySumMs += params.latencyMs;
    this.intentBreakdown[params.intent] =
      (this.intentBreakdown[params.intent] ?? 0) + 1;
    this.providerBreakdown[params.provider] =
      (this.providerBreakdown[params.provider] ?? 0) + 1;
    if (params.autoResolved) {
      this.autoResolved += 1;
    } else {
      this.escalatedToTicket += 1;
    }

    this.recentInquiries.unshift({
      id: `ai-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      query: safeQuery,
      intent: params.intent,
      confidence: params.confidence,
      action: params.action,
      autoResolved: params.autoResolved,
    });
    if (this.recentInquiries.length > 50) {
      this.recentInquiries.pop();
    }

    aiRequestsTotal.inc({
      provider: params.provider,
      intent: params.intent,
      outcome: params.autoResolved ? "auto_resolved" : "escalated",
    });
    aiRequestDurationMs.observe(
      { provider: params.provider },
      params.latencyMs,
    );
  }

  private recordTokenUsage(
    provider: AiSupportProviderId,
    usage: AiTokenUsage,
    costUsd: number,
  ): void {
    this.totalTokens += usage.totalTokens;
    this.estimatedCostUsd =
      Math.round((this.estimatedCostUsd + costUsd) * 1_000_000) / 1_000_000;
    if (usage.promptTokens > 0) {
      aiTokensTotal.inc({ provider, type: "prompt" }, usage.promptTokens);
    }
    if (usage.completionTokens > 0) {
      aiTokensTotal.inc(
        { provider, type: "completion" },
        usage.completionTokens,
      );
    }
    if (costUsd > 0) {
      aiEstimatedCostUsdTotal.inc({ provider }, costUsd);
    }
  }

  private estimateCost(usage: AiTokenUsage, config: AiConfig): number {
    const cost =
      (usage.promptTokens / 1000) * config.inputPricePer1kUsd +
      (usage.completionTokens / 1000) * config.outputPricePer1kUsd;
    return Math.round(cost * 1_000_000) / 1_000_000;
  }

  private elapsedMs(startNs: bigint): number {
    return Number(process.hrtime.bigint() - startNs) / 1_000_000;
  }
}
