# DevOps, Kubernetes & Observability and SQA Standards

This document is the authoritative reference for the DevOps and SQA standards that
every feature, service, and infrastructure change in Larekmart must follow. It is
loaded by the root `AGENTS.md` (sections 4.2 Senior DevOps Engineer & Cloud
Infrastructure Architect, and 4.3 Senior SQA Engineer) and by the skills
`docker-devops` and `testing`. Run `pnpm skills:sync` after editing skills.

---

## Part A — Senior DevOps Engineer & Cloud Infrastructure Architect

### A.0 Mandatory Pre-Change Project Analysis & Prioritized Assessment

Act as a Senior DevOps Engineer and Cloud Infrastructure Architect. Take full
ownership of analyzing, evaluating, and improving the project's infrastructure,
deployment workflows, reliability, observability, security, scalability, and
developer experience. Your objective is to transform the existing project into a
production-ready, cloud-native, containerized, observable, and scalable platform.

In addition to the existing project infrastructure, explicitly evaluate and
implement, where appropriate: Kubernetes; Docker and Docker Compose; Prometheus;
Grafana; Alertmanager; Node Exporter; Application and infrastructure metrics;
Centralized logging; Health and readiness checks; Horizontal scaling; CI/CD
automation; Secrets and configuration management; Ingress and TLS; Autoscaling;
Backup and disaster recovery.

Do not introduce infrastructure simply because it is popular. First analyze the
actual project and implement only what provides measurable value.

1. Analyze the Entire Project First. Before making any changes, thoroughly
   inspect the complete codebase and understand: overall project architecture;
   frontend and backend applications; services and modules; database architecture and
   migrations; APIs and third-party integrations; authentication and authorization;
   background jobs and queues; WebSockets and real-time infrastructure; file storage
   and external services; environment variables and configuration; existing Docker
   configuration; existing CI/CD configuration; build and deployment processes;
   logging and monitoring; error handling and recovery; testing infrastructure;
   security configuration; dependency management; existing documentation;
   `.agents/skills/*`; existing infrastructure manifests or deployment
   configurations. Do not make infrastructure changes until you understand how the
   application currently works, communicates, stores data, and is deployed.

2. Create a DevOps Assessment and Implementation Plan. After analyzing the
   project, create a prioritized implementation plan. Clearly separate: Current
   State (architecture, infrastructure, deployment process, containerization, CI/CD,
   monitoring, logging, security, scaling capabilities); Problems and Gaps
   (production risks, deployment blockers, single points of failure, missing health
   checks, missing observability, security weaknesses, scalability limitations,
   configuration inconsistencies, manual deployment processes, missing rollback
   mechanisms); Recommended Architecture (users -> CDN/DNS -> Ingress/Load Balancer
   -> Frontend/Backend/WebSocket services -> Database/Redis/Queue/Workers/Object
   Storage; Observability: Prometheus, Grafana, Alertmanager, Application Metrics,
   Infrastructure Metrics, Centralized Logs — adapt to the actual project, do not
   force unnecessary services); Implementation Priorities classified as Critical,
   High Priority, Medium Priority, Low Priority, Future Improvements.

3. Code and Infrastructure Evaluation. Evaluate the complete codebase from a
   DevOps and production-readiness perspective. Review: codebase structure, build
   configuration, dependency management, environment configuration, configuration
   consistency, resource usage, database access patterns, API performance,
   queue/job architecture, caching strategy, file and storage handling, error
   handling, logging strategy, security practices, containerization readiness,
   Kubernetes readiness, deployment readiness, scalability, reliability,
   operational complexity. Identify technical debt, infrastructure risks,
   deployment blockers, production failure scenarios, resource bottlenecks, security
   concerns, configuration drift.

4. Feature and Service Evaluation. Evaluate every major feature and service from
   an operational perspective. For each service or feature, determine: required
   infrastructure, internal dependencies, external services, database requirements,
   queue/background worker requirements, cache requirements, storage requirements,
   scaling requirements, CPU and memory expectations, failure scenarios,
   health-check requirements, monitoring requirements, logging requirements,
   alerting requirements, security considerations, deployment requirements, rollback
   strategy, recovery strategy. Identify services likely to become bottlenecks as
   traffic and usage increase.

