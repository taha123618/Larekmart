import json
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends

from app.core.security import require_admin_or_internal
from app.mlops.drift_detector import get_active_drift_detector
from app.mlops.registry import RecommendationRegistryClient
from app.mlops.runtime import runtime_state
from app.observability.metrics import ML_FEATURE_DRIFT_PSI

router = APIRouter(prefix="/api/v1/recommendations/mlops", tags=["MLOps"])


@router.get("/status", dependencies=[Depends(require_admin_or_internal)])
async def get_mlops_status() -> dict[str, Any]:
    """
    Returns live MLOps health: active model version & SHA-256 hash, quality gate
    status, per-feature PSI drift, inference latency p99, and registry manifests.
    Requires an admin JWT or the internal service secret.
    """
    service = "recommendation-service"
    client = RecommendationRegistryClient()
    manifests: list[dict[str, Any]] = []
    if client.artifact_dir.exists():
        for path in sorted(client.artifact_dir.glob("*.manifest.json"), reverse=True)[:5]:
            try:
                manifests.append(json.loads(path.read_text()))
            except (OSError, ValueError):
                continue

    latest = manifests[0] if manifests else None
    latest_metrics = latest.get("metrics", {}) if isinstance(latest, dict) else {}

    drift_reports = get_active_drift_detector().compute_drift()
    drift_psi: dict[str, float] = {}
    for report in drift_reports:
        drift_psi[report.feature_name] = report.psi
        ML_FEATURE_DRIFT_PSI.labels(service=service, feature=report.feature_name).set(report.psi)

    if runtime_state.is_model_loaded:
        model_version = runtime_state.model_version
        model_hash = runtime_state.model_hash
        is_model_loaded = True
        training_samples = runtime_state.training_samples
        quality_gate_passed = runtime_state.quality_gate_passed
        quality_gate_margin = runtime_state.quality_gate_margin
    else:
        model_version = str(latest.get("version", runtime_state.model_version)) if latest else runtime_state.model_version
        model_hash = str(latest.get("model_hash", "")) if latest else ""
        is_model_loaded = bool(latest)
        training_samples = int(
            latest_metrics.get("total_interactions", runtime_state.training_samples) or 0
        )
        quality_gate_passed = bool(
            latest_metrics.get("quality_gate_passed", runtime_state.quality_gate_passed)
        )
        quality_gate_margin = float(
            latest_metrics.get("quality_gate_margin", runtime_state.quality_gate_margin) or 0.0
        )

    return {
        "service": service,
        "model_version": model_version,
        "model_hash": model_hash,
        "is_model_loaded": is_model_loaded,
        "training_samples": training_samples,
        "quality_gate_passed": quality_gate_passed,
        "quality_gate_margin": round(quality_gate_margin, 4),
        "drift_psi": drift_psi,
        "inference_latency_p99_ms": runtime_state.latency_p99_ms(),
        "total_predictions": runtime_state.total_predictions,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "mlflowTrackingEnabled": bool(client.mlflow_uri),
        "artifactDir": str(client.artifact_dir),
        "latestManifest": latest,
        "recentRunsCount": len(manifests),
    }
