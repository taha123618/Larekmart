from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

from app.mlops.evaluator import evaluate_ranking_quality
from app.mlops.params import get_recommendation_params


@dataclass(frozen=True)
class TuningResult:
    best_params: dict[str, Any]
    best_ndcg: float
    trials_evaluated: int


def _evaluate_candidate(
    top_k: int,
    popularity_weight: float,
    random_state: int,
) -> float:
    """
    Deterministic synthetic ranking benchmark: each user has a latent relevance
    vector; popularity blending perturbs the ranking. Returns NDCG@top_k.
    """
    rng = np.random.default_rng(random_state)
    num_users = 20
    catalog_size = 60
    catalog = [f"p{idx}" for idx in range(catalog_size)]

    relevance = rng.random((num_users, catalog_size))
    popularity = rng.random(catalog_size) * 0.5

    user_recommendations: dict[str, list[str]] = {}
    user_ground_truth: dict[str, set[str]] = {}
    for user_idx in range(num_users):
        blended = relevance[user_idx] + popularity_weight * popularity
        ranked = np.argsort(-blended)
        user_recommendations[f"u{user_idx}"] = [catalog[i] for i in ranked[:top_k]]
        ideal = np.argsort(-relevance[user_idx])[:3]
        user_ground_truth[f"u{user_idx}"] = {catalog[i] for i in ideal}

    report = evaluate_ranking_quality(
        user_recommendations=user_recommendations,
        user_ground_truth=user_ground_truth,
        total_catalog_items=catalog_size,
        k=top_k,
        min_ndcg=0.0,
        min_precision=0.0,
        min_coverage=0.0,
    )
    return report.ndcg_at_k


def tune_recommendation_ranking(
    top_k_grid: tuple[int, ...] | None = None,
    popularity_weight_grid: tuple[float, ...] | None = None,
    random_state: int | None = None,
) -> TuningResult:
    """
    Deterministic grid search over recommendation ranking hyperparameters,
    selecting the configuration that maximizes offline NDCG@K. Grids default
    to the versioned values in infrastructure/mlops/params.yaml.
    """
    params = get_recommendation_params()
    resolved_top_k = tuple(int(v) for v in (top_k_grid or params.get("top_k_grid", [5, 10, 20])))
    resolved_popularity = tuple(
        float(v) for v in (popularity_weight_grid or params.get("popularity_weight_grid", [0.0, 0.1, 0.25]))
    )
    resolved_seed = int(random_state if random_state is not None else params.get("random_state", 42))

    best_top_k = resolved_top_k[0]
    best_popularity = resolved_popularity[0]
    best_ndcg = float("-inf")
    trials = 0

    for top_k in resolved_top_k:
        for weight in resolved_popularity:
            trials += 1
            ndcg = _evaluate_candidate(top_k, weight, resolved_seed)
            if ndcg > best_ndcg:
                best_ndcg = ndcg
                best_top_k = top_k
                best_popularity = weight

    return TuningResult(
        best_params={
            "top_k": best_top_k,
            "popularity_weight": best_popularity,
            "min_interactions": int(params.get("min_interactions", 1)),
            "random_state": resolved_seed,
        },
        best_ndcg=round(best_ndcg, 4) if best_ndcg != float("-inf") else 0.0,
        trials_evaluated=trials,
    )