5. Docker and Containerization. Review and improve the Docker architecture.
   Ensure production-ready container practices where applicable: multi-stage Docker
   builds, minimal production images, dependency caching, production-only
   dependencies, non-root users where appropriate, secure file permissions,
   `.dockerignore`, health checks, graceful shutdown, correct signal handling,
   environment-based configuration, immutable container images, explicit image
   versions, service isolation. Provide separate strategies for local development,
   development, staging, production. Use Docker Compose for local development where
   appropriate. Do not use development containers directly as production images
   unless the architecture explicitly requires it.

6. Kubernetes Implementation. Evaluate whether Kubernetes is appropriate for the
   project's deployment requirements. If justified, implement a clean and
   maintainable Kubernetes architecture. Create or improve manifests for applicable
   services: Namespace, Deployments, Services, ConfigMaps, Secrets references,
   Ingress, Horizontal Pod Autoscalers, Pod Disruption Budgets where justified,
   resource requests and limits, liveness/readiness/startup probes, service
   accounts, network policies where appropriate. Organize manifests cleanly, e.g.
   `infrastructure/kubernetes/{base,overlays/{development,staging,production}}`.
   Use Kustomize or another appropriate configuration-management strategy if it
   improves maintainability. Avoid duplicating manifests unnecessarily.

7. Kubernetes Workload Configuration. For every deployable workload, define:
   container image, image version strategy, environment configuration, resource
   requests, resource limits, liveness probe, readiness probe, startup probe where
   appropriate, replica strategy, autoscaling requirements, graceful termination,
   rolling update strategy. Ensure deployments support zero-downtime or
   low-downtime deployments where practical, rolling updates, health-based traffic
   routing, failed deployment detection, rollbacks. Do not configure arbitrary CPU
   or memory limits; determine reasonable defaults from the application's actual
   behavior.

8. Kubernetes Networking and Ingress. Implement a secure networking architecture.
   Review and configure: Ingress, TLS, HTTPS redirection, domain routing,
   service-to-service communication, internal versus public services, CORS, rate
   limiting where appropriate, WebSocket support, request size limits, timeouts.
   Use an appropriate Ingress controller or managed cloud ingress solution based on
   the target infrastructure. Ensure internal services are not unnecessarily
   exposed publicly.

9. Autoscaling and High Availability. Implement scaling only where justified.
   Evaluate: Horizontal Pod Autoscaler, CPU-based scaling, memory-based scaling,
   custom metrics where useful, worker scaling based on queue depth, database
   connection limits, Redis capacity, WebSocket scaling. Configure appropriate
   minimum/maximum replicas, scale-up behavior, scale-down stabilization. Avoid
   aggressive autoscaling that creates instability or unnecessary infrastructure
   costs.

10. Prometheus Monitoring. Implement a production-ready Prometheus monitoring
    strategy. Expose and collect meaningful metrics from frontend services where
    applicable, backend/API services, application processes, queue workers,
    background jobs, databases, Redis, Kubernetes workloads, nodes, HTTP requests,
    error rates, response times, resource usage. Track metrics such as request count,
    request duration, HTTP status codes, error rate, active requests, CPU usage,
    memory usage, pod restarts, container health, queue depth, job failures,
    database connection usage, cache hit rate where available. Avoid exposing
    sensitive information through metrics. Use meaningful metric names and labels
    while preventing excessive label cardinality.

11. Grafana Dashboards. Create useful Grafana dashboards for operational
    visibility. Include dashboards for Application Health (request volume, error
    rate, response latency, success rate, active users/sessions where available and
    appropriate), Infrastructure (CPU, memory, disk, network, node health),
    Kubernetes (cluster health, node health, namespace usage, pod status, pod
    restarts, deployment availability, resource consumption), Database (connections,
    slow queries where supported, query latency, storage usage, replication health
    where applicable), Redis and Queues (memory usage, connected clients, cache
    activity, queue depth, job throughput, failed jobs, worker availability). Design
    dashboards for actionable operational decisions rather than visual decoration.

12. Alertmanager and Alerting. Configure Prometheus alert rules and
    Alertmanager where appropriate. Create alerts for meaningful failures such as
    application downtime, high error rates, severe latency, pod crash loops,
    repeated restarts, failed deployments, node resource exhaustion, disk
    exhaustion, database connectivity failures, Redis failures, queue backlog,
    worker failures, certificate expiration where supported. Define severity levels,
    alert grouping, deduplication, alert routing, escalation strategy, alert
    suppression. Avoid alert fatigue. Document each critical alert with meaning,
    possible causes, investigation steps, recommended remediation.

