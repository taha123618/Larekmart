import math
import os
import re
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Any

import numpy as np
from sklearn.ensemble import IsolationForest

from app.core.logging import get_logger
from app.mlops import (
    FeatureDriftDetector,
    ModelRegistryClient,
    evaluate_model_quality_gate,
    validate_inference_features,
    validate_training_dataset,
)
from app.mlops.params import get_fraud_params
from app.observability.metrics import (
    ML_FEATURE_DRIFT_PSI,
    ML_INFERENCE_LATENCY_SECONDS,
    ML_INFERENCE_TOTAL,
    ML_MODEL_EVALUATION_MARGIN,
    ML_MODEL_TRAINING_RUNS_TOTAL,
    ML_MODEL_VERSION,
    ML_TRAINING_DURATION_SECONDS,
    ML_TRAINING_QUALITY_GATE_PASSED,
    ML_TRAINING_TOTAL,
)
from app.schemas.fraud import AssessRiskRequest, SignalDetail

logger = get_logger("fraud-service.ml")

SERVICE_NAME = "fraud-service"
MAX_LATENCY_SAMPLES = 1000
_VERSION_PATTERN = re.compile(r"^v(\d+)\.(\d+)\.(\d+)$")

_CANONICAL_BENIGN_ROWS = np.array([
    [1000.0, 1.0, 0.0, 12.0],
    [2500.0, 2.0, 0.0, 14.0],
    [5000.0, 1.0, 0.0, 18.0],
    [15000.0, 3.0, 0.0, 20.0],
    [500.0, 1.0, 0.0, 9.0],
    [8000.0, 2.0, 0.0, 16.0],
    [20000.0, 4.0, 0.0, 21.0],
    [3000.0, 1.0, 0.0, 11.0],
    [1200.0, 1.0, 0.0, 13.0],
    [4500.0, 2.0, 0.0, 15.0],
    [9500.0, 1.0, 0.0, 17.0],
    [22000.0, 3.0, 0.0, 19.0],
])


def _build_synthetic_benign_dataset(target_rows: int = 150) -> np.ndarray:
    """
    Deterministic benign transaction baseline combining the canonical hand-crafted
    rows with seeded log-normal traffic so the dataset satisfies MIN_TRAINING_SAMPLES
    (default 100) without external data dependencies.
    """
    extra_rows = max(target_rows - len(_CANONICAL_BENIGN_ROWS), 0)
    rng = np.random.default_rng(42)
    amount = np.clip(rng.lognormal(mean=8.0, sigma=1.0, size=extra_rows), 100.0, 30_000.0)
    velocity = np.clip(rng.integers(1, 6, size=extra_rows).astype(float), 1.0, 10.0)
    failed_attempts = np.where(rng.random(extra_rows) < 0.9, 0.0, 1.0)
    hour = np.round(rng.uniform(0.0, 23.5, size=extra_rows), 1)
    generated = np.column_stack([np.round(amount, 2), velocity, failed_attempts, hour])
    return np.vstack([_CANONICAL_BENIGN_ROWS, generated])


SYNTHETIC_BENIGN_TRAINING_DATA = _build_synthetic_benign_dataset()


