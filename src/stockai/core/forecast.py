"""Short-horizon price forecast (H+1 .. H+N trading days) from daily closes.

A transparent statistical ensemble rather than a black box. Four simple models
each give the expected log price change after h days:

* momentum 60d  - mean daily log return of the last 60 days, shrunk 50%, times h;
* momentum 20d  - the same over 20 days (reacts faster, noisier);
* back to MA20  - the gap between price and its 20-day average closes with a
                  10-day time constant (mean reversion);
* flat          - no change (random walk), the hard-to-beat baseline.

Each model is replayed walk-forward over this stock's own recent history (no
look-ahead) and weighted by 1 / its mean squared error at the requested horizon,
so the mix adapts to the stock: trending stocks lean on momentum, choppy ones on
mean reversion or flat. The 80% band uses EWMA volatility (RiskMetrics, lambda
0.94) and is scaled so that, historically, about 80% of real closes fell inside.

Honest accuracy: weights and band scale are fitted on an older window and the
reported track record is measured on the most recent window they never saw.
The forecast itself uses weights refitted on the most recent window.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass
from datetime import date, timedelta
from typing import Callable

import numpy as np
import pandas as pd

DEFAULT_HORIZON = 7
MAX_HORIZON = 60  # ~3 months; the 80% band is already very wide by then
EWMA_LAMBDA = 0.94
BAND_Z = 1.2816  # two-sided 80%
BAND_LEVEL = 0.8
BAND_SCALE_LIMITS = (0.6, 2.5)
MOMENTUM_SHRINK = 0.5
REVERT_TAU_DAYS = 10
LONG_WINDOW = 60
SHORT_WINDOW = 20
MIN_CLOSES = LONG_WINDOW + 2
BACKTEST_DAYS = 120  # most recent replay days used per window
MIN_SPLIT_SAMPLES = 20  # below this per window, fit and report on the same days (marked in_sample)
WEIGHT_FLOOR = 1e-12


class ForecastError(ValueError):
    """Not enough price history to forecast."""


@dataclass(frozen=True)
class ForecastPoint:
    h: int
    date: str
    price: float
    low: float
    high: float
    change_pct: float


@dataclass(frozen=True)
class Backtest:
    samples: int
    mape_h1_pct: float | None
    mape_last_pct: float | None
    direction_hit_h1_pct: float | None
    direction_hit_last_pct: float | None
    band_coverage_pct: float | None
    in_sample: bool = False  # True when history was too short for a separate test window


@dataclass(frozen=True)
class ModelWeight:
    id: str
    label: str
    weight_pct: float
    rmse_pct: float | None  # typical miss at the horizon, % of price


@dataclass(frozen=True)
class Forecast:
    last_date: str
    last_close: float
    horizon: int
    drift_daily_pct: float
    vol_daily_pct: float
    band_level_pct: int
    points: list[ForecastPoint]
    backtest: Backtest
    method: str
    models: list[ModelWeight]
    band_scale: float

    def to_dict(self) -> dict:
        return asdict(self)


def next_trading_days(start: date, n: int) -> list[date]:
    """The n weekdays after start. IDX holidays are not known here, so a holiday
    simply shifts the real H+k one calendar day later."""
    days: list[date] = []
    d = start
    while len(days) < n:
        d += timedelta(days=1)
        if d.weekday() < 5:
            days.append(d)
    return days


# ---------------------------------------------------------------- series features


@dataclass(frozen=True)
class _Series:
    log_close: np.ndarray
    mom_long: np.ndarray  # mean daily log return over LONG_WINDOW days ending at t (nan before)
    mom_short: np.ndarray
    ma_gap: np.ndarray  # log(MA20 / close) at t
    vol: np.ndarray  # EWMA daily volatility at t


def _rolling_mean(x: np.ndarray, window: int) -> np.ndarray:
    out = np.full(len(x), np.nan)
    if len(x) >= window:
        c = np.cumsum(np.insert(x, 0, 0.0))
        out[window - 1 :] = (c[window:] - c[:-window]) / window
    return out


def _series(closes: np.ndarray) -> _Series:
    log_close = np.log(closes)
    r = np.diff(log_close)
    # Value at index t uses returns up to and including day t (r[t-1] = log_close[t] - log_close[t-1]).
    mom_long = np.concatenate([[np.nan], _rolling_mean(r, LONG_WINDOW)])
    mom_short = np.concatenate([[np.nan], _rolling_mean(r, SHORT_WINDOW)])
    ma20 = _rolling_mean(closes, SHORT_WINDOW)
    ma_gap = np.log(ma20 / closes)
    var = np.empty(len(closes))
    var[0] = float(np.mean(r[:SHORT_WINDOW] ** 2)) if len(r) else 0.0
    for t in range(1, len(closes)):
        var[t] = EWMA_LAMBDA * var[t - 1] + (1 - EWMA_LAMBDA) * r[t - 1] ** 2
    return _Series(log_close, mom_long, mom_short, ma_gap, np.sqrt(var))


# Each model: expected log change after h days, from the features at day t.
_Model = Callable[[_Series, int, int], float]
MODELS: tuple[tuple[str, str, _Model], ...] = (
    ("momentum_60", "Momentum 60 hari", lambda s, t, h: s.mom_long[t] * MOMENTUM_SHRINK * h),
    ("momentum_20", "Momentum 20 hari", lambda s, t, h: s.mom_short[t] * MOMENTUM_SHRINK * h),
    ("revert_ma20", "Kembali ke MA20", lambda s, t, h: s.ma_gap[t] * (1 - math.exp(-h / REVERT_TAU_DAYS))),
    ("flat", "Datar (random walk)", lambda s, t, h: 0.0),
)


def _predictions(s: _Series, t: int, h: int) -> np.ndarray:
    return np.array([m(s, t, h) for _, _, m in MODELS])


# ---------------------------------------------------------------- fitting


@dataclass(frozen=True)
class _Fit:
    weights: np.ndarray
    band_scale: float
    rmse: np.ndarray  # per model, log units


def _fit(s: _Series, days: list[int], h: int) -> _Fit:
    """Inverse-MSE model weights and the band scale that covers BAND_LEVEL of real moves."""
    preds = np.array([_predictions(s, t, h) for t in days])
    actual = np.array([s.log_close[t + h] - s.log_close[t] for t in days])
    mse = np.mean((preds - actual[:, None]) ** 2, axis=0)
    inv = 1.0 / np.maximum(mse, WEIGHT_FLOOR)
    weights = inv / inv.sum()
    z = np.abs(actual - preds @ weights) / np.maximum(np.array([s.vol[t] for t in days]) * math.sqrt(h), WEIGHT_FLOOR)
    scale = float(np.quantile(z, BAND_LEVEL)) / BAND_Z
    return _Fit(weights, float(np.clip(scale, *BAND_SCALE_LIMITS)), np.sqrt(mse))


def _replay_days(n: int, h: int) -> list[int]:
    """Days t where every model is defined and the close h days later is known."""
    first = LONG_WINDOW  # mom_long defined from index LONG_WINDOW
    return list(range(first, n - h))


def _evaluate(s: _Series, days: list[int], fit: _Fit, horizon: int, in_sample: bool) -> Backtest:
    errs_1, errs_n, hits_1, hits_n, inside = [], [], [], [], []
    for t in days:
        base = s.log_close[t]
        for h, errs, hits in ((1, errs_1, hits_1), (horizon, errs_n, hits_n)):
            if t + h >= len(s.log_close):
                continue
            mu = float(_predictions(s, t, h) @ fit.weights)
            actual = s.log_close[t + h] - base
            errs.append(abs(math.exp(mu - actual) - 1) * 100)
            if mu != 0 and actual != 0:
                hits.append((mu > 0) == (actual > 0))
            if h == horizon:
                spread = BAND_Z * fit.band_scale * s.vol[t] * math.sqrt(h)
                inside.append(mu - spread <= actual <= mu + spread)

    def mean(xs: list, scale: float = 1.0) -> float | None:
        return round(float(np.mean(xs)) * scale, 2) if xs else None

    return Backtest(
        samples=len(errs_n),
        mape_h1_pct=mean(errs_1),
        mape_last_pct=mean(errs_n),
        direction_hit_h1_pct=mean(hits_1, 100),
        direction_hit_last_pct=mean(hits_n, 100),
        band_coverage_pct=mean(inside, 100),
        in_sample=in_sample,
    )


def forecast_prices(prices: pd.DataFrame, horizon: int = DEFAULT_HORIZON) -> Forecast:
    """Forecast the next `horizon` trading-day closes from daily prices (date, close)."""
    if not 1 <= horizon <= MAX_HORIZON:
        raise ForecastError(f"Horizon harus 1-{MAX_HORIZON} hari bursa.")
    df = prices.dropna(subset=["close"]).sort_values("date")
    closes = df["close"].to_numpy(dtype=float)
    if len(closes) < MIN_CLOSES or np.any(closes <= 0):
        raise ForecastError(f"Butuh minimal {MIN_CLOSES} hari bursa harga untuk prediksi.")

    s = _series(closes)
    days = _replay_days(len(closes), horizon)
    if len(days) < 2:
        raise ForecastError("Histori terlalu pendek untuk menguji model pada jangka ini. Perpendek jangka prediksi.")

    # Older window fits, newest window tests (out-of-sample); the live forecast refits on the newest window.
    half = len(days) // 2
    if half >= MIN_SPLIT_SAMPLES:
        test_days = days[half:][-BACKTEST_DAYS:]
        fit_days = days[:half][-BACKTEST_DAYS:]
        backtest = _evaluate(s, test_days, _fit(s, fit_days, horizon), horizon, in_sample=False)
    else:
        test_days = days
        backtest = _evaluate(s, days, _fit(s, days, horizon), horizon, in_sample=True)
    live = _fit(s, test_days, horizon)

    t = len(closes) - 1
    last_close = float(closes[-1])
    last_date = pd.Timestamp(df["date"].iloc[-1]).date()
    vol = float(s.vol[t])
    points = []
    for h, day in enumerate(next_trading_days(last_date, horizon), start=1):
        mu = float(_predictions(s, t, h) @ live.weights)
        spread = BAND_Z * live.band_scale * vol * math.sqrt(h)
        mid = last_close * math.exp(mu)
        points.append(
            ForecastPoint(
                h=h,
                date=day.isoformat(),
                price=round(mid, 2),
                low=round(last_close * math.exp(mu - spread), 2),
                high=round(last_close * math.exp(mu + spread), 2),
                change_pct=round((mid / last_close - 1) * 100, 2),
            )
        )

    mu_last = float(_predictions(s, t, horizon) @ live.weights)
    models = [
        ModelWeight(id=mid_, label=label, weight_pct=round(float(w) * 100, 1), rmse_pct=round(float(e) * 100, 2))
        for (mid_, label, _), w, e in zip(MODELS, live.weights, live.rmse)
    ]
    return Forecast(
        last_date=last_date.isoformat(),
        last_close=round(last_close, 2),
        horizon=horizon,
        drift_daily_pct=round(mu_last / horizon * 100, 3),
        vol_daily_pct=round(vol * 100, 3),
        band_level_pct=int(BAND_LEVEL * 100),
        points=points,
        backtest=backtest,
        method=(
            "Gabungan 4 model (momentum 60h & 20h, kembali ke MA20, datar) dibobot dari akurasinya di saham ini; "
            f"rentang 80% dari volatilitas EWMA λ={EWMA_LAMBDA} dikalibrasi ×{live.band_scale:.2f}. "
            + ("Akurasi diuji pada periode yang tidak dipakai untuk menentukan bobot." if not backtest.in_sample
               else "Histori pendek: akurasi diukur di periode yang sama dengan penentuan bobot (cenderung optimis).")
        ),
        models=models,
        band_scale=round(live.band_scale, 2),
    )
