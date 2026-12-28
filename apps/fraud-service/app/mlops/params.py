from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path
from typing import Any

try:  # PyYAML ships with uvicorn[standard]; fall back to defaults when unavailable.
    import yaml
except ImportError:  # pragma: no cover - defensive fallback
    yaml = None  # type: ignore[assignment]


DEFAULT_FRAUD_PARAMS: dict[str, Any] = {
    "model_name": "isolation_forest_v1",
    "algorithm": "IsolationForest",
    "n_estimators": 50,
    "contamination": 0.05,
    "random_state": 42,
    "min_separation_margin": 0.02,
    "n_estimators_grid": [50, 100],
    "contamination_grid": [0.03, 0.05, 0.08],
    "drift_psi_warning": 0.10,
    "drift_psi_critical": 0.25,
}


def resolve_params_path() -> Path:
    override = os.getenv("ML_PARAMS_PATH")
    if override:
        return Path(override)
    # apps/fraud-service/app/mlops/params.py -> repo root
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


def get_fraud_params() -> dict[str, Any]:
    """Returns fraud hyperparameters merged with params.yaml (versioned via DVC)."""
    path = resolve_params_path()
    try:
        mtime = path.stat().st_mtime_ns if path.exists() else 0
    except OSError:
        mtime = 0
    loaded = _load_yaml_cached(str(path), mtime)
    section = loaded.get("fraud")
    merged = dict(DEFAULT_FRAUD_PARAMS)
    if isinstance(section, dict):
        merged.update(section)
    return merged
