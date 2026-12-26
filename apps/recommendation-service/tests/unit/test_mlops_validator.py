import math

from app.mlops.params import get_recommendation_params
from app.mlops.validator import (
    FEATURE_BOUNDS,
    ValidationResult,
    evaluate_recommendation_quality_gate,
    get_min_training_samples,
    validate_inference_features,
    validate_training_dataset,
)


def _valid_rows(count: int = 100) -> list[dict]:
    return [
        {
            "user_id": f"user-{i}",
            "product_id": f"product-{i}",
            "user_interaction_count": float(i % 20),
            "product_popularity": float(i % 50),
            "recency_hours": float(i % 200),
            "interaction_weight": 1.0,
        }
        for i in range(count)
    ]


def test_recommendation_params_come_from_params_yaml():
    params = get_recommendation_params()
    assert params["min_ndcg_at_k"] == 0.30
    assert params["min_precision_at_k"] == 0.15
    assert params["min_catalog_coverage"] == 0.10
    assert params["top_k_grid"]
    assert params["popularity_weight_grid"]


def test_min_training_samples_defaults_to_100(monkeypatch):
    monkeypatch.delenv("MIN_TRAINING_SAMPLES", raising=False)
    assert get_min_training_samples() == 100
    monkeypatch.setenv("MIN_TRAINING_SAMPLES", "not-a-number")
    assert get_min_training_samples() == 100
    monkeypatch.setenv("MIN_TRAINING_SAMPLES", "0")
    assert get_min_training_samples() == 100


def test_validate_training_dataset_rejects_insufficient_samples():
    result = validate_training_dataset(_valid_rows(40))
    assert result.passed is False
    assert "Insufficient training samples" in result.reason


def test_validate_training_dataset_rejects_none_and_non_iterable():
    assert validate_training_dataset(None).passed is False
    assert validate_training_dataset(42).passed is False


def test_validate_training_dataset_rejects_missing_ids():
    rows = _valid_rows(100)
    rows[5]["user_id"] = "   "
    result = validate_training_dataset(rows)
    assert result.passed is False
    assert "missing user_id" in result.reason

    rows = _valid_rows(100)
    rows[7]["product_id"] = None
    result = validate_training_dataset(rows)
    assert result.passed is False
    assert "missing product_id" in result.reason


def test_validate_training_dataset_rejects_nan_and_out_of_bounds():
    rows = _valid_rows(100)
    rows[3]["user_interaction_count"] = math.nan
    assert validate_training_dataset(rows).passed is False

    rows = _valid_rows(100)
    rows[3]["recency_hours"] = 100_000.0
    result = validate_training_dataset(rows)
    assert result.passed is False
    assert "outside bounds" in result.reason

    rows = _valid_rows(100)
    rows[3]["interaction_weight"] = "heavy"
    result = validate_training_dataset(rows)
    assert result.passed is False
    assert "must be numeric" in result.reason


def test_validate_training_dataset_accepts_tuples_and_mappings():
    tuples = [(f"u{i}", f"p{i}") for i in range(100)]
    assert validate_training_dataset(tuples).passed is True

    bad_tuple = tuples[:99] + [("u-only",)]
    result = validate_training_dataset(bad_tuple)
    assert result.passed is False
    assert "user_id, product_id" in result.reason

    result = validate_training_dataset(["not-a-row"] * 100)
    assert result.passed is False
    assert "unsupported type" in result.reason


def test_validate_training_dataset_respects_min_samples_override():
    assert validate_training_dataset(_valid_rows(10), min_samples=10).passed is True
    assert validate_training_dataset(_valid_rows(10), min_samples=11).passed is False


def test_validate_inference_features():
    valid = {name: low for name, (low, _) in FEATURE_BOUNDS.items()}
    assert validate_inference_features(valid).passed is True

    assert validate_inference_features("not-a-mapping").passed is False

    missing = dict(valid)
    del missing["recency_hours"]
    missing_result = validate_inference_features(missing)
    assert missing_result.passed is False
    assert "Missing required inference features" in missing_result.reason

    nan_features = dict(valid)
    nan_features["product_popularity"] = math.inf
    assert validate_inference_features(nan_features).passed is False

    out_of_bounds = dict(valid)
    out_of_bounds["interaction_weight"] = 999.0
    assert validate_inference_features(out_of_bounds).passed is False

    boolean_feature = dict(valid)
    boolean_feature["product_popularity"] = True
    assert validate_inference_features(boolean_feature).passed is False


def test_quality_gate_passes_with_default_params():
    result = evaluate_recommendation_quality_gate(
        ndcg_at_k=0.40, precision_at_k=0.25, catalog_coverage=0.20
    )
    assert isinstance(result, ValidationResult)
    assert result.passed is True
    assert result.margin > 0


def test_quality_gate_rejects_each_violated_metric():
    ndcg_fail = evaluate_recommendation_quality_gate(
        ndcg_at_k=0.20, precision_at_k=0.25, catalog_coverage=0.20
    )
    assert ndcg_fail.passed is False
    assert "ndcg" in ndcg_fail.reason

    precision_fail = evaluate_recommendation_quality_gate(
        ndcg_at_k=0.40, precision_at_k=0.10, catalog_coverage=0.20
    )
    assert precision_fail.passed is False
    assert "precision" in precision_fail.reason

    coverage_fail = evaluate_recommendation_quality_gate(
        ndcg_at_k=0.40, precision_at_k=0.25, catalog_coverage=0.05
    )
    assert coverage_fail.passed is False
    assert "coverage" in coverage_fail.reason
    assert coverage_fail.margin < 0
