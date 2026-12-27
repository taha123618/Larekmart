import "reflect-metadata";
import { Injectable } from "@nestjs/common";
import { KNOWLEDGE_BASE, type KnowledgeItem } from "./knowledge-base.js";

export interface KnowledgeMatch {
  item: KnowledgeItem;
  score: number;
  keywordHits: number;
}

export interface RetrievalEvaluationResult {
  total: number;
  correct: number;
  accuracy: number;
  mrr: number;
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "do",
  "does",
  "how",
  "what",
  "my",
  "i",
  "to",
  "for",
  "of",
  "and",
  "or",
  "with",
  "can",
  "you",
  "in",
  "on",
  "it",
  "me",
  "this",
  "that",
]);

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s#-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(text: string): string[] {
  return normalize(text)
    .split(" ")
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

export function normalizeQueryForCache(text: string): string {
  return normalize(text);
}

@Injectable()
export class KnowledgeRetrievalService {
  /**
   * Deterministic retrieval over the curated support knowledge base. Combines
   * exact keyword hits (weighted higher for multi-word phrases) with a small
   * token-overlap fallback so partial paraphrases still surface an article.
   */
  retrieve(query: string, limit = 3): KnowledgeMatch[] {
    const normalized = ` ${normalize(query)} `;
    const queryTokens = new Set(tokenize(query));
    if (queryTokens.size === 0) return [];

    const matches: KnowledgeMatch[] = [];

    for (const item of KNOWLEDGE_BASE) {
      let keywordHits = 0;
      let score = 0;

      for (const keyword of item.keywords) {
        const kw = keyword.toLowerCase();
        if (normalized.includes(kw)) {
          keywordHits += 1;
          score += kw.includes(" ") ? 2 : 1.5;
        }
      }

      if (keywordHits === 0) {
        const itemTokens = new Set([
          ...tokenize(item.keywords.join(" ")),
          ...tokenize(item.answer),
        ]);
        let overlap = 0;
        for (const token of queryTokens) {
          if (itemTokens.has(token)) overlap += 1;
        }
        if (overlap >= 2) {
          score += overlap * 0.4;
        }
      }

      if (score > 0) {
        matches.push({
          item,
          score: Math.round(score * 100) / 100,
          keywordHits,
        });
      }
    }

    matches.sort(
      (a, b) =>
        b.score - a.score ||
        b.keywordHits - a.keywordHits ||
        a.item.id.localeCompare(b.item.id),
    );
    return matches.slice(0, Math.max(0, limit));
  }

  /**
   * Evaluates top-1 intent accuracy and mean reciprocal rank against a
   * labelled query dataset. Used by the AI evaluation test suite.
   */
  evaluate(
    dataset: Array<{ query: string; expectedIntent: string }>,
  ): RetrievalEvaluationResult {
    if (dataset.length === 0) {
      return { total: 0, correct: 0, accuracy: 0, mrr: 0 };
    }

    let correct = 0;
    let reciprocalRankSum = 0;

    for (const example of dataset) {
      const ranked = this.retrieve(example.query, 5);
      const top = ranked[0];
      if (top && top.item.intent === example.expectedIntent) {
        correct += 1;
      }
      const rankIndex = ranked.findIndex(
        (match) => match.item.intent === example.expectedIntent,
      );
      if (rankIndex >= 0) {
        reciprocalRankSum += 1 / (rankIndex + 1);
      }
    }

    return {
      total: dataset.length,
      correct,
      accuracy: Math.round((correct / dataset.length) * 1000) / 1000,
      mrr: Math.round((reciprocalRankSum / dataset.length) * 1000) / 1000,
    };
  }
}
