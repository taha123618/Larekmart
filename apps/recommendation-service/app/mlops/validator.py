from __future__ import annotations

import math
import os
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.mlops.params import get_recommendation_params

FEATURE_BOUNDS: dict[str, tuple[float, float]] = {
    "user_interaction_count": (0.0, 1_000_000.0),
    "product_popularity": (0.0, 1_000_000.0),
    "recency_hours": (0.0, 8760.0),
    "interaction_weight": (-10.0, 10.0),
}


@dataclass(frozen=True)
class ValidationResult:
    passed: bool
    reason: str
    margin: float = 0.0


def get_min_training_samples() -> int:
    raw = os.getenv("MIN_TRAINING_SAMPLES", "100")
    try:
        value = int(raw)
    except ValueError:
        return 100
    return value if value > 0 else 100


def _validate_feature_mapping(record: Mapping[str, Any], index: int) -> str | None:
    for name, (low, high) in FEATURE_BOUNDS.items():
        if name not in record:
            continue
        value = record[name]
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return f"Record {index} feature '{name}' must be numeric"
        numeric = float(value)
        if not math.isfinite(numeric):
            return f"Record {index} feature '{name}' contains NaN or Inf"
        if numeric < low or numeric > high:
            return f"Record {index} feature '{name}'={numeric} outside bounds [{low}, {high}]"
    return None


def validate_training_dataset(records: Any, min_samples: int | None = None) -> ValidationResult:
    """
    Validates interaction training rows before model fitting:
    minimum sample size, required user/product identifiers, numeric feature
    finiteness, and domain bounds. Raises nothing; returns a ValidationResult.
    """
    if records is None:
        return ValidationResult(passed=False, reason="Training dataset is None")

    try:
        rows = list(records)
    except TypeError:
        return ValidationResult(passed=False, reason="Training dataset must be an iterable of interaction rows")

    required = get_min_training_samples() if min_samples is None else int(min_samples)
    if len(rows) < required:
        return ValidationResult(
            passed=False,
            reason=f"Insufficient training samples: {len(rows)} < {required}",
            margin=float(len(rows) - required),
        )

    for index, row in enumerate(rows):
        if isinstance(row, Mapping):
            user_id = row.get("user_id", row.get("userId"))
            product_id = row.get("product_id", row.get("productId"))
        elif isinstance(row, (tuple, list)):
            if len(row) < 2:
                return ValidationResult(
                    passed=False, reason=f"Row {index} must contain (user_id, product_id)"
                )
            user_id, product_id = row[0], row[1]
        else:
            return ValidationResult(
                passed=False, reason=f"Row {index} has unsupported type {type(row).__name__}"
            )

        if user_id is None or str(user_id).strip() == "":
            return ValidationResult(passed=False, reason=f"Row {index} is missing user_id")
        if product_id is None or str(product_id).strip() == "":
            return ValidationResult(passed=False, reason=f"Row {index} is missing product_id")

        if isinstance(row, Mapping):
            error = _validate_feature_mapping(row, index)
            if error:
                return ValidationResult(passed=False, reason=error)

    return ValidationResult(passed=True, reason=f"Interaction dataset valid ({len(rows)} rows)")


def validate_inference_features(features: Mapping[str, Any]) -> ValidationResult:
    """Validates ranking inference feature payload against training bounds."""
    if not isinstance(features, Mapping):
        return ValidationResult(passed=False, reason="Inference features must be a mapping")

    missing = [name for name in FEATURE_BOUNDS if name not in features]
    if missing:
        return ValidationResult(
            passed=False, reason=f"Missing required inference features: {', '.join(missing)}"
        )

    for name, (low, high) in FEATURE_BOUNDS.items():
        value = features[name]
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return ValidationResult(passed=False, reason=f"Inference feature '{name}' must be numeric")
        numeric = float(value)
        if not math.isfinite(numeric):
            return ValidationResult(
                passed=False, reason=f"Inference feature '{name}' contains NaN or Inf"
            )
        if numeric < low or numeric > high:
            return ValidationResult(
                passed=False,
                reason=f"Inference feature '{name}'={numeric} outside bounds [{low}, {high}]",
            )

    return ValidationResult(passed=True, reason="Inference features valid")


def evaluate_recommendation_quality_gate(
    ndcg_at_k: float,
    precision_at_k: float,
    catalog_coverage: float,
    min_ndcg: float | None = None,
    min_precision: float | None = None,
    min_coverage: float | None = None,
) -> ValidationResult:
    """
    Offline ranking quality gate. Defaults come from params.yaml:
    NDCG@K >= 0.30, Precision@K >= 0.15, Catalog Coverage >= 0.10.
    """
    params = get_recommendation_params()
    resolved_min_ndcg = float(params.get("min_ndcg_at_k", 0.30)) if min_ndcg is None else float(min_ndcg)
    resolved_min_precision = (
        float(params.get("min_precision_at_k", 0.15)) if min_precision is None else float(min_precision)
    )
    resolved_min_coverage = (
        float(params.get("min_catalog_coverage", 0.10))
        if min_coverage is None
        else float(min_coverage)
    )

    margins = {
        "ndcg": ndcg_at_k - resolved_min_ndcg,
        "precision": precision_at_k - resolved_min_precision,
        "coverage": catalog_coverage - resolved_min_coverage,
    }
    worst = min(margins.values())
    failures = [name for name, value in margins.items() if value < 0]

    if failures:
        return ValidationResult(
            passed=False,
            reason=(
                "Recommendation quality gate failed: "
                + ", ".join(
                    f"{name} {actual:.4f} < {threshold:.2f}"
                    for name, actual, threshold in (
                        ("ndcg", ndcg_at_k, resolved_min_ndcg),
                        ("precision", precision_at_k, resolved_min_precision),
                        ("coverage", catalog_coverage, resolved_min_coverage),
                    )
                    if name in failures
                )
            ),
            margin=round(worst, 4),
        )

    return ValidationResult(
        passed=True,
        reason=(
            f"Recommendation quality gate passed (NDCG@K={ndcg_at_k} >= {resolved_min_ndcg}, "
            f"Precision@K={precision_at_k} >= {resolved_min_precision}, "
            f"Coverage={catalog_coverage} >= {resolved_min_coverage})"
        ),
        margin=round(worst, 4),
    )
