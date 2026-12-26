from __future__ import annotations

import os
from dataclasses import dataclass

import numpy as np
from sklearn.ensemble import IsolationForest

from app.mlops.params import get_fraud_params


@dataclass(frozen=True)
class ValidationResult:
    passed: bool
    reason: str
    separation_margin: float = 0.0


def get_min_training_samples() -> int:
    raw = os.getenv("MIN_TRAINING_SAMPLES", "100")
    try:
        value = int(raw)
    except ValueError:
        return 100
    return value if value > 0 else 100


def validate_training_dataset(data: np.ndarray, min_samples: int | None = None) -> ValidationResult:
    """Validates feature matrix schema, finiteness, domain bounds, and sample size before training."""
    if not isinstance(data, np.ndarray) or data.ndim != 2 or data.shape[1] != 4:
        shape = getattr(data, "shape", None)
        return ValidationResult(
            passed=False, reason=f"Expected 2D matrix with 4 features, got shape {shape}"
        )
    required = get_min_training_samples() if min_samples is None else int(min_samples)
    if data.shape[0] < required:
        return ValidationResult(
            passed=False, reason=f"Insufficient training samples: {data.shape[0]} < {required}"
        )
    if not np.all(np.isfinite(data)):
        return ValidationResult(passed=False, reason="Training dataset contains NaN or Inf values")
    if np.any(data[:, 0] < 0) or np.any(data[:, 1] < 0) or np.any(data[:, 2] < 0):
        return ValidationResult(
            passed=False, reason="Negative values found in amount, velocity, or failed_attempts"
        )
    if np.any((data[:, 3] < 0) | (data[:, 3] > 24)):
        return ValidationResult(passed=False, reason="Hour of day must be within [0, 24]")
    return ValidationResult(passed=True, reason="Dataset schema and bounds valid")


def validate_inference_features(feature_vector: np.ndarray) -> ValidationResult:
    """Validates a single [amount, velocity, failed_attempts, hour] inference vector."""
    vector = np.asarray(feature_vector, dtype=float).reshape(-1)
    if vector.shape[0] != 4:
        return ValidationResult(
            passed=False, reason=f"Expected 4 inference features, got {vector.shape[0]}"
        )
    if not np.all(np.isfinite(vector)):
        return ValidationResult(passed=False, reason="Inference features contain NaN or Inf values")
    if vector[0] < 0 or vector[1] < 0 or vector[2] < 0:
        return ValidationResult(
            passed=False, reason="Inference amount, velocity, or failed_attempts must be >= 0"
        )
    if vector[3] < 0 or vector[3] > 24:
        return ValidationResult(passed=False, reason="Inference hour must be within [0, 24]")
    return ValidationResult(passed=True, reason="Inference feature vector valid")


def evaluate_model_quality_gate(
    model: IsolationForest,
    benign_data: np.ndarray,
    min_separation_margin: float | None = None,
) -> ValidationResult:
    """
    Model Quality Gate: Verifies that the trained IsolationForest clearly separates
    benign baseline traffic from canonical adversarial fraud outliers.
    Default threshold is read from infrastructure/mlops/params.yaml.
    """
    threshold = (
        float(get_fraud_params().get("min_separation_margin", 0.02))
        if min_separation_margin is None
        else float(min_separation_margin)
    )
    adversarial_probe = np.array([
        [10_000_000.0, 50.0, 20.0, 3.0],
        [5_000_000.0, 35.0, 12.0, 2.0],
    ])
    benign_scores = model.score_samples(benign_data)
    adversarial_scores = model.score_samples(adversarial_probe)
    margin = float(np.mean(benign_scores) - np.mean(adversarial_scores))

    if margin < threshold:
        return ValidationResult(
            passed=False,
            reason=f"Model failed quality gate: separation margin {margin:.4f} < {threshold}",
            separation_margin=margin,
        )
    return ValidationResult(
        passed=True,
        reason="Model passed anomaly separation quality gate",
        separation_margin=round(margin, 4),
    )
