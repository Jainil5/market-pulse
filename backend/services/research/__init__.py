"""Prediction research: leakage-safe features, walk-forward evaluation, a gate.

The rule in the README is that predictive features ship only after leakage-safe,
out-of-sample validation, so this package is built around that claim rather than
around accuracy:

* ``dataset`` turns the CSV store into a point-in-time panel — every feature at
  date ``t`` uses data from ``t`` or earlier, and labels are forward returns.
* ``models`` are small and deterministic (ridge, one Newton-step-per-iteration
  penalised logistic) so a run can be reproduced from the CSVs alone.
* ``walkforward`` trains on the past and predicts the next block of dates, with
  the label window purged plus an embargo — a 20-session label that started the
  day before the test window saw training prices, and must not be scored.
* ``evaluate`` scores every pre-registered spec against a baseline, checks a
  fixed gate, and writes the evidence. Signals are written only for specs that
  pass; a failing spec is still published, because the honest result is the
  result.
"""
