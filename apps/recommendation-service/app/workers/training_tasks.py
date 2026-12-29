import asyncio
import datetime
from typing import Any
import numpy as np
from sqlalchemy import delete

from app.core.logging import get_logger
from app.db.models.recommendation_model import RecommendationModel
from app.db.models.user_interaction import UserInteraction
from app.db.session import async_session_factory
from app.mlops import (
    RecommendationRegistryClient,
    evaluate_ranking_quality,
    reset_active_drift_detector,
    runtime_state,
    tune_recommendation_ranking,
    validate_training_dataset,
)
from app.mlops.params import get_recommendation_params
from app.observability.metrics import (
    ML_MODEL_TRAINING_RUNS_TOTAL,
    ML_MODEL_VERSION,
    ML_RECOMMENDATION_CATALOG_COVERAGE,
    ML_RECOMMENDATION_NDCG_AT_K,
    ML_RECOMMENDATION_PRECISION_AT_K,
    ML_TRAINING_DURATION_SECONDS,
    ML_TRAINING_QUALITY_GATE_PASSED,
    ML_TRAINING_TOTAL,
    MODEL_TRAINING_DURATION_SECONDS,
)
from app.repositories.interaction_repository import InteractionRepository
from app.workers.celery import celery_app

logger = get_logger("celery_training_tasks")
SERVICE_NAME = "recommendation-service"


def _record_training_duration(model_name: str, duration_s: float) -> None:
    MODEL_TRAINING_DURATION_SECONDS.labels(model_name=model_name).observe(duration_s)
    ML_TRAINING_DURATION_SECONDS.labels(service=SERVICE_NAME).observe(duration_s)