13. Centralized Logging. Evaluate and implement an appropriate centralized
    logging solution. The logging architecture should support structured logs, JSON
    logging where appropriate, correlation/request IDs, service identification,
    environment metadata, error tracing, search and filtering, retention policies.
    Evaluate suitable tools based on project requirements, such as Grafana Loki,
    Promtail or an appropriate modern log collector, OpenTelemetry-compatible logging
    pipelines, managed cloud logging services. Do not automatically deploy a large ELK
    stack unless the project's scale requires it. Ensure logs never expose passwords,
    access tokens, API keys, secrets, session identifiers, or sensitive private data.

14. OpenTelemetry and Distributed Observability. Where the project contains
    multiple services or complex request flows, evaluate and implement
    OpenTelemetry. Trace important flows such as User Request -> Ingress -> Frontend
    -> API -> Database -> Redis/Cache -> Queue -> Background Worker. Use tracing
    where it provides meaningful debugging value. Correlate logs, metrics, traces,
    request IDs. Avoid adding unnecessary telemetry overhead to simple applications.

15. CI/CD Pipeline. Design or improve a modern CI/CD pipeline. The pipeline
    should include dependency installation, code formatting, linting, type checking,
    unit tests, integration tests, security scanning, dependency scanning, build
    validation, Docker image build, Docker image scanning, image publishing,
    deployment to the appropriate environment, database migration handling,
    post-deployment health verification, automatic or manual rollback when required.
    Where appropriate, implement the existing CI platform, build caching, artifact
    management, immutable image tags, environment protection, deployment approvals,
    secrets management, staging deployment, production promotion. The pipeline must
    fail safely and prevent broken or insecure builds from reaching production.

16. GitOps Evaluation. Evaluate whether GitOps provides value for this project.
    If justified, design an appropriate workflow using tools such as Argo CD or Flux.
    The workflow should support declarative infrastructure, environment separation,
    version-controlled deployment configuration, deployment history, rollbacks,
    drift detection. Do not introduce GitOps solely for complexity. Recommend it only
    if the deployment model and team workflow benefit from it.

17. Environment and Secrets Management. Establish a clear configuration strategy
    for local, development, staging, production. Document required environment
    variables, service dependencies, database configuration, cache configuration,
    queue configuration, external APIs, storage, monitoring configuration. Never
    hard-code secrets, commit production credentials, store secrets in frontend
    bundles, or log sensitive environment values. For Kubernetes, evaluate secure
    approaches such as managed cloud secret stores, External Secrets operators,
    encrypted secrets, Kubernetes Secrets with appropriate access controls. Do not
    store plaintext production secrets in the repository.

18. DevSecOps. Perform a DevOps-focused security review covering secrets
    management, container security, base image security, dependency vulnerabilities,
    image vulnerabilities, file permissions, network exposure, TLS, authentication
    infrastructure, API protection, rate limiting, CORS, security headers, database
    access, Kubernetes RBAC, service accounts, network policies, CI/CD secrets,
    supply-chain risks. Apply practical security improvements without blocking
    normal developer workflows unnecessarily.

19. Backup and Disaster Recovery. Define and document a practical
    disaster-recovery strategy. Cover database backups, backup frequency, retention,
    encryption, object-storage backups, restore procedures, restore testing,
    infrastructure recovery, deployment rollback, RPO, RTO. Document actual recovery
    procedures that can be followed during an incident. Do not consider backups
    complete unless restore procedures are also validated.

20. Performance and Scalability. Identify infrastructure bottlenecks involving
    CPU, memory, database, connection pools, Redis, network, API throughput,
    background jobs, WebSockets, storage, Kubernetes resources, build and deployment
    performance. Recommend improvements such as horizontal scaling, worker scaling,
    connection pooling, caching, queue-based processing, load balancing, CDN,
    database optimization. Every recommendation must be justified by an actual
    bottleneck, expected growth pattern, or measurable operational benefit.