class MLEngine:
    """
    scikit-learn Anomaly Detection Engine.
    Employs an IsolationForest model to calculate statistical multidimensional anomaly scores.
    Augments the deterministic rule engine without black-box overriding.
    """

    def __init__(self):
        params = get_fraud_params()
        self.model_id = str(uuid.uuid4())
        self.model_name = str(params.get("model_name", "isolation_forest_v1"))
        self.version = os.getenv("ML_MODEL_VERSION", "v1.0.0")
        self.model_hash = ""
        self.algorithm = str(params.get("algorithm", "IsolationForest"))
        self.hyperparameters = {
            "n_estimators": int(params.get("n_estimators", 50)),
            "contamination": float(params.get("contamination", 0.05)),
            "random_state": int(params.get("random_state", 42)),
        }
        self.metrics = {
            "training_samples": len(SYNTHETIC_BENIGN_TRAINING_DATA),
            "status": "TRAINED",
        }
        self.trained_at = datetime.now(timezone.utc).isoformat()

        self._model = IsolationForest(
            n_estimators=self.hyperparameters["n_estimators"],
            contamination=self.hyperparameters["contamination"],
            random_state=self.hyperparameters["random_state"],
        )
        self._model.fit(SYNTHETIC_BENIGN_TRAINING_DATA)
        initial_gate = evaluate_model_quality_gate(self._model, SYNTHETIC_BENIGN_TRAINING_DATA)
        self._quality_gate_passed = initial_gate.passed
        self._quality_gate_margin = round(initial_gate.separation_margin, 4)
        self._training_samples = len(SYNTHETIC_BENIGN_TRAINING_DATA)

        self._state_lock = threading.Lock()
        self._latency_samples: deque[float] = deque(maxlen=MAX_LATENCY_SAMPLES)
        self._total_predictions = 0

        self.drift_detector = FeatureDriftDetector(SYNTHETIC_BENIGN_TRAINING_DATA)
        self.registry = ModelRegistryClient()
        self.last_artifact_manifest: dict[str, Any] | None = None
        self.is_ready = True
        self._set_model_version_metric()

    def _set_model_version_metric(self) -> None:
        ML_MODEL_VERSION.labels(service=SERVICE_NAME, version=self.version).set(1)

    def _next_version(self, current: str) -> str:
        match = _VERSION_PATTERN.match(current)
        if not match:
            return "v1.0.0"
        major, minor, patch = (int(part) for part in match.groups())
        return f"v{major}.{minor}.{patch + 1}"

    def _record_inference_latency(self, duration_seconds: float, status: str) -> None:
        with self._state_lock:
            self._total_predictions += 1
            self._latency_samples.append(max(float(duration_seconds), 0.0))
        ML_INFERENCE_LATENCY_SECONDS.labels(service=SERVICE_NAME, endpoint="predict_anomaly").observe(
            max(duration_seconds, 0.0)
        )
        ML_INFERENCE_TOTAL.labels(service=SERVICE_NAME, endpoint="predict_anomaly", status=status).inc()

    def _latency_p99_ms(self) -> float:
        with self._state_lock:
            samples = sorted(self._latency_samples)
        if not samples:
            return 0.0
        index = min(len(samples) - 1, max(math.ceil(len(samples) * 0.99) - 1, 0))
        return round(samples[index] * 1000.0, 3)

    @property
    def total_predictions(self) -> int:
        with self._state_lock:
            return self._total_predictions

    def retrain(
        self,
        model_name: str = "isolation_forest_v1",
        n_estimators: int | None = None,
        contamination: float | None = None,
        extra_samples: np.ndarray | None = None,
    ) -> dict[str, Any]:
        """
        Validates training data, retrains IsolationForest, enforces quality gate,
        persists & registers artifact, and refreshes baseline drift distribution.
        """
        params = get_fraud_params()
        resolved_estimators = int(
            n_estimators if n_estimators is not None else params.get("n_estimators", 50)
        )
        resolved_contamination = float(
            contamination if contamination is not None else params.get("contamination", 0.05)
        )
        random_state = int(params.get("random_state", 42))

        start = time.perf_counter()
        ML_TRAINING_TOTAL.labels(service=SERVICE_NAME).inc()
        try:
            training_data = SYNTHETIC_BENIGN_TRAINING_DATA
            if extra_samples is not None and len(extra_samples) > 0:
                training_data = np.vstack([training_data, extra_samples])

            data_check = validate_training_dataset(training_data)
            if not data_check.passed:
                ML_TRAINING_QUALITY_GATE_PASSED.labels(service=SERVICE_NAME).set(0)
                ML_MODEL_TRAINING_RUNS_TOTAL.labels(
                    service=SERVICE_NAME, status="dataset_rejected"
                ).inc()
                raise ValueError(data_check.reason)

            new_model = IsolationForest(
                n_estimators=resolved_estimators,
                contamination=resolved_contamination,
                random_state=random_state,
            )
            new_model.fit(training_data)

            gate = evaluate_model_quality_gate(new_model, training_data)
            if not gate.passed:
                ML_TRAINING_QUALITY_GATE_PASSED.labels(service=SERVICE_NAME).set(0)
                ML_MODEL_TRAINING_RUNS_TOTAL.labels(
                    service=SERVICE_NAME, status="gate_rejected"
                ).inc()
                raise ValueError(gate.reason)

            # Compute model metrics on baseline
            scores = new_model.score_samples(training_data)
            predictions = new_model.predict(training_data)
            anomalies_detected = int(np.sum(predictions == -1))

            self._model = new_model
            self.model_id = str(uuid.uuid4())
            self.model_name = model_name
            self.version = self._next_version(self.version)
            self.hyperparameters = {
                "n_estimators": resolved_estimators,
                "contamination": resolved_contamination,
                "random_state": random_state,
            }
            self.metrics = {
                "training_samples": len(training_data),
                "baseline_anomalies_detected": anomalies_detected,
                "mean_anomaly_score": float(np.mean(scores)),
                "separation_margin": gate.separation_margin,
                "quality_gate_passed": 1,
                "quality_gate_margin": gate.separation_margin,
                "model_version": self.version,
                "status": "TRAINED",
            }
            self._quality_gate_passed = True
            self._quality_gate_margin = round(gate.separation_margin, 4)
            self._training_samples = len(training_data)
            self.trained_at = datetime.now(timezone.utc).isoformat()
            self.drift_detector.fit_baseline(training_data)
            self.last_artifact_manifest = self.registry.save_and_register(
                model=new_model,
                model_id=self.model_id,
                model_name=self.model_name,
                hyperparameters=self.hyperparameters,
                metrics=self.metrics,
                version=self.version,
            )
            artifact_sha = str(self.last_artifact_manifest.get("sha256", ""))
            self.model_hash = f"sha256:{artifact_sha}" if artifact_sha else ""

            ML_MODEL_TRAINING_RUNS_TOTAL.labels(service=SERVICE_NAME, status="promoted").inc()
            ML_TRAINING_QUALITY_GATE_PASSED.labels(service=SERVICE_NAME).set(1)
            ML_MODEL_EVALUATION_MARGIN.labels(
                service=SERVICE_NAME, model_name=self.model_name
            ).set(gate.separation_margin)
            self._set_model_version_metric()
            logger.info(
                "Fraud ML model successfully retrained and promoted",
                model_id=self.model_id,
                model_name=self.model_name,
                version=self.version,
                metrics=self.metrics,
            )

            return {
                "id": self.model_id,
                "version": self.version,
                "modelHash": self.model_hash,
                "modelName": self.model_name,
                "algorithm": self.algorithm,
                "hyperparameters": self.hyperparameters,
                "metrics": self.metrics,
                "artifactManifest": self.last_artifact_manifest,
                "isActive": True,
                "trainedAt": self.trained_at,
            }
        finally:
            ML_TRAINING_DURATION_SECONDS.labels(service=SERVICE_NAME).observe(
                time.perf_counter() - start
            )

    def get_mlops_status(self) -> dict[str, Any]:
        drift_reports = self.drift_detector.compute_drift()
        for report in drift_reports:
            ML_FEATURE_DRIFT_PSI.labels(service=SERVICE_NAME, feature=report.feature_name).set(
                report.psi
            )
        return {
            "modelId": self.model_id,
            "modelName": self.model_name,
            "algorithm": self.algorithm,
            "trainedAt": self.trained_at,
            "metrics": self.metrics,
            "artifactManifest": self.last_artifact_manifest,
            "driftReport": [
                {
                    "feature": r.feature_name,
                    "psi": r.psi,
                    "status": r.status,
                    "baselineMean": r.baseline_mean,
                    "currentMean": r.current_mean,
                }
                for r in drift_reports
            ],
        }

    def get_standard_mlops_status(self) -> dict[str, Any]:
        """
        Returns the standard MLOps status contract:
        model_version, model_hash, is_model_loaded, training_samples,
        quality_gate_passed, quality_gate_margin, drift_psi,
        inference_latency_p99_ms, total_predictions, timestamp.
        """
        drift_reports = self.drift_detector.compute_drift()
        drift_psi: dict[str, float] = {}
        for report in drift_reports:
            drift_psi[report.feature_name] = report.psi
            ML_FEATURE_DRIFT_PSI.labels(service=SERVICE_NAME, feature=report.feature_name).set(
                report.psi
            )
        return {
            "model_version": self.version,
            "model_hash": self.model_hash,
            "is_model_loaded": self.is_ready and self._model is not None,
            "training_samples": int(self._training_samples),
            "quality_gate_passed": bool(self._quality_gate_passed),
            "quality_gate_margin": round(float(self._quality_gate_margin), 4),
            "drift_psi": drift_psi,
            "inference_latency_p99_ms": self._latency_p99_ms(),
            "total_predictions": self.total_predictions,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }

    def extract_features(self, request: AssessRiskRequest, velocity_count: int = 1) -> np.ndarray:
        amount = float(request.amount or 0.0)
        hour = float(request.metadata.get("hourOfDay", 12.0))
        failed_attempts = float(request.metadata.get("failedAttemptsCount", 0.0))

        # Vector: [amount, velocity, failed_attempts, hour]
        feature_vector = np.array([[amount, float(velocity_count), failed_attempts, hour]])
        return feature_vector

    def predict_anomaly(self, request: AssessRiskRequest, velocity_count: int = 1) -> tuple[int, SignalDetail | None]:
        """
        Returns an additional risk score delta (0-25) and an explanatory SignalDetail if anomalous.
        """
        start_ns = time.perf_counter_ns()
        status_label = "success"
        try:
            features = self.extract_features(request, velocity_count)
            validation = validate_inference_features(features)
            if not validation.passed:
                status_label = "invalid_features"
                logger.warning("ML anomaly scoring skipped: invalid inference features", reason=validation.reason)
                return 0, None

            self.drift_detector.record_sample(features)
            # IsolationForest predict returns -1 for anomalies, +1 for inliers
            prediction = self._model.predict(features)[0]
            raw_score = self._model.score_samples(features)[0]

            if prediction == -1 or raw_score < -0.60:
                # Assign 15-25 score delta based on anomaly severity
                score_delta = min(25, max(15, int(abs(raw_score) * 30)))
                signal = SignalDetail(
                    name="ml_multidimensional_anomaly",
                    scoreDelta=score_delta,
                    reason=f"IsolationForest detected behavioral statistical anomaly (anomaly_score={raw_score:.3f})",
                )
                return score_delta, signal
            return 0, None

        except Exception as e:
            status_label = "error"
            logger.warning("ML anomaly scoring skipped due to feature extraction error", error=str(e))
            return 0, None
        finally:
            elapsed = (time.perf_counter_ns() - start_ns) / 1e9
            self._record_inference_latency(elapsed, status_label)


ml_engine = MLEngine()
