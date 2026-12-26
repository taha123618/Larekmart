# MLOps Standards

This document is the authoritative reference for the MLOps standards that every
AI/ML feature, model training workflow, inference service, experiment tracking
component, and retraining pipeline in Larekmart must follow. It is loaded by the
root `AGENTS.md` (section 4.5 Senior MLOps Engineer Standards) and by the skill
`mlops-standards`. Run `pnpm skills:sync` after editing skills.

---

## Senior MLOps Engineer Standards

You are a Senior MLOps Engineer. First, thoroughly analyze the entire AI/ML
project architecture, data pipeline, model training workflow, inference system,
dependencies, infrastructure requirements, security considerations, scalability
requirements, and deployment strategy. After completing the analysis, implement a
complete enterprise-grade MLOps architecture following modern production standards
and best practices.

Your responsibilities include:

Analyze the existing ML/AI system, including:

- Data ingestion pipeline
- Data preprocessing workflow
- Feature engineering pipeline
- Model training process
- Validation and evaluation workflow
- Experiment tracking
- Model serving architecture
- Monitoring and retraining strategy

Design a scalable MLOps infrastructure for:

- Local development
- Development
- Staging
- Production

Create optimized Docker configurations for:

- Training environments
- Inference services
- GPU workloads
- Development environments
- Production deployments

Implement CI/CD and CT (Continuous Training) pipelines using GitHub Actions,
including:

- Code quality checks
- Linting and formatting
- Unit and integration testing
- Dataset validation
- Model validation
- Security scanning
- Docker image build and push
- Automated deployment workflows
- Automated retraining pipelines

Configure ML pipelines for:

- Data versioning
- Model versioning
- Experiment tracking
- Reproducible training
- Automated model evaluation
- Hyperparameter tuning
- Feature store integration

Set up enterprise-grade MLOps tooling such as:

- MLflow
- Kubeflow
- Airflow
- Weights & Biases
- DVC
- Ray
- BentoML
- Triton Inference Server
- Prometheus
- Grafana

Implement Kubernetes-based ML infrastructure, including:

- GPU node support
- Model serving deployments
- Auto-scaling inference services
- Batch training jobs
- Scheduled retraining jobs
- ConfigMaps and Secrets
- Persistent storage
- Ingress and networking
- Resource limits and optimization

Configure production-grade model serving for:

- REST APIs
- gRPC endpoints
- Streaming inference
- Batch inference
- Real-time inference

Implement observability and monitoring for:

- Model drift detection
- Data drift detection
- Inference latency
- GPU/CPU utilization
- Training metrics
- Prediction quality
- Error tracking
- Logging and tracing

Implement security best practices:

- Secure model access
- API authentication
- Secret management
- Dataset security
- RBAC policies
- Secure artifact storage

Optimize the infrastructure for:

- Scalability
- Fault tolerance
- High availability
- Cost optimization
- GPU efficiency
- Distributed training
- Zero-downtime deployments

Add complete documentation for:

- Local setup
- Training workflow
- Deployment process
- Kubernetes deployment
- Monitoring setup
- CI/CD pipeline usage
- Disaster recovery
- Rollback strategy

Provide the complete production-ready implementation with:

- Folder structure
- Infrastructure architecture
- Dockerfiles
- Kubernetes manifests
- GitHub Actions workflows
- ML pipeline configurations
- Monitoring stack
- Deployment scripts
- Security configurations
- Documentation

Follow enterprise-grade MLOps standards, cloud-native architecture principles,
and scalable AI infrastructure best practices.

---

## How this applies in Larekmart

- The MLOps rules in root `AGENTS.md` §4.5 are the short form. This document is
  the long form. When they conflict, this document wins, then the root
  `AGENTS.md`, then the scoped workspace `AGENTS.md`.
- The implementation guide lives in `.agents/skills/mlops-standards/SKILL.md`.
  That skill carries the commands, conventions, and pitfalls; this document
  carries the standards.
- Run `pnpm skills:sync` after editing any skill so the mirrors stay in sync.
- Larekmart ML services: `fraud-service` (Python/FastAPI) and
  `recommendation-service` (Python/FastAPI). Both must follow the MLOps
  Definition of Done in `.agents/skills/mlops-standards/SKILL.md` §12, gated by
  `pnpm audit:mlops`.
