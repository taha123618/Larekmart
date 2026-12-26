---
name: ai-engineering-standards
description: >
  Enterprise-grade AI engineering standards for integrating AI capabilities,
  LLMs, RAG, and agents into Larekmart. Load this skill when adding or
  reviewing AI-powered features, LLM integrations, RAG pipelines, or agent
  workflows. Provides mandatory gates, integration rules, security requirements,
  and Definition of Done for AI changes.
alwaysLoad: false
triggers:
  - ai
  - artificial intelligence
  - llm
  - large language model
  - openai
  - anthropic
  - gemini
  - rag
  - retrieval augmented generation
  - agent
  - agentic
  - vector search
  - semantic search
  - embedding
  - prompt engineering
  - ai integration
  - ai feature
---

# AI Engineering Standards — Larekmart

Full AI engineering standards: `docs/AI-ENGINEERING-STANDARDS.md`.

---

## 1. Scope & Existing AI Surfaces

| Service                       | Runtime                         | AI Responsibility                                              |
| ----------------------------- | ------------------------------- | -------------------------------------------------------------- |
| `apps/support-service`        | NestJS / TypeScript             | AI KB support, intent classification, MLOps confidence metrics |
| `apps/review-service`         | Fastify 5 / TypeScript          | Review summaries, rating aggregation                           |
| `apps/recommendation-service` | Python 3.12+ / FastAPI + Celery | pgvector HNSW hybrid ranking, offline evaluation               |
| `apps/search-service`         | Fastify 5 / TypeScript          | OpenSearch full-text + semantic search                         |
| `apps/fraud-service`          | Python 3.12+ / FastAPI          | Risk scoring, anomaly detection, velocity abuse                |

---

## 2. Integration Rules (Non-Negotiable)

- Reuse existing auth (Clerk) and RBAC. Never build a parallel auth system.
- Integrate with existing databases and backend services. No new databases without justification.
- Maintain existing API contracts. Add new routes; do not break existing ones.
- Implement dedicated AI services or modules with clear responsibilities.
- Use background workers and queues (BullMQ, Celery, Kafka) for long-running AI tasks.
- Keep AI logic modular and independently maintainable. Do not couple it with unrelated modules.
- Support multiple AI providers through an extensible provider abstraction when needed.
- Prefer the simplest architecture that satisfies the requirements.

---

## 3. Security & Reliability

- Protect API keys and provider credentials. Use environment variables only. Never hardcode.
- Prevent prompt injection. Treat AI-generated output as untrusted input.
- Enforce authentication and role-based permissions on all AI endpoints.
- Validate user inputs and sanitize outputs.
- Prevent cross-user and cross-tenant data leakage.
- Apply rate limits and usage quotas on AI endpoints.
- Implement error handling, timeouts, retries, and graceful degradation.
- Ensure AI agents cannot perform unauthorized operations.
- Add AI request and response logging (without PII or secrets).

---

## 4. Testing & Evaluation

- Test AI provider integrations.
- Test prompt execution and output validation.
- Evaluate RAG retrieval quality where applicable.
- Test agent tool execution and authorization.
- Validate background jobs and failure recovery.
- Test rate limits and concurrent requests.
- Measure latency, token usage, and operational costs.
- Add unit, integration, and end-to-end tests.
- Test security boundaries and data isolation.

---

## 5. Implementation Workflow

1. Codebase Audit: Understand the existing application and architecture.
2. AI Opportunity Analysis: Identify the most valuable AI capabilities.
3. Architecture Design: Define AI services, integrations, data flows, and dependencies.
4. Implementation Planning: Break the work into manageable development stages.
5. Development: Implement and integrate the functionality.
6. Testing: Validate functionality, security, reliability, and performance.
7. Optimization: Improve latency, model costs, and resource utilization.
8. Documentation: Document architecture, APIs, environment variables, deployment, and operational requirements.

---

## 6. Definition of Done

Before any AI feature is considered complete:

- [ ] Existing functionality preserved. No regressions.
- [ ] AI logic is modular and independently maintainable.
- [ ] Provider credentials are in environment variables (`.env.example` updated).
- [ ] Rate limits and usage quotas applied.
- [ ] Input validation and output sanitization implemented.
- [ ] Error handling, timeouts, retries, and graceful degradation in place.
- [ ] Unit and integration tests added and passing.
- [ ] Security boundaries and data isolation tested.
- [ ] Latency, token usage, and costs measured and documented.
- [ ] Documentation updated (architecture, APIs, env vars, deployment).
- [ ] `pnpm check-types` passes (0 errors).
- [ ] Skills synced: `pnpm skills:sync`.
