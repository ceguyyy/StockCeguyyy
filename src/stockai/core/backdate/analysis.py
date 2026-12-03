"""Analyze a stock as it looked at the close of a past date.

Only prices up to the analysis date feed the indicators, scores and signal.
Prices after that date are used separately, to show what actually happened.
Fundamentals are not used: Yahoo only serves today's values, which would leak
future information into a past analysis.
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING, Any

import pandas as pd

from stockai.core.backdate.indicators import Snapshot, compute_snapshot, trend_score
from stockai.scoring.factors import calculate_momentum_score, calculate_volatility_score
from stockai.scoring.signals import SignalGenerator, SignalType

if TYPE_CHECKING:
    from stockai.core.judgment import JudgmentProfile

logger = logging.getLogger(__name__)
_ihsg_history_lock = threading.Lock()
_ihsg_history_cache: dict[str, Any] = {"at": 0.0, "data": None}

# Symbol under which IHSG (^JKSE) analyses are saved; not a listed stock code.
IHSG_SYMBOL = "IHSG"

# Calendar days of history loaded before the analysis date: enough for a
# 200-day SMA and 1-year returns (252 trading days) plus holidays.
HISTORY_CALENDAR_DAYS = 420
# Trading days back for the "score a month earlier" comparison.
SCORE_TREND_LOOKBACK = 21
MIN_BARS = 30
EARLIEST_DATE = date(2000, 1, 1)

# Trading days after the analysis date for "what happened next".
OUTCOME_HORIZONS = {"1 minggu": 5, "1 bulan": 21, "3 bulan": 63, "6 bulan": 126}

SCORE_WEIGHTS = {"momentum": 0.40, "trend": 0.35, "volatility": 0.25}
BULLISH = {SignalType.BUY.value, SignalType.STRONG_BUY.value}
BEARISH = {SignalType.SELL.value, SignalType.STRONG_SELL.value}


class BackdateError(ValueError):
    """The analysis cannot be done (bad date, unknown symbol, too little data)."""


@dataclass(frozen=True)
class Scores:
    momentum: float
    trend: float
    volatility: float
    composite: float
    composite_month_before: float | None


@dataclass(frozen=True)
class Outcome:
    """Return after the analysis date over one horizon, and whether the signal held up."""

    horizon: str
    trading_days: int
    date: str | None
    close: float | None
    return_pct: float | None
    signal_correct: bool | None  # None for HOLD or when not enough days have passed


@dataclass(frozen=True)
class BackdateResult:
    symbol: str
    as_of_date: str
    trading_date: str
    snapshot: Snapshot
    scores: Scores
    signal: str
    signal_confidence: float
    signal_reasons: list[str]
    stop_loss: float | None
    target: float | None
    outcomes: list[Outcome]
    latest_date: str
    latest_close: float
    return_to_latest_pct: float
    max_gain_1m_pct: float | None
    max_drawdown_1m_pct: float | None
    notes: list[str] = field(default_factory=list)
    until_date: str | None = None  # outcomes evaluated up to here (None = latest)
    profile: dict[str, Any] | None = None  # judgment profile used (id, name, parameters)
    # H+1..H+N statistical forecast from prices up to the analysis date only (no hindsight).
    forecast: dict[str, Any] | None = None
    # Filled only for AI runs (see core/backdate/context.py and ai.py):
    track_record: dict[str, Any] | None = None  # earlier analyses of this stock, scored up to this date
    news: dict[str, Any] | None = None  # news sentiment, only for analyses of about today
    ai_verdict: dict[str, Any] | None = None  # the AI's own call: sinyal, keyakinan, arah, jangka
    market: dict[str, Any] | None = None  # IHSG only: market breadth and sector moves of the day

    def to_dict(self) -> dict:
        return asdict(self)


def validate_as_of(as_of: date, today: date | None = None) -> date:
    today = today or date.today()
    if as_of > today:
        raise BackdateError(f"Tanggal {as_of} ada di masa depan.")
    if as_of < EARLIEST_DATE:
        raise BackdateError(f"Tanggal paling awal yang didukung: {EARLIEST_DATE}.")
    return as_of


def validate_until(as_of: date, until: date | None, today: date | None = None) -> date | None:
    """The optional end of the evaluation window: after as_of, not in the future."""
    if until is None:
        return None
    today = today or date.today()
    if until <= as_of:
        raise BackdateError(f"Tanggal akhir ({until}) harus setelah tanggal analisa ({as_of}).")
    if until > today:
        raise BackdateError(f"Tanggal akhir {until} ada di masa depan.")
    return until


def history_window(as_of: date, until: date | None = None) -> tuple[date, date]:
    """Prices needed: enough before as_of for indicators, then up to `until` (or today) for outcomes."""
    return as_of - timedelta(days=HISTORY_CALENDAR_DAYS), until or date.today()


def _scores(snapshot: Snapshot, weights: dict[str, float] | None = None) -> tuple[float, float, float, float]:
    r = snapshot.returns_pct
    momentum = calculate_momentum_score(r.get("6m"), r.get("3m"), r.get("1m"))
    volatility = float(
        calculate_volatility_score(
            beta=None,
            std_dev=snapshot.volatility_3m_pct,
            max_drawdown=snapshot.max_drawdown_6m_pct,
        )
    )
    trend = trend_score(snapshot)
    w = weights or SCORE_WEIGHTS
    composite = momentum * w["momentum"] + trend * w["trend"] + volatility * w["volatility"]
    return round(momentum, 1), round(trend, 1), round(volatility, 1), round(composite, 1)


def _outcomes(signal: str, entry: float, after: pd.DataFrame) -> list[Outcome]:
    outcomes = []
    for label, n in OUTCOME_HORIZONS.items():
        if len(after) < n:
            outcomes.append(Outcome(label, n, None, None, None, None))
            continue
        row = after.iloc[n - 1]
        ret = round((float(row["close"]) / entry - 1) * 100, 2)
        correct = (ret > 0) if signal in BULLISH else (ret < 0) if signal in BEARISH else None
        outcomes.append(
            Outcome(label, n, row["date"].date().isoformat(), round(float(row["close"]), 2), ret, correct)
        )
    return outcomes


def analyze_prices(
    symbol: str,
    as_of: date,
    prices: pd.DataFrame,
    until: date | None = None,
    profile: JudgmentProfile | None = None,
    forecast_days: int | None = None,
    ihsg_prices: pd.DataFrame | None = None,
    sector_prices: pd.DataFrame | None = None,
) -> BackdateResult:
    """Run the as-of analysis on daily prices that cover the date and what came after.

    With `until`, prices after that date are ignored, so outcomes and the
    "latest" return are measured from as_of up to `until`.

    The judgment profile (default: the active one) sets the score weights,
    signal thresholds, rules and stop loss / target.
    """
    if profile is None:
        from stockai.core.judgment import get_active_profile

        profile = get_active_profile()
    weights = profile.weight_fractions
    if prices.empty:
        raise BackdateError(f"Tidak ada data harga untuk {symbol}.")
    prices = prices.sort_values("date").reset_index(drop=True)
    if until is not None:
        prices = prices[prices["date"] < pd.Timestamp(until) + pd.Timedelta(days=1)].reset_index(drop=True)
    cutoff = pd.Timestamp(as_of) + pd.Timedelta(days=1)
    before = prices[prices["date"] < cutoff]
    after = prices[prices["date"] >= cutoff]

    if len(before) < MIN_BARS:
        raise BackdateError(
            f"Data {symbol} sebelum {as_of} cuma {len(before)} hari bursa (minimal {MIN_BARS})."
        )

    snapshot = compute_snapshot(before)
    momentum, trend, volatility, composite = _scores(snapshot, weights)
    earlier = before.iloc[:-SCORE_TREND_LOOKBACK]
    composite_before = _scores(compute_snapshot(earlier), weights)[3] if len(earlier) >= MIN_BARS else None

    sig = SignalGenerator.from_profile(profile).generate_signal(
        symbol=symbol,
        current_score=composite,
        current_price=snapshot.close,
        previous_score=composite_before,
        momentum_score=momentum,
        rsi=snapshot.rsi_14,
    )
    signal = sig.signal_type.value
    trading_date = before["date"].iloc[-1].date()
    forecast = _forecast(before, forecast_days, ihsg_prices, sector_prices)

    month_after = after.head(OUTCOME_HORIZONS["1 bulan"])
    latest = prices.iloc[-1]
    notes = ["Fundamental (PE, PBV, ROE) tidak dipakai: Yahoo hanya punya nilai hari ini."]
    if trading_date != as_of:
        notes.append(f"{as_of} bukan hari bursa; dipakai penutupan {trading_date}.")
    if snapshot.sma_200 is None:
        notes.append("Histori < 200 hari bursa, SMA200 tidak dihitung.")
    if until is not None:
        notes.append(f"Hasil dihitung sampai {latest['date'].date().isoformat()} (batas {until}).")

    return BackdateResult(
        symbol=symbol,
        as_of_date=as_of.isoformat(),
        trading_date=trading_date.isoformat(),
        snapshot=snapshot,
        scores=Scores(momentum, trend, volatility, composite, composite_before),
        signal=signal,
        signal_confidence=round(sig.confidence, 1),
        signal_reasons=[r.value for r in sig.reasons],
        stop_loss=sig.stop_loss_suggested,
        target=sig.target_suggested,
        outcomes=_outcomes(signal, snapshot.close, after),
        latest_date=latest["date"].date().isoformat(),
        latest_close=round(float(latest["close"]), 2),
        return_to_latest_pct=round((float(latest["close"]) / snapshot.close - 1) * 100, 2),
        max_gain_1m_pct=round((month_after["high"].max() / snapshot.close - 1) * 100, 2) if not month_after.empty else None,
        max_drawdown_1m_pct=round((month_after["low"].min() / snapshot.close - 1) * 100, 2) if not month_after.empty else None,
        notes=notes,
        until_date=until.isoformat() if until else None,
        profile={k: v for k, v in profile.to_dict().items() if k not in ("description", "builtin", "modified")},
        forecast=forecast,
    )


def _forecast(
    before: pd.DataFrame,
    days: int | None,
    ihsg_prices: pd.DataFrame | None = None,
    sector_prices: pd.DataFrame | None = None,
) -> dict[str, Any] | None:
    """The forecast (default 7 trading days) as of the analysis date, or None when history is too short."""
    from stockai.core.forecast import DEFAULT_HORIZON, ForecastError, forecast_prices

    try:
        return forecast_prices(
            before, horizon=days or DEFAULT_HORIZON,
            ihsg_prices=ihsg_prices,
            sector_prices=sector_prices,
        ).to_dict()
    except ForecastError as e:
        logger.info("No forecast for this analysis: %s", e)
        return None


def load_ihsg_prices() -> pd.DataFrame:
    """Cached five-year IHSG history for as-of market-context features."""
    with _ihsg_history_lock:
        cached = _ihsg_history_cache.get("data")
        if cached is not None and time.time() - _ihsg_history_cache["at"] < 6 * 60 * 60:
            return cached.copy()
        try:
            from stockai.data.sources.yahoo import YahooFinanceSource

            snapshot = YahooFinanceSource().get_index_snapshot("^JKSE", period="5y")
            history = pd.DataFrame((snapshot or {}).get("history", []))
            if not history.empty:
                history["date"] = pd.to_datetime(history["date"])
                _ihsg_history_cache.update(at=time.time(), data=history)
                return history.copy()
        except Exception as exc:
            logger.warning("Could not load IHSG context for statistical forecast: %s", exc)
        return pd.DataFrame(columns=["date", "close"])


def load_prices(symbol: str, as_of: date, until: date | None = None) -> pd.DataFrame:
    """Daily prices around as_of (via the local price store, so they are saved)."""
    from stockai.data.sources.yahoo import YahooFinanceSource

    start, end = history_window(as_of, until)
    return YahooFinanceSource().get_price_history(
        symbol,
        start=datetime(start.year, start.month, start.day),
        end=datetime(end.year, end.month, end.day),
    )


def run_backdate(
    symbol: str,
    as_of: date,
    until: date | None = None,
    profile: JudgmentProfile | None = None,
    forecast_days: int | None = None,
) -> BackdateResult:
    symbol = symbol.strip().upper()
    if not symbol.isalnum() or len(symbol) > 10:
        raise BackdateError(f"Kode saham tidak valid: {symbol!r}")
    validate_as_of(as_of)
    validate_until(as_of, until)
    return analyze_prices(
        symbol, as_of, load_prices(symbol, as_of, until), until, profile, forecast_days,
        ihsg_prices=load_ihsg_prices(),
    )
