"""Price-only indicators computed from daily OHLCV up to (and including) one day.

Everything here only looks at the rows it is given, so passing prices cut at the
analysis date guarantees no information from after that date leaks in.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

import numpy as np
import pandas as pd

TRADING_DAYS_PER_YEAR = 252
# Trading-day offsets for "N ago" returns.
LOOKBACKS = {"1w": 5, "1m": 21, "3m": 63, "6m": 126, "1y": 252}


@dataclass(frozen=True)
class Snapshot:
    """Indicators as seen at the close of one trading day."""

    close: float
    change_1d_pct: float | None
    returns_pct: dict[str, float | None]
    rsi_14: float | None
    macd: float | None
    macd_signal: float | None
    macd_hist: float | None
    sma_20: float | None
    sma_50: float | None
    sma_200: float | None
    bb_percent_b: float | None  # 0 = lower band, 1 = upper band
    atr_14_pct: float | None  # ATR as % of close
    volatility_3m_pct: float | None  # annualized
    max_drawdown_6m_pct: float | None  # negative number
    high_52w: float | None
    low_52w: float | None
    from_52w_high_pct: float | None
    volume: int
    volume_vs_20d: float | None  # 1.0 = average
    bars_used: int

    def to_dict(self) -> dict:
        return asdict(self)


def _last(series: pd.Series) -> float | None:
    if series.empty:
        return None
    value = series.iloc[-1]
    return None if pd.isna(value) else round(float(value), 4)


def _pct(a: float, b: float) -> float:
    return round((a / b - 1) * 100, 2)


def rsi(close: pd.Series, period: int = 14) -> pd.Series:
    """Wilder's RSI."""
    delta = close.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / period, min_periods=period, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / period, min_periods=period, adjust=False).mean()
    rs = gain / loss.replace(0, np.nan)
    out = 100 - 100 / (1 + rs)
    # No losses at all in the window = maximally strong.
    return out.where(loss != 0, 100.0)


def _sma(close: pd.Series, window: int) -> float | None:
    return _last(close.rolling(window).mean()) if len(close) >= window else None


def _returns(close: pd.Series) -> dict[str, float | None]:
    last = float(close.iloc[-1])
    return {
        label: _pct(last, float(close.iloc[-1 - n])) if len(close) > n else None
        for label, n in LOOKBACKS.items()
    }


def _macd(close: pd.Series) -> tuple[float | None, float | None, float | None]:
    if len(close) < 35:
        return None, None, None
    line = close.ewm(span=12, adjust=False).mean() - close.ewm(span=26, adjust=False).mean()
    signal = line.ewm(span=9, adjust=False).mean()
    return _last(line), _last(signal), _last(line - signal)


def _bollinger_percent_b(close: pd.Series, window: int = 20) -> float | None:
    if len(close) < window:
        return None
    mid = close.rolling(window).mean()
    std = close.rolling(window).std()
    upper, lower = mid + 2 * std, mid - 2 * std
    width = (upper - lower).iloc[-1]
    if pd.isna(width) or width == 0:
        return None
    return round(float((close.iloc[-1] - lower.iloc[-1]) / width), 4)


def _atr_pct(df: pd.DataFrame, period: int = 14) -> float | None:
    if len(df) <= period:
        return None
    prev_close = df["close"].shift()
    true_range = pd.concat(
        [df["high"] - df["low"], (df["high"] - prev_close).abs(), (df["low"] - prev_close).abs()],
        axis=1,
    ).max(axis=1)
    atr = true_range.ewm(alpha=1 / period, adjust=False).mean().iloc[-1]
    return round(float(atr / df["close"].iloc[-1] * 100), 2)


def _volatility_pct(close: pd.Series, window: int = 63) -> float | None:
    daily = close.pct_change().dropna().tail(window)
    if len(daily) < 20:
        return None
    return round(float(daily.std() * np.sqrt(TRADING_DAYS_PER_YEAR) * 100), 2)


def _max_drawdown_pct(close: pd.Series, window: int = 126) -> float | None:
    recent = close.tail(window)
    if len(recent) < 20:
        return None
    drawdown = recent / recent.cummax() - 1
    return round(float(drawdown.min() * 100), 2)


def compute_snapshot(df: pd.DataFrame) -> Snapshot:
    """Indicators at the last row of ``df`` (daily OHLCV sorted by date, ascending)."""
    if df.empty:
        raise ValueError("Tidak ada data harga")
    close = df["close"].astype(float).reset_index(drop=True)
    volume = df["volume"].astype(float).reset_index(drop=True)
    last_close = float(close.iloc[-1])
    year = close.tail(TRADING_DAYS_PER_YEAR)
    macd_line, macd_signal, macd_hist = _macd(close)
    avg_volume = volume.tail(21).iloc[:-1].mean() if len(volume) > 1 else np.nan
    rsi_14 = _last(rsi(close)) if len(close) > 14 else None

    return Snapshot(
        close=round(last_close, 2),
        change_1d_pct=_pct(last_close, float(close.iloc[-2])) if len(close) > 1 else None,
        returns_pct=_returns(close),
        rsi_14=round(rsi_14, 2) if rsi_14 is not None else None,
        macd=macd_line,
        macd_signal=macd_signal,
        macd_hist=macd_hist,
        sma_20=_sma(close, 20),
        sma_50=_sma(close, 50),
        sma_200=_sma(close, 200),
        bb_percent_b=_bollinger_percent_b(close),
        atr_14_pct=_atr_pct(df.reset_index(drop=True).astype({"close": float, "high": float, "low": float})),
        volatility_3m_pct=_volatility_pct(close),
        max_drawdown_6m_pct=_max_drawdown_pct(close),
        high_52w=round(float(year.max()), 2),
        low_52w=round(float(year.min()), 2),
        from_52w_high_pct=_pct(last_close, float(year.max())),
        volume=int(volume.iloc[-1]),
        volume_vs_20d=round(float(volume.iloc[-1] / avg_volume), 2) if avg_volume and avg_volume > 0 else None,
        bars_used=len(close),
    )


def trend_score(s: Snapshot) -> float:
    """0-100 trend/technical health from moving averages, MACD and RSI."""
    points, total = 0.0, 0.0

    def check(weight: float, condition: bool | None) -> None:
        nonlocal points, total
        if condition is None:
            return
        total += weight
        points += weight if condition else 0

    check(25, s.sma_50 and s.close > s.sma_50)
    check(20, (s.sma_50 and s.sma_200) and s.sma_50 > s.sma_200)
    check(15, s.sma_20 and s.close > s.sma_20)
    check(20, None if s.macd_hist is None else s.macd_hist > 0)
    if s.rsi_14 is not None:
        # Healthy momentum zone scores best; extremes score less.
        total += 20
        points += 20 if 45 <= s.rsi_14 <= 65 else 12 if 35 <= s.rsi_14 <= 75 else 4
    return round(points / total * 100, 1) if total else 50.0
