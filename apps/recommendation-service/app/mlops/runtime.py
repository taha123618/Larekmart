from __future__ import annotations

import math
import threading
from collections import deque
from dataclasses import dataclass, field

MAX_LATENCY_SAMPLES = 1000


@dataclass
class RuntimeState:
    """Process-local ML serving state surfaced by GET /mlops/status."""

    model_version: str = "untrained"
    model_hash: str = ""
    is_model_loaded: bool = False
    training_samples: int = 0
    quality_gate_passed: bool = False
    quality_gate_margin: float = 0.0
    total_predictions: int = 0
    _latencies: deque[float] = field(default_factory=lambda: deque(maxlen=MAX_LATENCY_SAMPLES))
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def record_inference(self, duration_seconds: float) -> None:
        with self._lock:
            self.total_predictions += 1
            self._latencies.append(max(float(duration_seconds), 0.0))

    def latency_p99_ms(self) -> float:
        with self._lock:
            samples = sorted(self._latencies)
        if not samples:
            return 0.0
        index = min(len(samples) - 1, max(math.ceil(len(samples) * 0.99) - 1, 0))
        return round(samples[index] * 1000.0, 3)

    def register_training_result(
        self,
        version: str,
        model_hash: str,
        training_samples: int,
        quality_gate_passed: bool,
        quality_gate_margin: float,
    ) -> None:
        with self._lock:
            self.model_version = version
            self.model_hash = model_hash
            self.training_samples = int(training_samples)
            self.quality_gate_passed = bool(quality_gate_passed)
            self.quality_gate_margin = round(float(quality_gate_margin), 4)
            self.is_model_loaded = bool(quality_gate_passed)


runtime_state = RuntimeState()
