"""Tests for the local daily price store."""

from datetime import date, timedelta

import pandas as pd
import pytest

from stockai.config import get_settings
from stockai.data import price_store as ps

TODAY = date(2025, 7, 10)  # a Thursday


def business_days(start: date, end: date) -> list[date]:
    return [d.date() for d in pd.bdate_range(start, end)]


def fake_prices(symbol: str, start: date, end: date, base: float = 1000.0) -> pd.DataFrame:
    days = business_days(start, end)
    return pd.DataFrame({
        "symbol": symbol,
        "date": pd.to_datetime(days),
        "open": [base + i for i in range(len(days))],
        "high": [base + i + 5 for i in range(len(days))],
        "low": [base + i - 5 for i in range(len(days))],
        "close": [base + i + 1 for i in range(len(days))],
        "volume": [1_000_000 + i for i in range(len(days))],
    })


class FakeYahoo:
    def __init__(self):
        self.calls: list[tuple[str, date, date]] = []

    def __call__(self, symbol: str, start: date, end: date) -> pd.DataFrame:
        self.calls.append((symbol, start, end))
        return fake_prices(symbol, start, end)


@pytest.fixture
def store(monkeypatch, temp_db):
    monkeypatch.setenv("STOCKAI_PRICE_STORE", "true")
    get_settings.cache_clear()
    ps.reset_price_store()
    return ps.PriceStore(today=lambda: TODAY)


def test_missing_ranges():
    cov = (date(2025, 3, 1), date(2025, 3, 31))
    assert ps._missing_ranges(date(2025, 3, 5), date(2025, 3, 20), cov) == []
    assert ps._missing_ranges(date(2025, 3, 5), date(2025, 4, 5), cov) == [(date(2025, 4, 1), date(2025, 4, 5))]
    # A request far before coverage fills the gap up to it, so coverage stays contiguous.
    assert ps._missing_ranges(date(2025, 1, 1), date(2025, 1, 10), cov) == [(date(2025, 1, 1), date(2025, 2, 28))]
    assert ps._missing_ranges(date(2025, 1, 1), date(2025, 1, 10), None) == [(date(2025, 1, 1), date(2025, 1, 10))]


def test_first_call_fetches_and_saves(store):
    yahoo = FakeYahoo()
    df = store.get_daily("bbca", date(2025, 6, 2), date(2025, 6, 13), yahoo)

    assert yahoo.calls == [("BBCA", date(2025, 6, 2), date(2025, 6, 13))]
    assert len(df) == 10
    assert list(df.columns) == ps.PRICE_COLUMNS
    assert df["close"].iloc[0] == 1001.0
    stored = store.list_symbols()
    assert [(s.symbol, s.start_date, s.end_date, s.rows) for s in stored] == [
        ("BBCA", date(2025, 6, 2), date(2025, 6, 13), 10)
    ]


def test_second_call_inside_coverage_uses_local_only(store):
    yahoo = FakeYahoo()
    store.get_daily("BBCA", date(2025, 6, 2), date(2025, 6, 30), yahoo)
    yahoo.calls.clear()

    df = store.get_daily("BBCA", date(2025, 6, 9), date(2025, 6, 20), yahoo)

    assert yahoo.calls == []
    assert df["date"].min() == pd.Timestamp("2025-06-09")
    assert df["date"].max() == pd.Timestamp("2025-06-20")


def test_only_missing_edges_are_fetched(store):
    yahoo = FakeYahoo()
    store.get_daily("BBCA", date(2025, 6, 2), date(2025, 6, 13), yahoo)
    yahoo.calls.clear()

    store.get_daily("BBCA", date(2025, 5, 26), date(2025, 6, 20), yahoo)

    assert yahoo.calls == [
        ("BBCA", date(2025, 5, 26), date(2025, 6, 1)),
        ("BBCA", date(2025, 6, 14), date(2025, 6, 20)),
    ]
    assert store.list_symbols()[0].rows == 20


def test_today_is_never_marked_covered(store):
    yahoo = FakeYahoo()
    store.get_daily("BBCA", TODAY - timedelta(days=10), TODAY, yahoo)
    assert store.list_symbols()[0].end_date == TODAY - timedelta(days=1)
    yahoo.calls.clear()

    store.get_daily("BBCA", TODAY - timedelta(days=5), TODAY, yahoo)

    assert yahoo.calls == [("BBCA", TODAY, TODAY)]  # only today's candle again


