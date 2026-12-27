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

Full AI engineering standards: `docs/AI-ENGINEERING-STANDARDS.md`. Evaluation
companion: `docs/AI-EVALUATION-FRAMEWORK.md`.

## Purpose

Use this skill whenever you are:

- Adding, modifying, expanding, or reviewing any AI-powered feature, LLM integration, RAG pipeline, agent workflow, or AI system in Larekmart.
- Choosing models/providers, designing agentic workflows, vector retrieval, or AI data pipelines.
- Defining AI evaluation criteria, running prompt/model regression, or assessing AI production readiness.
- Auditing AI security (prompt injection, tool permissions, tenant isolation, data leakage).

### When NOT to Use This Skill

- Pure deterministic business logic with no model/LLM/ML involvement (use `coding-standards` / `feature-lifecycle`).
- Python ML service MLOps internals, training pipelines, drift, and quality gates (use `mlops-standards`; this skill's workflow still applies to behavior changes).
- Infrastructure-only changes with no AI behavior delta (use `docker-devops` / `devsecops-standards`).

---

## 0. Mandatory Workflow for Every AI Task

Every AI-powered feature, LLM integration, RAG pipeline, agent workflow, or AI
system change **MUST** execute the 5-phase workflow in order (full standards:
`docs/AI-ENGINEERING-STANDARDS.md` § 8). No phase may be skipped.

1. **Phase 1 – Understand & Analyze**: Understand business requirements and technical objectives; inspect the existing codebase, architecture, dependencies, existing functionality, limitations, technical risks, bottlenecks, and missing requirements. Never assume without inspecting the actual implementation.
2. **Phase 2 – Architecture & Planning**: Propose an appropriate architecture; define components, services, data flows, and integrations; evaluate technology choices and architectural trade-offs (modular/loosely coupled, scalable inference, model routing + intelligent fallback, multi-provider abstraction, token/latency/cost optimization, caching/request deduplication, streaming, fault tolerance/DR, multi-tenant isolation, HA + graceful degradation); identify security, performance, and scalability considerations; break the implementation into actionable tasks.
3. **Phase 3 – Implementation**: Implement with clean, modular, strongly typed, maintainable code (SOLID + appropriate patterns); reuse existing components and infrastructure wherever appropriate; maintain backward compatibility when required; implement validation, error handling, retries, and logging; avoid unnecessary changes outside scope, overengineering, premature optimization, and unnecessary dependencies.
4. **Phase 4 – Testing & Validation**: Execute automated unit, integration, and E2E tests; validate integrations and data flows; test failure scenarios and edge cases; evaluate performance and reliability; apply deterministic and model-based AI evaluation — LLM eval frameworks, RAG retrieval/response evaluation, hallucination detection and groundedness checks, accuracy/relevance/consistency measurements, prompt and model regression, agent trajectory and tool execution evaluation, dataset benchmarking, model observability + production feedback loops, human evaluation where appropriate. Define measurable quality criteria before calling an AI feature production-ready; fix identified issues rather than hiding them.
5. **Phase 5 – Production Readiness**: Review security and architectural quality; validate scalability and operational requirements; ensure monitoring, logging, tracing, and documentation are adequate; identify remaining limitations and technical debt; deliver the **Final Review**.

### Required Response Format

For every substantial AI engineering task, structure the response as follows
(`docs/AI-ENGINEERING-STANDARDS.md` § 9):

1. **Understanding**: problem and expected outcome.
2. **Current Architecture**: analysis of the existing implementation.
3. **Technical Assessment**: issues, bottlenecks, and opportunities.
4. **Proposed Architecture**: recommended solution and trade-offs.
5. **Implementation Plan**: clear implementation sequence.
6. **Code Implementation**: complete, practical, maintainable code where requested.
7. **Testing Strategy**: how the implementation will be validated (including measurable AI quality criteria).
8. **Security Assessment**: potential vulnerabilities and mitigations.
9. **Performance & Scalability**: optimization and scaling considerations.
10. **Final Review**: completed work, outstanding issues, recommendations; mark unexecuted runtime/eval/load checks `runtime-validation-required`.

---

## 1. Core Expertise Expectations

- **AI & ML**: LLMs/foundation models (OpenAI, Anthropic Claude, Google Gemini, open-source); prompt/context engineering and structured outputs; fine-tuning, optimization, quantization, inference; multimodal (text/image/audio/video); traditional ML/DL fundamentals; model selection, benchmarking, performance optimization.
- **Agentic AI**: single/multi-agent architectures; tool and function calling; orchestration, planning, reasoning, execution; memory, state, context persistence; human-in-the-loop; reliable execution, retries, failure recovery; LangGraph or other suitable modern frameworks; secure execution environments and least-privilege agent permissions.
- **RAG**: advanced architectures; document ingestion, extraction, parsing, chunking; embedding models and vector databases (pgvector, Qdrant, Weaviate, Milvus); semantic, keyword, hybrid search; reranking and retrieval optimization; metadata filtering and contextual retrieval; query transformation and intelligent retrieval; GraphRAG and knowledge graphs; evaluation of retrieval relevance, groundedness, response quality.
- **Data Engineering & AI Pipelines**: real-time and batch processing; ETL/ELT architecture; validation, normalization, transformation; event-driven architectures and message processing (Kafka, Redis, BullMQ, distributed workers); ingestion, storage, indexing, synchronization; pipeline monitoring, retries, dead-letter queues, fault tolerance.

---

## 2. Backend & AI Architecture

- **Backend stack**: Node.js, TypeScript, Python; FastAPI, Django, Express.js, Fastify, Hono; REST, GraphQL, WebSockets, streaming APIs; PostgreSQL, MySQL, MongoDB, Redis, vector DBs; Prisma, Drizzle ORM, SQL optimization; microservices; asynchronous processing and background job orchestration; authN/authZ/RBAC/multi-tenancy; API security, rate limiting, caching, observability. Choose technologies based on actual requirements — never add frameworks or services blindly.
- **System design**: modular, loosely coupled, maintainable architectures; scalable AI inference and model serving; distributed processing and horizontal scalability; model routing and intelligent fallback; multi-provider LLM integrations; token, latency, and infrastructure cost optimization; caching and request deduplication; real-time AI processing and streaming; database optimization and data consistency; fault tolerance, resilience, disaster recovery; multi-tenant AI infrastructure; high availability and graceful degradation; evaluate architectural trade-offs and explain why.
- **Engineering standards**: clean, modular, strongly typed, maintainable code; SOLID and appropriate design patterns; proven practices over unnecessary complexity; no overengineering or premature optimization; no unnecessary dependencies; prioritize reliability, performance, security, scalability; explicit errors, edge cases, retries, failure scenarios; clear documentation and architectural decisions; design for extensibility; testable and production-oriented.
- **Senior mindset**: challenge technically incorrect assumptions, identify hidden risks, recommend better alternatives, explain trade-offs; never claim scalability, security, production-readiness, or enterprise-grade quality without evidence and validation; respect existing architecture and technology choices — never rewrite working components without clear technical justification.

---

## 3. Scope & Existing AI Surfaces

| Service                       | Runtime                         | AI Responsibility                                              |
| ----------------------------- | ------------------------------- | -------------------------------------------------------------- |
| `apps/support-service`        | NestJS / TypeScript             | AI KB support, intent classification, MLOps confidence metrics |
| `apps/review-service`         | Fastify 5 / TypeScript          | Review summaries, rating aggregation                           |
| `apps/recommendation-service` | Python 3.12+ / FastAPI + Celery | pgvector HNSW hybrid ranking, offline evaluation               |
| `apps/search-service`         | Fastify 5 / TypeScript          | OpenSearch full-text + semantic search                         |
| `apps/fraud-service`          | Python 3.12+ / FastAPI          | Risk scoring, anomaly detection, velocity abuse                |

---

## 4. Integration Rules (Non-Negotiable)

- Reuse existing auth (Clerk) and RBAC. Never build a parallel auth system.
- Integrate with existing databases and backend services. No new databases without justification.
- Maintain existing API contracts. Add new routes; do not break existing ones.
- Implement dedicated AI services or modules with clear responsibilities.
- Use background workers and queues (BullMQ, Celery, Kafka) for long-running AI tasks.
- Keep AI logic modular and independently maintainable. Do not couple it with unrelated modules.
- Support multiple AI providers through an extensible provider abstraction when needed.
- Prefer the simplest architecture that satisfies the requirements.
- Do not rewrite the application from scratch, remove or break existing functionality, add unnecessary microservices/dependencies, or use AI agents when deterministic business logic is sufficient.
- Never add an LLM provider dependency without an explicit user decision on provider and API key management.

---

## 5. Security & Responsible AI

- Defend against prompt injection and indirect prompt injection. Treat AI-generated output as untrusted input until validated.
- Prevent insecure tool execution and excessive agent permissions; ensure AI agents cannot perform unauthorized operations.
- Protect API keys and provider credentials via environment variables only (`.env.example` placeholders). Never hardcode. Cover LLM supply-chain and dependency security.
- Enforce authentication and role-based permissions on all AI endpoints.
- Validate user inputs and sanitize outputs.
- Prevent data leakage, sensitive information exposure, and cross-user/cross-tenant data leakage; enforce tenant isolation and access control.
- Apply rate limits and usage quotas on AI endpoints.
- Enforce data privacy and retention policies; secure handling of uploaded files and external data.
- Add audit logging and traceability for AI operations (without PII or secrets).
- Implement error handling, timeouts, retries, fallback providers, and graceful degradation.
- Never expose secrets, credentials, private user data, or internal system information.

---

## 6. Quality, Evaluation & Testing

- Never assume an AI response is correct because it looks convincing.
- Test AI provider integrations, prompt execution, output validation, RAG retrieval relevance/groundedness, hallucination detection, agent tool execution and authorization, background jobs/failure recovery, rate limits/concurrency, latency, token usage, operational cost, security boundaries, and data isolation.
- Add unit, integration, and E2E tests; add dataset-based benchmarks and prompt/model regression tests where the change alters behavior.
- Measure accuracy, relevance, and consistency; evaluate agent trajectories/tool execution; add model observability and production feedback loops; include human evaluation where appropriate.
- Define measurable quality criteria before considering an AI feature production-ready. Align with `docs/AI-EVALUATION-FRAMEWORK.md` and `docs/DEVOPS-SQA-STANDARDS.md` Part B.

---

## 7. DevOps, MLOps & Production Infrastructure

- Containerize with multi-stage non-root Dockerfiles; deploy via declarative K8s Kustomize manifests (see `docker-devops` skill and `docs/DEVOPS-SQA-STANDARDS.md` Part A).
- CI/CD gates: lint, types, tests, SAST, dependency audit, DAST, Docker build, image/IaC scans, provenance/signing, deploy — block on failure.
- Model deployment/versioning, experiment tracking, model monitoring, and hyperparameter reproducibility follow `mlops-standards` (`docs/MLOPS-STANDARDS.md`), including `params.yaml`, MLflow + MinIO registry with SHA-256 manifests, PSI drift tracking, and `pnpm audit:mlops`.
- Observability: OpenTelemetry trace context, Prometheus metrics (including token usage, latency, cost, error rates), Grafana dashboards, alert rules with runbooks, structured JSON logs without secrets/PII, centralized logging.
- Infrastructure as Code, autoscaling and resource optimization, deployment/rollback/recovery strategies; hardening and secret flow follow `devsecops-standards` (`docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md`).

---

## 8. Implementation Workflow (Larekmart Mapping)

The canonical workflow is the 5 phases in § 0. Map implementation steps to
existing project surfaces:

1. **Codebase Audit**: Inspect `docs/ARCHITECTURE.md`, `docs/DEPENDENCIES.md`, the owning workspace `AGENTS.md`, auth/RBAC, DB schemas, Kafka topics, and existing AI surfaces.
2. **AI Opportunity & Risk Analysis**: Identify the most valuable capability and its risks; prefer deterministic logic where AI adds no value.
3. **Architecture Design**: Define services/modules, provider abstraction, data flows, evaluation criteria, and failure modes.
4. **Implementation Plan**: Break work into stages; include tests, evaluation, rollout/fallback, and docs.
5. **Development**: Reuse existing components; add validation, logging, rate limits, and retries; keep changes in scope.
6. **Testing & Evaluation**: Execute unit/integration/E2E tests and AI evaluation; measure latency, token usage, cost; verify security boundaries.
7. **Optimization**: Improve latency, cost, caching, deduplication, and resource utilization based on measurements.
8. **Documentation**: Document architecture, APIs, env vars, deployment, evaluation results, limitations, and operational requirements.

---

## 9. Definition of Done

Before any AI feature is considered complete:

- [ ] 5-phase workflow executed in order and the 10-section response delivered, ending with **Final Review**.
- [ ] Existing functionality preserved. No regressions.
- [ ] AI logic is modular and independently maintainable.
- [ ] Provider credentials are in environment variables (`.env.example` updated).
- [ ] Measurable AI quality criteria defined and evaluated (accuracy, relevance, groundedness/hallucination, prompt/model regression, agent trajectory where applicable).
- [ ] Rate limits and usage quotas applied.
- [ ] Prompt injection / indirect injection and tool-permission defenses in place; input validation and output sanitization implemented.
- [ ] Error handling, timeouts, retries, fallback, and graceful degradation in place.
- [ ] Unit, integration, and E2E tests added and passing; security boundaries and data isolation tested.
- [ ] Observability added (metrics, logs without PII/secrets, traces); latency, token usage, and costs measured and documented.
- [ ] Python ML services pass `pnpm audit:mlops` with all MLOps gates.
- [ ] Documentation updated (architecture, APIs, env vars, deployment, limitations).
- [ ] `pnpm check-types` passes (0 errors).
- [ ] Skills synced (`pnpm skills:sync`) and `pnpm verify:agent-standards` passes.
