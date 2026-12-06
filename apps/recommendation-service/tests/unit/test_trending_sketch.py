"""Unit tests for TrendingTopKSketch in recommendation-service."""

from app.services.trending_sketch import TrendingTopKSketch


def test_trending_top_k_sketch_surfaces_viral_products() -> None:
    sketch = TrendingTopKSketch(k=3, epsilon=0.002, delta=0.01)

    sketch.record("prod_viral_1", 120)
    sketch.record("prod_viral_2", 95)
    sketch.record("prod_viral_3", 80)
    for i in range(100):
        sketch.record(f"prod_tail_{i}", 1)

    top = sketch.top_k()
    top_ids = [pid for pid, _ in top]
    assert top_ids == ["prod_viral_1", "prod_viral_2", "prod_viral_3"]
    assert top[0][1] >= 120