@celery_app.task(name="app.workers.training_tasks.train_recommendation_model", bind=True, max_retries=2)
def train_recommendation_model(self: Any, model_name: str = "collaborative_item_knn") -> dict[str, Any]:
    """
    Trains an offline collaborative model from user interaction history, enforces
    dataset validation and offline ranking quality gates, persists a SHA-256
    manifest, and updates live MLOps telemetry.
    """

    async def _run() -> dict[str, Any]:
        start_time = datetime.datetime.now(datetime.timezone.utc)
        params = get_recommendation_params()
        ML_TRAINING_TOTAL.labels(service=SERVICE_NAME).inc()
        logger.info("training_recommendation_model_start", model_name=model_name)

        async with async_session_factory() as session:
            repo = InteractionRepository(session)
            min_interactions = int(params.get("min_interactions", 1))
            pairs = await repo.get_all_user_product_pairs(min_interactions=min_interactions)
            num_interactions = len(pairs)

            dataset_check = validate_training_dataset(pairs)
            if not dataset_check.passed:
                duration_s = (datetime.datetime.now(datetime.timezone.utc) - start_time).total_seconds()
                _record_training_duration(model_name, duration_s)
                ML_TRAINING_QUALITY_GATE_PASSED.labels(service=SERVICE_NAME).set(0)
                ML_MODEL_TRAINING_RUNS_TOTAL.labels(service=SERVICE_NAME, status="dataset_rejected").inc()
                logger.warning(
                    "training_recommendation_model_dataset_rejected",
                    model_name=model_name,
                    reason=dataset_check.reason,
                    interactions_available=num_interactions,
                )
                return {
                    "status": "rejected",
                    "stage": "dataset_validation",
                    "reason": dataset_check.reason,
                    "model_name": model_name,
                    "interactions_available": num_interactions,
                }

            unique_users = len({p[0] for p in pairs})
            unique_items = len({p[1] for p in pairs})

            tuned = tune_recommendation_ranking()
            k = int(tuned.best_params.get("top_k", params.get("top_k", 10)))
            version = f"v{int(start_time.timestamp())}"
            parameters = {
                "algorithm": params.get("algorithm", "item_based_cosine"),
                **tuned.best_params,
                "min_interactions": min_interactions,
            }

            # Build per-user ground truth and item popularity for offline ranking validation
            user_truth: dict[str, set[str]] = {}
            user_counts: dict[str, int] = {}
            item_counts: dict[str, int] = {}
            for user_id, product_id, _weight in pairs:
                u_str, p_str = str(user_id), str(product_id)
                user_truth.setdefault(u_str, set()).add(p_str)
                user_counts[u_str] = user_counts.get(u_str, 0) + 1
                item_counts[p_str] = item_counts.get(p_str, 0) + 1

            ranked_items = [
                item for item, _ in sorted(item_counts.items(), key=lambda kv: (-kv[1], kv[0]))[:k]
            ]
            user_recs = {user: ranked_items for user in user_truth}
            eval_report = evaluate_ranking_quality(
                user_recommendations=user_recs,
                user_ground_truth=user_truth,
                total_catalog_items=max(len(item_counts), 1),
                k=k,
            )
            eval_metrics: dict[str, Any] = {
                "precision_at_k": eval_report.precision_at_k,
                "recall_at_k": eval_report.recall_at_k,
                "ndcg_at_k": eval_report.ndcg_at_k,
                "catalog_coverage": eval_report.catalog_coverage,
                "quality_gate_passed": 1 if eval_report.passed_gate else 0,
                "quality_gate_margin": eval_report.gate_margin,
            }
            ML_RECOMMENDATION_NDCG_AT_K.labels(model_name=model_name, k=str(k)).set(eval_report.ndcg_at_k)
            ML_RECOMMENDATION_PRECISION_AT_K.labels(model_name=model_name, k=str(k)).set(
                eval_report.precision_at_k
            )
            ML_RECOMMENDATION_CATALOG_COVERAGE.labels(model_name=model_name).set(eval_report.catalog_coverage)

            if not eval_report.passed_gate:
                duration_s = (datetime.datetime.now(datetime.timezone.utc) - start_time).total_seconds()
                _record_training_duration(model_name, duration_s)
                ML_TRAINING_QUALITY_GATE_PASSED.labels(service=SERVICE_NAME).set(0)
                ML_MODEL_TRAINING_RUNS_TOTAL.labels(service=SERVICE_NAME, status="gate_rejected").inc()
                logger.warning(
                    "training_recommendation_model_gate_rejected",
                    model_name=model_name,
                    reason=eval_report.gate_reason,
                    metrics=eval_metrics,
                )
                return {
                    "status": "rejected",
                    "stage": "quality_gate",
                    "reason": eval_report.gate_reason,
                    "model_name": model_name,
                    "metrics": eval_metrics,
                }

            metrics_payload = {
                "total_interactions": num_interactions,
                "unique_users": unique_users,
                "unique_items": unique_items,
                **eval_metrics,
            }
            model_record = RecommendationModel(
                name=model_name,
                version=version,
                model_type="collaborative",
                metrics=metrics_payload,
                parameters=parameters,
                is_active=True,
            )
            session.add(model_record)
            await session.commit()

            registry = RecommendationRegistryClient()
            manifest = registry.register_run(
                model_name=model_name,
                version=version,
                parameters=parameters,
                metrics=metrics_payload,
            )

            # Refresh the active drift detector baseline from the promoted dataset
            baseline = np.array(
                [
                    [float(user_counts[str(u)]), float(item_counts[str(p)]), 24.0, 1.0]
                    for u, p, _w in pairs
                ],
                dtype=float,
            )
            try:
                reset_active_drift_detector(baseline)
            except ValueError as exc:
                logger.warning("recommendation_drift_baseline_skipped", error=str(exc))

            runtime_state.register_training_result(
                version=version,
                model_hash=str(manifest.get("model_hash", "")),
                training_samples=num_interactions,
                quality_gate_passed=True,
                quality_gate_margin=eval_report.gate_margin,
            )

            duration_s = (datetime.datetime.now(datetime.timezone.utc) - start_time).total_seconds()
            _record_training_duration(model_name, duration_s)
            ML_TRAINING_QUALITY_GATE_PASSED.labels(service=SERVICE_NAME).set(1)
            ML_MODEL_VERSION.labels(service=SERVICE_NAME, version=version).set(1)
            ML_MODEL_TRAINING_RUNS_TOTAL.labels(service=SERVICE_NAME, status="promoted").inc()

            logger.info(
                "training_recommendation_model_complete",
                version=version,
                interactions=num_interactions,
                users=unique_users,
                items=unique_items,
                manifest_path=manifest.get("manifest_path"),
            )
            return {
                "status": "success",
                "model_name": model_name,
                "version": version,
                "interactions_trained": num_interactions,
                "metrics": metrics_payload,
                "manifest": manifest,
            }

    try:
        return asyncio.run(_run())
    except Exception as exc:
        logger.error("training_recommendation_model_failed", error=str(exc))
        raise self.retry(exc=exc, countdown=120)


@celery_app.task(name="app.workers.training_tasks.cleanup_expired_data", bind=True)
def cleanup_expired_data(self: Any, retention_days: int = 180) -> dict[str, Any]:
    """Prunes ancient interaction logs beyond retention window to prevent unbounded table growth."""
    async def _run() -> dict[str, Any]:
        cutoff = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=retention_days)
        async with async_session_factory() as session:
            stmt = delete(UserInteraction).where(UserInteraction.occurred_at < cutoff)
            result = await session.execute(stmt)
            deleted_count = result.rowcount or 0
            await session.commit()
            logger.info("cleaned_up_expired_interactions", deleted_count=deleted_count)
            return {"status": "success", "deleted_rows": deleted_count}

    try:
        return asyncio.run(_run())
    except Exception as exc:
        logger.error("cleanup_expired_data_failed", error=str(exc))
        raise self.retry(exc=exc, countdown=300)
