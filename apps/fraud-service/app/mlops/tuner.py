from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
from app.mlops.params import get_fraud_params
from app.mlops.validator import evaluate_model_quality_gate
from sklearn.ensemble import IsolationForest


@dataclass(frozen=True)
class TuningResult:
    best_params: dict[str, Any]
    best_margin: float
    trials_evaluated: int


def tune_isolation_forest(
    training_data: np.ndarray,
    n_estimators_grid: tuple[int, ...] | None = None,
    contamination_grid: tuple[float, ...] | None = None,
    random_state: int | None = None,
) -> TuningResult:
    """
    Performs deterministic grid search over IsolationForest hyperparameters,
    selecting the configuration that maximizes the benign-vs-adversarial separation margin.
    Grid defaults are read from infrastructure/mlops/params.yaml.
    """
    params = get_fraud_params()
    resolved_estimators = n_estimators_grid or tuple(
        int(v) for v in params.get("n_estimators_grid", [50, 100])
    )
    resolved_contamination = contamination_grid or tuple(
        float(v) for v in params.get("contamination_grid", [0.03, 0.05, 0.08])
    )
    resolved_random_state = int(
        random_state if random_state is not None else params.get("random_state", 42)
    )
    min_margin = float(params.get("min_separation_margin", 0.02))

    best_params: dict[str, Any] = {
        "n_estimators": resolved_estimators[0],
        "contamination": resolved_contamination[0],
        "random_state": resolved_random_state,
    }
    best_margin = float("-inf")
    trials = 0

    for n_est in resolved_estimators:
        for contam in resolved_contamination:
            trials += 1
            candidate = IsolationForest(
                n_estimators=n_est,
                contamination=contam,
                random_state=resolved_random_state,
            )
            candidate.fit(training_data)
            gate = evaluate_model_quality_gate(
                candidate, training_data, min_separation_margin=min_margin
            )
            if gate.separation_margin > best_margin:
                best_margin = gate.separation_margin
                best_params = {
                    "n_estimators": n_est,
                    "contamination": contam,
                    "random_state": resolved_random_state,
                }

    return TuningResult(
        best_params=best_params,
        best_margin=round(best_margin, 4),
        trials_evaluated=trials,
    )
