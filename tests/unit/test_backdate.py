"""Tests for backdate analysis (as-of-date analysis + what happened next)."""

from datetime import date, timedelta

import numpy as np
import pandas as pd
import pytest

from stockai.core.backdate import analysis as bd
from stockai.core.backdate.indicators import compute_snapshot, rsi, trend_score

AS_OF = date(2025, 6, 30)  # Monday


def make_prices(end: date, days: int = 400, start_price: float = 1000.0, drift: float = 0.001, seed: int = 1) -> pd.DataFrame:
    dates = pd.bdate_range(end=end, periods=days)
    rng = np.random.default_rng(seed)
    close = start_price * np.cumprod(1 + drift + rng.normal(0, 0.01, len(dates)))
    return pd.DataFrame({
        "symbol": "TEST",
        "date": dates,
        "open": close * 0.995,
        "high": close * 1.01,
        "low": close * 0.99,
        "close": close,
        "volume": rng.integers(1_000_000, 2_000_000, len(dates)),
    })


def with_future(before: pd.DataFrame, future_days: int, drift: float) -> pd.DataFrame:
    last = before["close"].iloc[-1]
    dates = pd.bdate_range(start=before["date"].iloc[-1] + pd.Timedelta(days=1), periods=future_days)
    close = last * np.cumprod(np.full(future_days, 1 + drift))
    after = pd.DataFrame({
        "symbol": "TEST", "date": dates, "open": close, "high": close * 1.01,
        "low": close * 0.99, "close": close, "volume": 1_500_000,
    })
    return pd.concat([before, after], ignore_index=True)


# ---------- indicators ----------

def test_rsi_bounds_and_extremes():
    up = pd.Series(np.arange(1, 40, dtype=float))
    assert rsi(up).iloc[-1] == 100.0
    down = pd.Series(np.arange(40, 1, -1, dtype=float))
    assert rsi(down).iloc[-1] < 1


def test_snapshot_returns_and_levels():
    df = make_prices(AS_OF, days=300, drift=0.0)
    snap = compute_snapshot(df)
    close = df["close"]
    assert snap.close == round(close.iloc[-1], 2)
    assert snap.returns_pct["1m"] == round((close.iloc[-1] / close.iloc[-22] - 1) * 100, 2)
    assert snap.high_52w == round(close.tail(252).max(), 2)
    assert snap.sma_200 is not None and snap.bars_used == 300


def test_snapshot_short_history_skips_long_indicators():
    snap = compute_snapshot(make_prices(AS_OF, days=40))
    assert snap.sma_200 is None
    assert snap.returns_pct["6m"] is None
    assert snap.rsi_14 is not None


def test_trend_score_uptrend_beats_downtrend():
    up = compute_snapshot(make_prices(AS_OF, drift=0.003))
    down = compute_snapshot(make_prices(AS_OF, drift=-0.003))
    assert trend_score(up) > trend_score(down)


# ---------- analysis ----------

def test_future_prices_do_not_change_the_analysis():
    before = make_prices(AS_OF)
    rally = bd.analyze_prices("TEST", AS_OF, with_future(before, 130, 0.01))
    crash = bd.analyze_prices("TEST", AS_OF, with_future(before, 130, -0.01))

    assert rally.snapshot == crash.snapshot
    assert rally.scores == crash.scores
    assert rally.signal == crash.signal
    assert rally.outcomes != crash.outcomes


def test_outcomes_and_signal_verdicts():
    before = make_prices(AS_OF, drift=0.004)  # strong uptrend -> bullish-ish signal
    result = bd.analyze_prices("TEST", AS_OF, with_future(before, 30, 0.01))

    one_week = result.outcomes[0]
    assert one_week.horizon == "1 minggu"
    assert one_week.return_pct == pytest.approx(((1.01 ** 5) - 1) * 100, abs=0.01)
    if result.signal in bd.BULLISH:
        assert one_week.signal_correct is True
    elif result.signal in bd.BEARISH:
        assert one_week.signal_correct is False
    else:
        assert one_week.signal_correct is None
    # Only 30 days after: 3 and 6 months have not passed yet.
    assert result.outcomes[2].return_pct is None and result.outcomes[2].date is None
    assert result.max_gain_1m_pct > 0


def test_weekend_date_uses_previous_trading_day():
    saturday = date(2025, 6, 28)
    prices = with_future(make_prices(date(2025, 6, 27)), 10, 0.0)
    result = bd.analyze_prices("TEST", saturday, prices)

    assert result.trading_date == "2025-06-27"
    assert result.as_of_date == "2025-06-28"
    assert any("bukan hari bursa" in n for n in result.notes)


