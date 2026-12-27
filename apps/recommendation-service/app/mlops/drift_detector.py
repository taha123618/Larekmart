from __future__ import annotations

import math
import os
from collections import deque
from dataclasses import dataclass

import numpy as np

from app.mlops.validator import FEATURE_BOUNDS

FEATURE_NAMES = tuple(FEATURE_BOUNDS.keys())


@dataclass(frozen=True)
class FeatureDriftReport:
    feature_name: str
    psi: float
    status: str  # "OK" | "MODERATE_DRIFT" | "HIGH_DRIFT"
    baseline_mean: float
    current_mean: float


def _read_threshold(env_name: str, default: float) -> float:
    raw = os.getenv(env_name)
    if raw is None:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    return value if math.isfinite(value) and value > 0 else default


def compute_psi(expected: np.ndarray, actual: np.ndarray, bins: int = 10) -> float:
    """Population Stability Index between a baseline and observed feature sample."""
    expected_arr = np.asarray(expected, dtype=float).reshape(-1)
    actual_arr = np.asarray(actual, dtype=float).reshape(-1)
    if expected_arr.size == 0 or actual_arr.size == 0:
        return 0.0
    if not (np.all(np.isfinite(expected_arr)) and np.all(np.isfinite(actual_arr))):
        return 0.0

    quantiles = np.linspace(0, 100, bins + 1)
    edges = np.unique(np.percentile(expected_arr, quantiles))
    if edges.size < 2:
        edges = np.array([float(expected_arr.min()) - 0.5, float(expected_arr.max()) + 0.5])
    edges[0] = -np.inf
    edges[-1] = np.inf

    expected_counts, _ = np.histogram(expected_arr, bins=edges)
    actual_counts, _ = np.histogram(actual_arr, bins=edges)
    expected_props = np.clip(expected_counts / max(expected_arr.size, 1), 1e-4, 1.0)
    actual_props = np.clip(actual_counts / max(actual_arr.size, 1), 1e-4, 1.0)
    psi = float(np.sum((actual_props - expected_props) * np.log(actual_props / expected_props)))
    if not math.isfinite(psi):
        return 0.0
    return psi


class FeatureDriftDetector:
    """
    Tracks Population Stability Index (PSI) for recommendation ranking features
    against the active model's baseline training distribution.
    """

    def __init__(
        self,
        baseline_data: np.ndarray | None = None,
        window_size: int = 1000,
        num_bins: int = 10,
        warning_threshold: float | None = None,
        critical_threshold: float | None = None,
    ) -> None:
        self._window_size = window_size
        self._num_bins = num_bins
        self._warning_threshold = (
            warning_threshold
            if warning_threshold is not None
            else _read_threshold("PSI_DRIFT_THRESHOLD_WARNING", 0.10)
        )
        self._critical_threshold = (
            critical_threshold
            if critical_threshold is not None
            else _read_threshold("PSI_DRIFT_THRESHOLD_CRITICAL", 0.25)
        )
        if self._critical_threshold < self._warning_threshold:
            self._critical_threshold = self._warning_threshold
        self._window: deque[np.ndarray] = deque(maxlen=window_size)
        self._baseline: np.ndarray | None = None
        self._baseline_means: list[float] = [0.0 for _ in FEATURE_NAMES]
        if baseline_data is not None:
            self.fit_baseline(baseline_data)

    def fit_baseline(self, baseline_data: np.ndarray) -> None:
        arr = np.asarray(baseline_data, dtype=float)
        if arr.ndim == 1:
            arr = arr.reshape(-1, 1)
        if arr.size == 0 or arr.shape[0] == 0:
            self._baseline = None
            self._baseline_means = [0.0 for _ in FEATURE_NAMES]
            return
        if arr.ndim != 2 or arr.shape[1] != len(FEATURE_NAMES):
            raise ValueError(
                f"Baseline must be a 2D matrix with {len(FEATURE_NAMES)} features, got shape {arr.shape}"
            )
        self._baseline = arr.copy()
        self._baseline_means = [float(np.mean(arr[:, idx])) for idx in range(len(FEATURE_NAMES))]

    def record_sample(self, feature_vector: np.ndarray) -> None:
        vec = np.asarray(feature_vector, dtype=float).reshape(-1)
        if vec.shape[0] == len(FEATURE_NAMES) and np.all(np.isfinite(vec)):
            self._window.append(vec)

    def compute_drift(self) -> list[FeatureDriftReport]:
        if self._baseline is None or len(self._window) < 10:
            return [
                FeatureDriftReport(
                    feature_name=name,
                    psi=0.0,
                    status="OK",
                    baseline_mean=round(self._baseline_means[idx], 4),
                    current_mean=round(self._baseline_means[idx], 4),
                )
                for idx, name in enumerate(FEATURE_NAMES)
            ]

        current = np.vstack(list(self._window))
        reports: list[FeatureDriftReport] = []
        for idx, name in enumerate(FEATURE_NAMES):
            psi = compute_psi(self._baseline[:, idx], current[:, idx], bins=self._num_bins)
            if psi >= self._critical_threshold:
                status = "HIGH_DRIFT"
            elif psi >= self._warning_threshold:
                status = "MODERATE_DRIFT"
            else:
                status = "OK"
            reports.append(
                FeatureDriftReport(
                    feature_name=name,
                    psi=round(psi, 4),
                    status=status,
                    baseline_mean=round(self._baseline_means[idx], 4),
                    current_mean=round(float(np.mean(current[:, idx])), 4),
                )
            )
        return reports


def _default_baseline() -> np.ndarray:
    rng = np.random.default_rng(42)
    n = 200
    return np.column_stack(
        [
            np.clip(rng.normal(12.0, 3.0, n), 1.0, 50.0),  # user_interaction_count
            np.clip(rng.normal(60.0, 15.0, n), 1.0, 500.0),  # product_popularity
            np.clip(rng.normal(48.0, 12.0, n), 0.0, 168.0),  # recency_hours
            np.clip(rng.normal(5.0, 1.5, n), -10.0, 10.0),  # interaction_weight
        ]
    )


_active_detector: FeatureDriftDetector | None = None


def get_active_drift_detector() -> FeatureDriftDetector:
    """Process-wide drift detector baseline used by the /mlops/status endpoint."""
    global _active_detector
    if _active_detector is None:
        _active_detector = FeatureDriftDetector(_default_baseline())
    return _active_detector


def reset_active_drift_detector(baseline_data: np.ndarray | None = None) -> FeatureDriftDetector:
    """Rebuilds the process-wide detector (called after a model is promoted)."""
    global _active_detector
    _active_detector = FeatureDriftDetector(
        _default_baseline() if baseline_data is None else baseline_data
    )
    return _active_detector
