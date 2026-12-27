import math

import numpy as np

from app.mlops.drift_detector import (
    FeatureDriftDetector,
    compute_psi,
    get_active_drift_detector,
    reset_active_drift_detector,
)


def test_compute_psi_is_zero_for_identical_distributions():
    data = np.linspace(0.0, 1.0, 500)
    assert math.isclose(compute_psi(data, data, bins=10), 0.0, abs_tol=1e-6)


def test_compute_psi_grows_with_shift():
    rng = np.random.default_rng(42)
    expected = rng.normal(0.0, 1.0, 1000)
    small_shift = rng.normal(0.2, 1.0, 1000)
    large_shift = rng.normal(3.0, 1.0, 1000)
    psi_small = compute_psi(expected, small_shift, bins=10)
    psi_large = compute_psi(expected, large_shift, bins=10)
    assert psi_small < psi_large
    assert psi_large > 0.25


def test_compute_psi_returns_zero_for_invalid_inputs():
    assert compute_psi([], [], bins=10) == 0.0
    assert compute_psi([1.0, 2.0], [np.nan, 1.0], bins=10) == 0.0


def _baseline() -> np.ndarray:
    rng = np.random.default_rng(7)
    return np.column_stack(
        [
            rng.uniform(0, 100, 300),
            rng.uniform(0, 50, 300),
            rng.uniform(0, 100, 300),
            rng.uniform(-1, 1, 300),
        ]
    )


def test_detector_reports_stable_for_matching_distribution():
    detector = FeatureDriftDetector(baseline_data=_baseline(), window_size=500)
    rng = np.random.default_rng(8)
    for _ in range(300):
        detector.record_sample(
            [rng.uniform(0, 100), rng.uniform(0, 50), rng.uniform(0, 100), rng.uniform(-1, 1)]
        )
    reports = detector.compute_drift()
    assert len(reports) == 4
    assert all(report.status != "HIGH_DRIFT" for report in reports)
    assert all(report.psi < 0.25 for report in reports)


def test_detector_flags_high_drift_for_shifted_features():
    detector = FeatureDriftDetector(baseline_data=_baseline(), window_size=500)
    for _ in range(300):
        detector.record_sample([100_000.0, 100_000.0, 9_000.0, 10.0])
    reports = detector.compute_drift()
    assert all(report.status == "HIGH_DRIFT" for report in reports)
    assert all(report.psi >= 0.25 for report in reports)


def test_detector_returns_zero_reports_without_baseline_or_samples():
    no_baseline = FeatureDriftDetector()
    no_baseline.record_sample([1.0, 2.0, 3.0, 4.0])
    assert all(report.psi == 0.0 for report in no_baseline.compute_drift())

    with_baseline = FeatureDriftDetector(baseline_data=_baseline())
    with_baseline.record_sample([1.0, 2.0, 3.0, 4.0])
    assert all(report.psi == 0.0 for report in with_baseline.compute_drift())


def test_detector_rejects_wrong_baseline_shape():
    try:
        FeatureDriftDetector(baseline_data=np.array([[1.0, 2.0]]))
    except ValueError as exc:
        assert "features" in str(exc)
    else:
        raise AssertionError("Expected ValueError for wrong baseline shape")


def test_detector_ignores_non_finite_samples():
    detector = FeatureDriftDetector(baseline_data=_baseline())
    detector.record_sample([float("nan"), 1.0, 2.0, 3.0])
    for _ in range(20):
        detector.record_sample([1.0, 2.0, 3.0, 4.0])
    assert len(detector.compute_drift()) == 4


def test_active_detector_singleton_reset():
    first = get_active_drift_detector()
    assert get_active_drift_detector() is first
    reset_active_drift_detector(baseline_data=_baseline())
    second = get_active_drift_detector()
    assert second is not first
    reset_active_drift_detector()
