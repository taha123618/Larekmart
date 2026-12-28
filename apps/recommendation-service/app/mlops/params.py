from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path
from typing import Any

try:  # PyYAML ships with uvicorn[standard]; fall back to defaults when unavailable.
    import yaml
except ImportError:  # pragma: no cover - defensive fallback
    yaml = None  # type: ignore[assignment]


DEFAULT_RECOMMENDATION_PARAMS: dict[str, Any] = {
    "model_name": "collaborative_item_knn",
    "algorithm": "item_based_cosine",
    "min_interactions": 1,
    "top_k": 10,
    "min_ndcg_at_k": 0.30,
    "min_precision_at_k": 0.15,
    "min_catalog_coverage": 0.10,
    "retention_days": 180,
    "top_k_grid": [5, 10, 20],
    "popularity_weight_grid": [0.0, 0.1, 0.25],
    "random_state": 42,
}


def resolve_params_path() -> Path:
    override = os.getenv("ML_PARAMS_PATH")
    if override:
        return Path(override)
    # apps/recommendation-service/app/mlops/params.py -> repo root
    return Path(__file__).resolve().parents[4] / "infrastructure" / "mlops" / "params.yaml"


@lru_cache(maxsize=8)
def _load_yaml_cached(path_str: str, mtime_ns: int) -> dict[str, Any]:
    path = Path(path_str)
    if yaml is None or not path.exists():
        return {}
    try:
        loaded = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return loaded if isinstance(loaded, dict) else {}


def get_recommendation_params() -> dict[str, Any]:
    """Returns recommendation hyperparameters merged with params.yaml (versioned via DVC)."""
    path = resolve_params_path()
    try:
        mtime = path.stat().st_mtime_ns if path.exists() else 0
    except OSError:
        mtime = 0
    loaded = _load_yaml_cached(str(path), mtime)
    section = loaded.get("recommendation")
    merged = dict(DEFAULT_RECOMMENDATION_PARAMS)
    if isinstance(section, dict):
        merged.update(section)
    return merged