def test_too_little_history_is_an_error():
    with pytest.raises(bd.BackdateError):
        bd.analyze_prices("TEST", AS_OF, make_prices(AS_OF, days=10))
    with pytest.raises(bd.BackdateError):
        bd.analyze_prices("TEST", AS_OF, pd.DataFrame())


def test_validate_as_of():
    today = date(2025, 7, 1)
    assert bd.validate_as_of(date(2025, 6, 30), today) == date(2025, 6, 30)
    with pytest.raises(bd.BackdateError):
        bd.validate_as_of(today + timedelta(days=1), today)
    with pytest.raises(bd.BackdateError):
        bd.validate_as_of(date(1999, 1, 1), today)


def test_run_backdate_rejects_bad_symbol():
    with pytest.raises(bd.BackdateError):
        bd.run_backdate("BB CA;", AS_OF)


def test_run_backdate_loads_window_around_date(monkeypatch):
    seen = {}

    def fake_history(self, symbol, period="1mo", interval="1d", start=None, end=None):
        seen.update(symbol=symbol, start=start.date(), end=end.date())
        return with_future(make_prices(AS_OF), 20, 0.0)

    monkeypatch.setattr("stockai.data.sources.yahoo.YahooFinanceSource.get_price_history", fake_history)
    result = bd.run_backdate("test", AS_OF)

    assert result.symbol == "TEST"
    assert seen["start"] == AS_OF - timedelta(days=bd.HISTORY_CALENDAR_DAYS)
    assert seen["end"] == date.today()


# ---------- AI ----------

def test_ai_prompt_contains_no_future_information():
    from stockai.core.backdate.ai import build_prompt

    before = make_prices(AS_OF)
    result = bd.analyze_prices("TEST", AS_OF, with_future(before, 130, 0.02))
    prompt = build_prompt(result)

    assert result.trading_date in prompt
    assert str(result.latest_close) not in prompt
    assert result.latest_date not in prompt
    for outcome in result.outcomes:
        if outcome.date:
            assert outcome.date not in prompt
    assert "return_to_latest" not in prompt and "outcomes" not in prompt


def test_summarize_requires_configured_llm(monkeypatch):
    from stockai.config import get_settings
    from stockai.core.backdate.ai import summarize
    from stockai.llm import LLMNotConfiguredError

    monkeypatch.setenv("STOCKAI_LLM_PROVIDER", "9router")
    monkeypatch.setenv("STOCKAI_MODEL", "")
    get_settings.cache_clear()
    result = bd.analyze_prices("TEST", AS_OF, make_prices(AS_OF))
    with pytest.raises(LLMNotConfiguredError):
        summarize(result)


# ---------- save / history ----------

@pytest.fixture
def prices_loaded(monkeypatch):
    monkeypatch.setattr(bd, "load_prices", lambda symbol, as_of: with_future(make_prices(as_of), 40, 0.002))


def test_analyze_and_save_with_ai(temp_db, prices_loaded, monkeypatch):
    from stockai.core import backdate
    from stockai.core.backdate.ai import AISummary

    monkeypatch.setattr("stockai.core.backdate.ai.summarize", lambda r: AISummary("**Kondisi** oke", "cc/test"))
    saved, ai_error = backdate.analyze_and_save("TEST", AS_OF, with_ai=True)

    assert ai_error is None
    assert saved.ai_summary == "**Kondisi** oke" and saved.ai_model == "cc/test"
    assert saved.result["symbol"] == "TEST"
    assert backdate.get_analysis(saved.id).result == saved.result


def test_ai_failure_still_saves_numbers(temp_db, prices_loaded, monkeypatch):
    from stockai.core import backdate

    def boom(result):
        raise RuntimeError("401 bad key")

    monkeypatch.setattr("stockai.core.backdate.ai.summarize", boom)
    saved, ai_error = backdate.analyze_and_save("TEST", AS_OF, with_ai=True)

    assert ai_error == "401 bad key"
    assert saved.ai_summary is None
    assert backdate.list_analyses()[0].id == saved.id


def test_history_newest_first_and_filtered(temp_db, prices_loaded):
    from stockai.core import backdate

    a, _ = backdate.analyze_and_save("AAAA", AS_OF, with_ai=False)
    b, _ = backdate.analyze_and_save("BBBB", AS_OF - timedelta(days=30), with_ai=False)

    assert [x.id for x in backdate.list_analyses()] == [b.id, a.id]
    assert [x.symbol for x in backdate.list_analyses("aaaa")] == ["AAAA"]
    assert backdate.get_analysis(9999) is None