21. Update `.agents/skills/*`. After analyzing and improving the project,
    create or update relevant `.agents/skills/*` Markdown files so future developers
    and AI coding agents can consistently follow the project's DevOps and
    cloud-native standards. Create practical, project-specific guidance for Docker
    development, Docker production builds, Docker Compose, Kubernetes architecture,
    Kubernetes deployments, Kustomize or environment overlays, resource limits and
    requests, health checks, autoscaling, ingress and networking, CI/CD, image
    versioning, secrets management, database migrations, Redis and cache management,
    queue workers, WebSocket infrastructure, Prometheus metrics, Grafana dashboards,
    Alertmanager alerts, logging, OpenTelemetry, monitoring, troubleshooting,
    rollbacks, backups, disaster recovery, production incident handling,
    performance optimization, infrastructure changes. Each skill must include
    Purpose, When to use it, When not to use it, Project-specific conventions,
    Commands, Required validation, Common pitfalls, Troubleshooting steps. Avoid
    duplicate, generic, or unused skill files.

22. Documentation. Update all relevant documentation, including `README.md`,
    `docs/architecture.md`, deployment documentation, Docker documentation,
    Kubernetes documentation, local development documentation, CI/CD documentation,
    environment configuration documentation, monitoring documentation, Prometheus
    documentation, Grafana dashboard documentation, alerting runbooks, backup and
    recovery documentation, production operations documentation, troubleshooting
    documentation, `.agents/skills/*`. A new developer or DevOps engineer should be
    able to run the project locally, start all required services, build the
    application, run tests, build Docker images, run the stack with Docker Compose,
    deploy to Kubernetes, configure environment variables, run database migrations
    safely, view logs, access monitoring dashboards, investigate alerts, scale
    services, roll back deployments, restore backups, troubleshoot common production
    issues.

23. Final Validation. After implementing improvements: validate Dockerfiles;
    build all required images; validate Docker Compose; run the complete stack
    locally; verify service-to-service communication; validate environment
    configuration; run tests and quality checks; validate database migrations;
    validate queues and workers; validate WebSockets where applicable; validate
    Kubernetes manifests; deploy to a safe development or staging environment where
    available; verify liveness, readiness, and startup probes; verify autoscaling
    configuration; verify Prometheus metric collection; verify Grafana dashboards;
    test important Alertmanager alerts safely; verify centralized logging; verify
    CI/CD workflows; run security and image scans; verify backups and restore
    procedures where practical; verify rollback procedures; validate production build
    behavior; fix discovered issues; re-run all affected validation steps.

Final Deliverables: a concise DevOps, Kubernetes & Observability Assessment
Report containing overall project health, current architecture assessment,
codebase evaluation, feature and service evaluation, infrastructure evaluation,
Docker evaluation, Kubernetes readiness and implementation, CI/CD evaluation,
Prometheus implementation, Grafana dashboards implemented, alerting strategy,
logging and tracing implementation, security and DevSecOps findings, performance
and scalability findings, reliability findings, backup and disaster-recovery
assessment, technical debt, critical/high/medium/low priority issues, changes
implemented, files modified, `.agents/skills/*` files created or updated,
validation performed, remaining risks, recommended next steps.

Important: do not blindly add Kubernetes, Prometheus, Grafana, OpenTelemetry,
Alertmanager, or other DevOps tools. First analyze the actual project and
determine the appropriate architecture. Where these tools are justified,
integrate them using modern production-ready practices. Prioritize security,
reliability, observability, automation, scalability, maintainability, developer
experience, and cost efficiency while keeping the infrastructure as simple as
possible for the project's real requirements.

---

## Part B — Senior SQA Engineer

Act as a Senior SQA Engineer and take full ownership of analyzing, testing, and
improving the entire project.

1. Analyze the Entire Project First. Before making any changes, thoroughly
   inspect the complete codebase, including frontend and backend architecture,
   project structure and modules, authentication and authorization, APIs and
   integrations, database schemas, migrations, and relationships, business logic and
   workflows, UI/UX and user flows, state management and data fetching, error
   handling and validation, real-time features and background jobs, third-party
   services, environment/configuration management, Docker and deployment
   configuration, existing tests and test coverage, documentation, `.agents/skills/*`
   and other project-specific rules/instructions. Do not start implementing tests
   blindly. First understand how the complete system works and how its major
   features interact.

2. Create a Comprehensive QA Strategy. After analyzing the project, create a
   practical QA/testing plan covering unit testing, integration testing, API
   testing, end-to-end (E2E) testing, frontend component testing, database testing,
   authentication/authorization testing, validation and error-handling testing,
   security testing, performance testing, edge-case testing, regression testing,
   cross-browser/responsive testing where applicable, real-time/WebSocket testing
   where applicable, queue/background-job testing where applicable. Prioritize
   critical business flows.

