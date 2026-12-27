from __future__ import annotations

import math
import os
from collections import deque
from dataclasses import dataclass

import numpy as np

from app.mlops.params import get_fraud_params

FEATURE_NAMES = ["amount", "velocity", "failed_attempts", "hour"]


@dataclass(frozen=True)
class FeatureDriftReport:
    feature_name: str
    psi: float
    status: str  # "OK" | "MODERATE_DRIFT" | "HIGH_DRIFT"
    baseline_mean: float
    current_mean: float


def compute_psi(expected: np.ndarray, actual: np.ndarray, bins: int = 10) -> float:
    """
    Population Stability Index between an expected (baseline) and actual
    (current) 1D distribution using quantile bins from the expected data.
    Returns 0.0 for empty or non-finite inputs.
    """
    expected_arr = np.asarray(expected, dtype=float).reshape(-1)
    actual_arr = np.asarray(actual, dtype=float).reshape(-1)
    if expected_arr.size == 0 or actual_arr.size == 0:
        return 0.0
    expected_arr = expected_arr[np.isfinite(expected_arr)]
    actual_arr = actual_arr[np.isfinite(actual_arr)]
    if expected_arr.size == 0 or actual_arr.size == 0:
        return 0.0

    edges = np.percentile(expected_arr, np.linspace(0, 100, bins + 1))
    edges = np.unique(edges)
    if edges.size < 2:
        edges = np.array([float(expected_arr.min()) - 0.5, float(expected_arr.max()) + 0.5])
    edges[0] = -np.inf
    edges[-1] = np.inf

    expected_counts, _ = np.histogram(expected_arr, bins=edges)
    actual_counts, _ = np.histogram(actual_arr, bins=edges)
    expected_props = np.clip(expected_counts / max(len(expected_arr), 1), 1e-4, 1.0)
    actual_props = np.clip(actual_counts / max(len(actual_arr), 1), 1e-4, 1.0)
    psi = float(np.sum((actual_props - expected_props) * np.log(actual_props / expected_props)))
    return 0.0 if math.isnan(psi) or math.isinf(psi) else psi


def _read_threshold(env_name: str, param_key: str) -> float:
    raw = os.getenv(env_name)
    if raw is not None:
        try:
            return float(raw)
        except ValueError:
            pass
    return float(get_fraud_params().get(param_key, 0.10 if "WARNING" in env_name else 0.25))


class FeatureDriftDetector:
    """
    Computes Population Stability Index (PSI) for online fraud inference features
    against the active model's baseline training distribution.
    """

    def __init__(
        self,
        baseline_data: np.ndarray,
        window_size: int = 500,
        num_bins: int = 10,
    ) -> None:
        if baseline_data.ndim != 2 or baseline_data.shape[1] != len(FEATURE_NAMES):
            raise ValueError(
                f"Baseline data must be 2D with {len(FEATURE_NAMES)} features, got shape {baseline_data.shape}"
            )
        self._window_size = window_size
        self._num_bins = num_bins
        self._warning_threshold = _read_threshold("PSI_DRIFT_THRESHOLD_WARNING", "drift_psi_warning")
        self._critical_threshold = _read_threshold("PSI_DRIFT_THRESHOLD_CRITICAL", "drift_psi_critical")
        self._window: deque[np.ndarray] = deque(maxlen=window_size)
        self._baseline_edges: list[np.ndarray] = []
        self._baseline_props: list[np.ndarray] = []
        self._baseline_means: list[float] = []
        self.fit_baseline(baseline_data)

    def fit_baseline(self, baseline_data: np.ndarray) -> None:
        self._baseline_edges.clear()
        self._baseline_props.clear()
        self._baseline_means.clear()

        for col_idx in range(baseline_data.shape[1]):
            col = baseline_data[:, col_idx]
            self._baseline_means.append(float(np.mean(col)))
            quantiles = np.linspace(0, 100, self._num_bins + 1)
            edges = np.percentile(col, quantiles)
            # Ensure strictly increasing bin edges when variance is 0
            edges = np.unique(edges)
            if len(edges) < 2:
                edges = np.array([float(col.min()) - 0.5, float(col.max()) + 0.5])
            edges[0] = -np.inf
            edges[-1] = np.inf
            counts, _ = np.histogram(col, bins=edges)
            props = np.clip(counts / max(len(col), 1), 1e-4, 1.0)
            self._baseline_edges.append(edges)
            self._baseline_props.append(props)

    def record_sample(self, feature_vector: np.ndarray) -> None:
        vec = np.asarray(feature_vector, dtype=float).reshape(-1)
        if vec.shape[0] == len(FEATURE_NAMES) and np.all(np.isfinite(vec)):
            self._window.append(vec)

    def compute_drift(self) -> list[FeatureDriftReport]:
        if len(self._window) < 10:
            return [
                FeatureDriftReport(
                    feature_name=name,
                    psi=0.0,
                    status="OK",
                    baseline_mean=self._baseline_means[idx],
                    current_mean=self._baseline_means[idx],
                )
                for idx, name in enumerate(FEATURE_NAMES)
            ]

        current = np.vstack(list(self._window))
        reports: list[FeatureDriftReport] = []
        for idx, name in enumerate(FEATURE_NAMES):
            col = current[:, idx]
            edges = self._baseline_edges[idx]
            expected = self._baseline_props[idx]
            counts, _ = np.histogram(col, bins=edges)
            actual = np.clip(counts / max(len(col), 1), 1e-4, 1.0)
            psi = float(np.sum((actual - expected) * np.log(actual / expected)))
            if math.isnan(psi) or math.isinf(psi):
                psi = 0.0

            if psi >= self._critical_threshold:
                drift_status = "HIGH_DRIFT"
            elif psi >= self._warning_threshold:
                drift_status = "MODERATE_DRIFT"
            else:
                drift_status = "OK"

            reports.append(
                FeatureDriftReport(
                    feature_name=name,
                    psi=round(psi, 4),
                    status=drift_status,
                    baseline_mean=round(self._baseline_means[idx], 4),
                    current_mean=round(float(np.mean(col)), 4),
                )
            )
        return reports
