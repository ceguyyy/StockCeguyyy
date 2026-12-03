"""Local store for daily stock prices.

Daily OHLCV fetched from Yahoo is saved in SQLite (``stock_prices``) and the
covered date range per symbol is tracked in ``price_coverage``. A later request
for dates inside that range is answered locally; only the missing edges are
fetched. The current day is never marked as covered, so a trading day that is
still in progress is fetched again next time.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Callable

import pandas as pd
from sqlalchemy import delete, func, select

from stockai.data.database import init_database, session_scope
from stockai.data.models import PriceCoverage, Stock, StockPrice

logger = logging.getLogger(__name__)

PRICE_COLUMNS = ["symbol", "date", "open", "high", "low", "close", "volume"]

# Fetches daily prices for [start, end] inclusive. Must raise on failure
# (an empty frame means "no trading data in that range", not an error).
FetchFn = Callable[[str, date, date], pd.DataFrame]


@dataclass(frozen=True)
class StoredSymbol:
    """Summary of what is stored locally for one symbol."""

    symbol: str
    start_date: date
    end_date: date
    rows: int
    updated_at: datetime | None


def _to_dt(d: date) -> datetime:
    return datetime(d.year, d.month, d.day)


def _missing_ranges(
    start: date, end: date, covered: tuple[date, date] | None
) -> list[tuple[date, date]]:
    """Date ranges in [start, end] that are not inside the covered range."""
    if start > end:
        return []
    if covered is None:
        return [(start, end)]
    cov_start, cov_end = covered
    ranges = []
    # Both sides fill up to the covered range, so coverage never has holes.
    if start < cov_start:
        ranges.append((start, cov_start - timedelta(days=1)))
    if end > cov_end:
        # Start right after coverage so the covered range stays contiguous.
        ranges.append((max(start, cov_end + timedelta(days=1)), end))
    return [(a, b) for a, b in ranges if a <= b]


class PriceStore:
    """Read-through store for daily prices."""

    def __init__(self, today: Callable[[], date] = date.today):
        self._today = today
        init_database()

    # ---------- public API ----------

    def get_daily(self, symbol: str, start: date, end: date, fetch: FetchFn) -> pd.DataFrame:
        """Daily prices for [start, end] inclusive, fetching only what is not stored yet."""
        symbol = symbol.upper()
        today = self._today()
        end = min(end, today)
        if start > end:
            return pd.DataFrame(columns=PRICE_COLUMNS)

        gaps = _missing_ranges(start, end, self._coverage(symbol))
        if not gaps:
            from stockai.data.usage import CACHE, get_usage_tracker

            get_usage_tracker().record("yahoo", CACHE)
        for gap_start, gap_end in gaps:
            fetched = fetch(symbol, gap_start, gap_end)
            self._save(symbol, fetched)
            # Never mark today as covered: its candle can still change.
            covered_end = min(gap_end, today - timedelta(days=1))
            if covered_end >= gap_start:
                self._extend_coverage(symbol, gap_start, covered_end)
            logger.info("Fetched %s %s..%s (%d rows)", symbol, gap_start, gap_end, len(fetched))

        return self._load(symbol, start, end)

    def list_symbols(self) -> list[StoredSymbol]:
        """What is stored locally, per symbol."""
        with session_scope() as session:
            counts = dict(
                session.execute(
                    select(Stock.symbol, func.count(StockPrice.id))
                    .join(StockPrice, StockPrice.stock_id == Stock.id)
                    .group_by(Stock.symbol)
                ).all()
            )
            coverages = session.scalars(select(PriceCoverage).order_by(PriceCoverage.symbol)).all()
            return [
                StoredSymbol(
                    symbol=c.symbol,
                    start_date=c.start_date.date(),
                    end_date=c.end_date.date(),
                    rows=counts.get(c.symbol, 0),
                    updated_at=c.updated_at,
                )
                for c in coverages
            ]

    def clear(self, symbol: str | None = None) -> int:
        """Delete stored prices for one symbol (or all). Returns rows deleted."""
        with session_scope() as session:
            price_query = delete(StockPrice)
            coverage_query = delete(PriceCoverage)
            if symbol:
                stock_id = session.scalar(select(Stock.id).where(Stock.symbol == symbol.upper()))
                if stock_id is None:
                    return 0
                price_query = price_query.where(StockPrice.stock_id == stock_id)
                coverage_query = coverage_query.where(PriceCoverage.symbol == symbol.upper())
            deleted = session.execute(price_query).rowcount or 0
            session.execute(coverage_query)
            return deleted

    # ---------- internals ----------

    def _coverage(self, symbol: str) -> tuple[date, date] | None:
        with session_scope() as session:
            cov = session.scalar(select(PriceCoverage).where(PriceCoverage.symbol == symbol))
            return (cov.start_date.date(), cov.end_date.date()) if cov else None

    def _extend_coverage(self, symbol: str, start: date, end: date) -> None:
        with session_scope() as session:
            cov = session.scalar(select(PriceCoverage).where(PriceCoverage.symbol == symbol))
            if cov is None:
                session.add(PriceCoverage(symbol=symbol, start_date=_to_dt(start), end_date=_to_dt(end)))
                return
            cov.start_date = min(cov.start_date, _to_dt(start))
            cov.end_date = max(cov.end_date, _to_dt(end))
            cov.updated_at = datetime.utcnow()

    def _stock_id(self, session, symbol: str) -> int:
        stock_id = session.scalar(select(Stock.id).where(Stock.symbol == symbol))
        if stock_id is None:
            stock = Stock(symbol=symbol, name=symbol)
            session.add(stock)
            session.flush()
            stock_id = stock.id
        return stock_id

    def _save(self, symbol: str, df: pd.DataFrame) -> None:
        if df is None or df.empty:
            return
        with session_scope() as session:
            stock_id = self._stock_id(session, symbol)
            dates = [_to_dt(pd.Timestamp(d).date()) for d in df["date"]]
            existing = {
                p.date: p
                for p in session.scalars(
                    select(StockPrice).where(
                        StockPrice.stock_id == stock_id,
                        StockPrice.date.in_(dates),
                    )
                )
            }
            for day, row in zip(dates, df.itertuples(index=False)):
                values = {
                    "open": float(row.open),
                    "high": float(row.high),
                    "low": float(row.low),
                    "close": float(row.close),
                    "volume": int(row.volume) if pd.notna(row.volume) else 0,
                }
                if any(pd.isna(v) for v in values.values()):
                    continue
                if day in existing:
                    for key, value in values.items():
                        setattr(existing[day], key, value)
                else:
                    session.add(StockPrice(stock_id=stock_id, date=day, **values))

    def _load(self, symbol: str, start: date, end: date) -> pd.DataFrame:
        with session_scope() as session:
            rows = session.execute(
                select(StockPrice.date, StockPrice.open, StockPrice.high, StockPrice.low,
                       StockPrice.close, StockPrice.volume)
                .join(Stock, Stock.id == StockPrice.stock_id)
                .where(
                    Stock.symbol == symbol,
                    StockPrice.date >= _to_dt(start),
                    StockPrice.date <= _to_dt(end),
                )
                .order_by(StockPrice.date)
            ).all()
        df = pd.DataFrame(rows, columns=["date", "open", "high", "low", "close", "volume"])
        if df.empty:
            return pd.DataFrame(columns=PRICE_COLUMNS)
        for col in ("open", "high", "low", "close"):
            df[col] = df[col].astype(float)
        df["volume"] = df["volume"].astype("int64")
        df["date"] = pd.to_datetime(df["date"])
        df.insert(0, "symbol", symbol)
        return df[PRICE_COLUMNS]


_store: PriceStore | None = None


def get_price_store() -> PriceStore:
    global _store
    if _store is None:
        _store = PriceStore()
    return _store


def reset_price_store() -> None:
    """Forget the singleton (tests, or after the DB path changes)."""
    global _store
    _store = None