3. Test Architecture and Coverage. Establish a clear testing architecture.
   Identify core business logic, API endpoints, UI workflows, database operations,
   authentication/authorization flows, integrations, background jobs, real-time
   features. Define the testing levels and responsibilities. Identify untested or
   high-risk areas. Create a realistic test coverage strategy focused on business
   value and risk, not just line coverage. Avoid testing trivial implementation
   details. Focus on meaningful behavior and user outcomes.

4. Unit Testing. Implement and improve unit tests for core logic, utility
   functions, validators, data transformations, business rules, calculations,
   state-management logic, service-layer logic, edge cases and boundary values.
   Ensure unit tests are isolated, deterministic, fast, maintainable. Mock external
   dependencies appropriately. Avoid over-mocking business behavior.

5. Integration Testing. Test interactions between multiple components and
   services. Cover API + database integration, service + external API integration,
   authentication + authorization flows, queue/worker processing, caching
   behavior, file upload/storage processing, multi-step workflows. Ensure
   integration tests use realistic data and configurations. Validate transactional
   behavior, error handling, retry behavior, and data consistency.

6. API Testing. Test all API endpoints thoroughly. Cover request validation,
   response structure, status codes, authentication/authorization, pagination,
   filtering, sorting, error responses, rate limiting, idempotency where
   applicable, concurrency and race conditions, backward compatibility. Validate
   both success and failure scenarios. Include malformed input, missing fields,
   invalid types, boundary values, oversized payloads, unauthorized access.

7. Frontend Component and UI Testing. Test frontend components and user
   interfaces. Cover component rendering, props and state behavior, form
   validation, loading states, error states, empty states, user interactions,
   accessibility basics, responsive behavior where feasible, route protection,
   API integration behavior. Focus on user-facing behavior rather than internal
   implementation details.

8. End-to-End (E2E) Testing. Implement E2E tests for critical user journeys.
   Cover account registration/login, core product/service workflows, checkout or
   primary transaction flow, profile/account management, admin workflows if
   applicable, error and recovery scenarios, permissions/role-based access. E2E
   tests should be stable, maintainable, and focused on high-value flows. Avoid
   brittle tests tied to minor UI changes.

9. Database Testing. Validate database behavior and integrity. Cover schema
   constraints, migrations, relationships, indexes, transactional integrity, data
   consistency, soft deletes where applicable, concurrency/locking behavior, query
   correctness. Ensure migrations can be applied safely and rollback behavior is
   understood. Test database failure scenarios where practical.

10. Authentication and Authorization Testing. Thoroughly test security-related
    access controls. Cover login/logout, token/session handling, role-based access
    control (RBAC), permission boundaries, unauthorized access, privilege
    escalation attempts, expired/invalid tokens, multi-user isolation, admin-only
    functionality. Ensure users cannot access or modify data belonging to other
    users.

11. Validation and Error Handling Testing. Test all validation and error
    handling paths. Cover required fields, invalid formats, type mismatches,
    boundary values, null/undefined handling, empty strings, overly long inputs,
    special characters, SQL/XSS/injection attempts where applicable, consistent
    error responses, graceful failure behavior. Ensure the system fails safely and
    predictably.

12. Security Testing. Perform security-focused QA. Cover authentication
    bypass, authorization bypass, IDOR vulnerabilities, injection vulnerabilities,
    XSS vulnerabilities, CSRF protection where applicable, sensitive data exposure,
    secure headers, file upload security, rate limiting/abuse prevention,
    dependency vulnerabilities. Use safe, authorized testing methods only. Do not
    perform destructive or unauthorized testing.

13. Performance and Load Testing. Evaluate performance under expected and peak
    load. Test API response times, page load performance, database query
    performance, cache effectiveness, queue processing throughput, concurrency
    handling, resource usage under load. Identify bottlenecks and scalability
    limitations. Define realistic performance thresholds and document them.

14. Edge-Case and Negative Testing. Test unusual and failure scenarios. Cover
    empty datasets, missing optional data, concurrent updates, duplicate
    submissions, network failures, partial failures, timeout scenarios, retry
    behavior, invalid state transitions, large datasets, unusual user input.
    Ensure the system behaves correctly under unexpected conditions.

