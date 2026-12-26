import { Injectable, Logger } from "@nestjs/common";

export interface AiProviderAnswer {
  answer: string;
  intent: string;
  confidence: number;
  sources: string[];
}

/**
 * Optional LLM provider. When `AI_API_KEY` is set, the support service uses
 * this provider to answer questions; otherwise it falls back to the built-in
 * knowledge base. Uses the OpenAI-compatible chat completions API over fetch,
 * so it works with OpenAI, Anthropic's OpenAI-compatible endpoint, or any
 * other compatible provider.
 */
@Injectable()
export class AiProviderService {
  private readonly logger = new Logger(AiProviderService.name);

  private readonly apiKey = process.env.AI_API_KEY?.trim() || "";
  private readonly baseUrl =
    process.env.AI_BASE_URL?.trim() || "https://api.openai.com/v1";
  private readonly model = process.env.AI_MODEL?.trim() || "gpt-4o-mini";

  isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  async answerQuestion(message: string): Promise<AiProviderAnswer | null> {
    if (!this.isConfigured()) {
      return null;
    }

    try {
      const response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: [
            {
              role: "system",
              content:
                "You are a helpful customer support assistant for Larekmart, an e-commerce marketplace. Answer questions about orders, shipping, returns, payments, and seller onboarding concisely and accurately. If you cannot answer, say so and suggest contacting human support.",
            },
            { role: "user", content: message },
          ],
          temperature: 0.3,
          max_tokens: 300,
        }),
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) {
        this.logger.warn(
          `AI provider returned ${response.status}: ${await response.text()}`,
        );
        return null;
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content?.trim();
      if (!content) {
        return null;
      }

      return {
        answer: content,
        intent: "GENERAL_HELP",
        confidence: 0.85,
        sources: ["Larekmart AI Support"],
      };
    } catch (error) {
      this.logger.warn(
        `AI provider request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }
}
