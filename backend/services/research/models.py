"""Deterministic models. Small on purpose.

With ~34k panel rows and 17 features there is no room — and no need — for a
gradient-boosted stack: the honest failure mode at this sample size is overfitting
noise, and a linear model's coefficients are also the thing the UI can show. Both
models are closed-form or fixed-iteration, use no randomness, and standardise with
training statistics only.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd


@dataclass(slots=True)
class Standardizer:
    """z-scores from training rows only; a constant column becomes zero."""

    means: np.ndarray = field(default_factory=lambda: np.empty(0))
    scales: np.ndarray = field(default_factory=lambda: np.empty(0))

    def fit(self, matrix: np.ndarray) -> Standardizer:
        self.means = matrix.mean(axis=0)
        scales = matrix.std(axis=0, ddof=0)
        scales[scales < 1e-9] = 1.0
        self.scales = scales
        return self

    def transform(self, matrix: np.ndarray) -> np.ndarray:
        return (matrix - self.means) / self.scales


def _design(frame: pd.DataFrame, columns: list[str]) -> np.ndarray:
    return frame[columns].to_numpy(dtype=float)


@dataclass(slots=True)
class RidgeModel:
    """Closed-form ridge on standardised features, predicting the forward return."""

    alpha: float = 1.0
    columns: list[str] = field(default_factory=list)
    standardizer: Standardizer = field(default_factory=Standardizer)
    weights: np.ndarray = field(default_factory=lambda: np.empty(0))
    train_center: float = 0.0
    train_spread: float = 1.0

    def fit(self, frame: pd.DataFrame, target: str) -> RidgeModel:
        x = _design(frame, self.columns)
        y = frame[target].to_numpy(dtype=float)
        keep = np.isfinite(x).all(axis=1) & np.isfinite(y)
        x, y = x[keep], y[keep]
        self.standardizer = Standardizer().fit(x)
        z = np.column_stack([np.ones(len(x)), self.standardizer.transform(x)])
        penalty = np.eye(z.shape[1]) * self.alpha
        penalty[0, 0] = 0.0  # never shrink the intercept
        self.weights = np.linalg.solve(z.T @ z + penalty, z.T @ y)
        # Centre and spread of the *training* fitted values, used later to turn a
        # return forecast into a probability. Measured on training rows so a test
        # set can never influence its own scaling.
        fitted = z @ self.weights
        self.train_center = float(np.mean(fitted))
        self.train_spread = float(np.std(fitted)) or 1.0
        return self

    def predict(self, frame: pd.DataFrame) -> np.ndarray:
        x = self.standardizer.transform(_design(frame, self.columns))
        return x @ self.weights[1:] + self.weights[0]


@dataclass(slots=True)
class LogisticModel:
    """L2-penalised logistic regression by Newton-Raphson (IRLS), fixed iterations.

    Deterministic: the starting coefficient vector is zeros and the step count is
    fixed, so the same training rows always give the same model.
    """

    alpha: float = 1.0
    iterations: int = 25
    columns: list[str] = field(default_factory=list)
    standardizer: Standardizer = field(default_factory=Standardizer)
    weights: np.ndarray = field(default_factory=lambda: np.empty(0))

    def fit(self, frame: pd.DataFrame, target: str) -> LogisticModel:
        x = _design(frame, self.columns)
        y = frame[target].to_numpy(dtype=float)
        keep = np.isfinite(x).all(axis=1) & np.isin(y, (0.0, 1.0))
        x, y = x[keep], y[keep]
        self.standardizer = Standardizer().fit(x)
        z = np.column_stack([np.ones(len(x)), self.standardizer.transform(x)])
        penalty = np.eye(z.shape[1]) * self.alpha
        penalty[0, 0] = 0.0
        weights = np.zeros(z.shape[1])
        for _ in range(self.iterations):
            probability = _sigmoid(z @ weights)
            residual = y - probability
            gradient = z.T @ residual - penalty @ weights
            hessian = z.T @ (z * probability[:, None] * (1 - probability)[:, None]) + penalty
            weights = weights + np.linalg.pinv(hessian) @ gradient
        self.weights = weights
        return self

    def decision(self, frame: pd.DataFrame) -> np.ndarray:
        x = self.standardizer.transform(_design(frame, self.columns))
        return np.column_stack([np.ones(len(x)), x]) @ self.weights

    def predict_proba(self, frame: pd.DataFrame) -> np.ndarray:
        return _sigmoid(self.decision(frame))


def _sigmoid(values: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(values, -30.0, 30.0)))


@dataclass(slots=True)
class ConstantModel:
    """Baseline: always the same probability (the training set's up-frequency).

    Beating this is the whole question the gate asks, so it is scored with exactly
    the same metrics as the real models rather than assumed away.
    """

    probability: float = 0.5

    def fit(self, frame: pd.DataFrame, target: str) -> ConstantModel:
        values = frame[target].dropna().to_numpy(dtype=float)
        self.probability = float(values.mean()) if len(values) else 0.5
        return self

    def predict_proba(self, frame: pd.DataFrame) -> np.ndarray:
        return np.full(len(frame), self.probability)


@dataclass(slots=True)
class SignModel:
    """Baseline: the sign of one column (e.g. 20-session momentum) as the forecast.

    ``scale`` turns a z-scored signal into a probability without fitting anything,
    which keeps the comparison about the signal, not about calibration tricks.
    """

    column: str = "ret_20"
    scale: float = 1.0
    invert: bool = False

    def fit(self, frame: pd.DataFrame, target: str) -> SignModel:
        return self

    def predict_proba(self, frame: pd.DataFrame) -> np.ndarray:
        values = frame[self.column].to_numpy(dtype=float)
        z = np.nan_to_num(values, nan=0.0) / max(self.scale, 1e-9)
        return _sigmoid(-z if self.invert else z)


def fit_spec(spec: ModelSpec, frame: pd.DataFrame, target: str):
    """Build and fit the model a spec names, on training rows only."""
    columns = list(spec.features)
    if spec.kind == "ridge":
        model = RidgeModel(alpha=spec.alpha, columns=columns)
        return model.fit(frame, target)
    if spec.kind == "logistic":
        model = LogisticModel(alpha=spec.alpha, columns=columns)
        return model.fit(frame, target)
    if spec.kind == "constant":
        return ConstantModel().fit(frame, target)
    if spec.kind == "sign":
        return SignModel(
            column=spec.baseline_column or columns[0], scale=spec.alpha, invert=spec.invert
        ).fit(frame, target)
    raise ValueError(f"Unknown model kind: {spec.kind}")


def predict_spec(model, frame: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
    """Return (probability of up, expected forward return in %) for any model."""
    if isinstance(model, RidgeModel):
        predicted = model.predict(frame)
        # A return forecast carries no probability. The direction is stated as a
        # logistic of how far the forecast sits from the training mean, in units of
        # the training spread — so a 1-sigma above-average forecast reads ~0.73
        # rather than saturating on the market's average drift. The UI labels it as
        # a direction score, not a calibrated frequency.
        return _sigmoid((predicted - model.train_center) / model.train_spread), predicted
    probability = model.predict_proba(frame)
    return probability, np.full(len(frame), np.nan)


@dataclass(slots=True)
class ModelSpec:
    """A pre-registered experiment: name, kind, features, target, hyperparameters."""

    name: str
    kind: str  # ridge | logistic | constant | sign
    features: list[str]
    # L2 penalty for ridge/logistic; sigmoid scale for sign baselines; unused by the
    # constant baseline. One knob per spec keeps the published table readable.
    alpha: float = 1.0
    baseline_column: str | None = None
    invert: bool = False
    note: str = ""

    def describe(self) -> dict[str, object]:
        return {
            "name": self.name,
            "kind": self.kind,
            "features": list(self.features),
            "alpha": self.alpha,
            "note": self.note,
        }
