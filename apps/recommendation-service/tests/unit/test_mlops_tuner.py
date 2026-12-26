from app.mlops.tuner import tune_recommendation_ranking


def test_tuner_evaluates_full_grid_deterministically():
    first = tune_recommendation_ranking()
    second = tune_recommendation_ranking()
    assert first == second
    assert first.trials_evaluated == 3 * 3
    assert first.best_params["top_k"] in (5, 10, 20)
    assert first.best_params["popularity_weight"] in (0.0, 0.1, 0.25)
    assert first.best_params["random_state"] == 42
    assert 0.0 <= first.best_ndcg <= 1.0


def test_tuner_accepts_explicit_grids():
    result = tune_recommendation_ranking(top_k_grid=(3,), popularity_weight_grid=(0.0, 0.5))
    assert result.trials_evaluated == 2
    assert result.best_params["top_k"] == 3
    assert result.best_params["popularity_weight"] in (0.0, 0.5)


def test_tuner_prefers_pure_relevance_over_popularity_noise():
    result = tune_recommendation_ranking(
        top_k_grid=(5, 10), popularity_weight_grid=(0.0, 5.0), random_state=11
    )
    assert result.best_params["popularity_weight"] == 0.0