def test_refetch_updates_existing_rows(store):
    store.get_daily("BBCA", TODAY - timedelta(days=3), TODAY, FakeYahoo())

    def changed(symbol, start, end):
        return fake_prices(symbol, start, end, base=2000.0)

    df = store.get_daily("BBCA", TODAY, TODAY, changed)
    assert df["close"].iloc[-1] == 2001.0  # today's row replaced, not duplicated
    assert (df["date"] == pd.Timestamp(TODAY)).sum() == 1


def test_fetch_failure_does_not_mark_coverage(store):
    def broken(symbol, start, end):
        raise ConnectionError("offline")

    with pytest.raises(ConnectionError):
        store.get_daily("BBCA", date(2025, 6, 2), date(2025, 6, 13), broken)
    assert store.list_symbols() == []


def test_empty_range_is_covered(store):
    def nothing(symbol, start, end):
        return pd.DataFrame()

    df = store.get_daily("BBCA", date(2025, 6, 7), date(2025, 6, 8), nothing)  # weekend
    assert df.empty
    assert store.list_symbols()[0].start_date == date(2025, 6, 7)


def test_future_end_is_capped_to_today(store):
    yahoo = FakeYahoo()
    store.get_daily("BBCA", TODAY - timedelta(days=2), TODAY + timedelta(days=30), yahoo)
    assert yahoo.calls[0][2] == TODAY


def test_clear_one_symbol(store):
    store.get_daily("BBCA", date(2025, 6, 2), date(2025, 6, 6), FakeYahoo())
    store.get_daily("TLKM", date(2025, 6, 2), date(2025, 6, 6), FakeYahoo())

    assert store.clear("bbca") == 5
    assert [s.symbol for s in store.list_symbols()] == ["TLKM"]
    assert store.clear("NOPE") == 0


def test_yahoo_source_uses_store_and_falls_back(store, monkeypatch):
    from stockai.data.sources.yahoo import YahooFinanceSource

    source = YahooFinanceSource()
    yahoo = FakeYahoo()
    monkeypatch.setattr(source, "_fetch_daily_raw", yahoo)
    real_today_store = ps.PriceStore()  # get_price_history works from the real date
    monkeypatch.setattr(ps, "get_price_store", lambda: real_today_store)

    df = source.get_price_history("BBCA", period="1mo")
    assert not df.empty and len(yahoo.calls) == 1
    again = source.get_price_history("BBCA", period="1mo")
    assert again.iloc[:-1].equals(df.iloc[:-1])  # past days identical, from local
    # Second call is served locally; only today's (unfinished) candle is asked again.
    assert len(yahoo.calls) == 2
    assert yahoo.calls[1][1] == yahoo.calls[1][2] == date.today()

    # Store broken -> direct Yahoo path is used instead of failing.
    def broken_store():
        raise RuntimeError("db locked")

    monkeypatch.setattr(ps, "get_price_store", broken_store)
    called = {}

    class FakeTicker:
        def __init__(self, symbol):
            called["symbol"] = symbol

        def history(self, **kwargs):
            return pd.DataFrame()

    monkeypatch.setattr("stockai.data.sources.yahoo.yf.Ticker", FakeTicker)
    assert source.get_price_history("BBCA", period="1mo").empty
    assert called["symbol"] == "BBCA.JK"


def test_yahoo_source_skips_store_when_disabled(monkeypatch):
    from stockai.data.sources.yahoo import YahooFinanceSource

    monkeypatch.setenv("STOCKAI_PRICE_STORE", "false")
    get_settings.cache_clear()
    monkeypatch.setattr(ps, "get_price_store", lambda: pytest.fail("store must not be used"))

    class FakeTicker:
        def __init__(self, symbol):
            pass

        def history(self, **kwargs):
            return pd.DataFrame()

    monkeypatch.setattr("stockai.data.sources.yahoo.yf.Ticker", FakeTicker)
    assert YahooFinanceSource().get_price_history("BBCA").empty