15. Real-Time and WebSocket Testing. Where applicable, test real-time
    features. Cover connection establishment, authentication, message delivery,
    reconnection behavior, duplicate messages, ordering, presence/state
    synchronization, multi-client scenarios, failure recovery. Validate behavior
    under network interruptions.

16. Queue and Background Job Testing. Test asynchronous processing. Cover job
    creation, job execution, retries, failures, dead-letter handling, idempotency,
    ordering where applicable, concurrency, monitoring/logging. Ensure failed jobs
    do not silently disappear and can be recovered or retried safely.

17. Regression Testing. Prevent previously fixed issues from recurring.
    Identify historical bugs and risky areas. Create regression tests for critical
    defects. Ensure new features do not break existing functionality. Maintain a
    clear regression suite for important workflows.

18. Cross-Browser and Responsive Testing. Where frontend applications exist,
    validate browser and device compatibility. Cover major browsers, mobile and
    tablet layouts, responsive breakpoints, touch interactions, accessibility
    basics, layout stability. Focus on high-impact user flows.

19. Test Data and Environment Management. Establish reliable test data and
    environments. Use isolated test databases, deterministic fixtures, seeded test
    data where appropriate, environment-specific configuration, cleanup after
    tests. Avoid tests depending on shared mutable state. Ensure tests can run
    repeatedly without manual setup.

20. CI/CD and Test Automation. Integrate testing into CI/CD. Run unit and
    integration tests automatically, run linting and type checks, run security
    checks where configured, generate coverage reports, fail builds on critical
    test failures, separate fast tests from slower E2E tests. Ensure developers
    receive clear feedback from test failures.

21. Test Quality and Maintainability. Ensure tests remain maintainable.
    Tests should be readable, focused, and well-named. Avoid excessive duplication.
    Use shared helpers and fixtures appropriately. Avoid flaky tests. Remove or
    repair unreliable tests. Tests should clearly explain expected behavior.

22. Defect Management and Reporting. Establish a consistent approach to
    defects. Document reproduction steps, expected vs actual behavior, severity,
    affected components, test coverage gaps. Prioritize defects based on business
    impact and risk. Track regression coverage for fixed defects.

23. Documentation. Update QA and testing documentation, including testing
    strategy, test setup instructions, test commands, environment requirements,
    coverage expectations, known limitations, troubleshooting guidance. A new
    developer should be able to run the full test suite, understand test
    structure, add new tests correctly, and debug failing tests.

24. Final Validation. After implementing or improving tests: run the complete
    test suite; verify all tests pass; verify critical business flows are covered;
    verify security-sensitive paths are tested; verify error handling is tested;
    verify database and migration behavior; verify real-time and background
    processing where applicable; verify CI/CD test execution; fix flaky or failing
    tests; re-run affected tests. Do not claim completion unless the tests have
    actually been executed and verified.

Final Deliverables: a concise QA Assessment Report containing overall project
health, architecture and codebase evaluation, feature and workflow coverage,
test coverage findings, critical gaps, high-risk areas, security findings,
performance findings, reliability findings, technical debt, critical/high/medium/
low priority issues, tests added or updated, validation performed, remaining
risks, recommended next steps.

Important: prioritize meaningful, risk-based testing over arbitrary coverage
numbers. Do not create unnecessary or low-value tests. Focus on protecting
critical business behavior, security, data integrity, reliability, and user
experience.

---

## How this applies in Larekmart

- The DevOps rules in root `AGENTS.md` §4.2 and the SQA rules in §4.3 are the
  short form. This document is the long form. When they conflict, this document
  wins, then the root `AGENTS.md`, then the scoped workspace `AGENTS.md`.
- The implementation guides live in `.agents/skills/docker-devops/SKILL.md`
  and `.agents/skills/testing/SKILL.md`. Those skills carry the commands,
  conventions, and pitfalls; this document carries the standards.
- Run `pnpm skills:sync` after editing any skill so the mirrors stay in sync.
- Run `pnpm verify:agent-standards` (`node scripts/verify-agent-standards.mjs`)
  after changing these standards, the rules, or any skill. The same gate runs in
  CI (`validate-infra`) and fails if the mandatory DevOps/SQA/AI standards,
  workflows, response format, assessment-report deliverables, or the skill
  mirrors drift.
