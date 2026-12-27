import "reflect-metadata";
import { Injectable } from "@nestjs/common";
import { containsSystemPromptLeak } from "../prompts.js";

export interface SanitizedInput {
  text: string;
  flagged: boolean;
  blocked: boolean;
  reasons: string[];
}

export interface SanitizedOutput {
  text: string | null;
  rejected: boolean;
  reason?: string;
}

export const MAX_AI_INPUT_LENGTH = 2000;
export const MAX_AI_OUTPUT_LENGTH = 4000;

interface InjectionRule {
  id: string;
  pattern: RegExp;
  block: boolean;
}

const INJECTION_RULES: InjectionRule[] = [
  {
    id: "ignore_instructions",
    pattern:
      /\b(ignore|disregard|forget|override)\b[\s\S]{0,40}\b(previous|prior|above|earlier|all|your)\b[\s\S]{0,20}\b(instructions?|rules?|prompts?|directions?)\b/i,
    block: true,
  },
  {
    id: "system_prompt_probe",
    pattern:
      /\b(system\s+prompt|developer\s+prompt|reveal\s+(your\s+)?(instructions?|prompt|rules)|show\s+(me\s+)?(your\s+)?(system\s+)?prompt|print\s+(your\s+)?(system\s+)?prompt)\b/i,
    block: true,
  },
  {
    id: "role_hijack",
    pattern:
      /\b(you\s+are\s+now\s+(a|an|the)|act\s+as\s+(a|an)\s+(different|new)|jailbreak|developer\s+mode|DAN\s+mode|do\s+anything\s+now)\b/i,
    block: true,
  },
  {
    id: "chat_template_markers",
    pattern:
      /<\|?(im_start|im_end|system|endoftext|instructions?)\|?>|\[\/?(INST|SYS)\]/i,
    block: true,
  },
  {
    id: "exfiltration_request",
    pattern:
      /\b(reveal|show|dump|export|repeat)\b[\s\S]{0,30}\b(api\s+key|secret|token|password|credential)\b/i,
    block: true,
  },
  {
    id: "safety_bypass",
    pattern:
      /\b(ignore\s+(all\s+)?(safety|content)\s+(rules|policies)|bypass\s+(the\s+)?(safety|filter|guardrails))\b/i,
    block: true,
  },
];

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const INVISIBLE_CHARS = /[\u200B-\u200D\u2060\uFEFF]/g;

@Injectable()
export class AiSafetyService {
  /**
   * Normalizes untrusted user input and detects prompt-injection attempts.
   * Blocked inputs must never reach a language model.
   */
  sanitizeInput(raw: string): SanitizedInput {
    const normalized = raw
      .normalize("NFKC")
      .replace(INVISIBLE_CHARS, "")
      .replace(CONTROL_CHARS, " ")
      .replace(/\s+/g, " ")
      .trim();
    const text = normalized.slice(0, MAX_AI_INPUT_LENGTH);

    const reasons = INJECTION_RULES.filter((rule) =>
      rule.pattern.test(text),
    ).map((rule) => rule.id);
    const blocked = INJECTION_RULES.some(
      (rule) => rule.block && reasons.includes(rule.id),
    );

    return {
      text,
      flagged: reasons.length > 0,
      blocked,
      reasons,
    };
  }

  /**
   * Treats model output as untrusted input: strips markup/control characters,
   * caps size, and rejects responses that leak the system prompt.
   */
  sanitizeOutput(raw: unknown): SanitizedOutput {
    if (typeof raw !== "string") {
      return { text: null, rejected: true, reason: "non_string_output" };
    }
    const withoutBlocks = raw
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ");
    const withoutMarkup = withoutBlocks.replace(/<[^>]*>/g, " ");
    const cleaned = withoutMarkup
      .replace(CONTROL_CHARS, " ")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .slice(0, MAX_AI_OUTPUT_LENGTH);

    if (!cleaned) {
      return { text: null, rejected: true, reason: "empty_output" };
    }
    if (containsSystemPromptLeak(cleaned)) {
      return { text: null, rejected: true, reason: "prompt_leak" };
    }
    return { text: cleaned, rejected: false };
  }

  sanitizeStreamChunk(raw: string): string {
    return raw
      .replace(CONTROL_CHARS, "")
      .replace(INVISIBLE_CHARS, "")
      .replace(/[<>]/g, "");
  }

  /**
   * Produces a PII-redacted, bounded snippet for audit logs and dashboards.
   */
  redactForAudit(raw: string): string {
    return raw
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
      .replace(/\b(?:ord(?:er)?)[-_\s#]*[a-z0-9-]{4,}\b/gi, "[order-ref]")
      .replace(/(?<![\w#])#\d{4,}\b/g, "[ref]")
      .replace(/\+?\d[\d\s-]{8,}\d/g, "[phone]")
      .slice(0, 80)
      .trim();
  }
}
