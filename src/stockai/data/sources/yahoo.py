"""Yahoo Finance Data Source for Indonesian Stocks.

Fetches stock data from Yahoo Finance with .JK suffix for IDX stocks.
"""

import logging
import warnings
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any

import pandas as pd
import yfinance as yf

from stockai.data.usage import get_usage_tracker

logger = logging.getLogger(__name__)


USAGE_SOURCE = "yahoo"


def _track():
    """Count one network request to Yahoo (see stockai.data.usage)."""
    return get_usage_tracker().track(USAGE_SOURCE)


class YahooFinanceSource:
    """Data source for Indonesian stocks via Yahoo Finance.

    Indonesian stocks use the .JK suffix (Jakarta Stock Exchange).
    Example: BBCA.JK, TLKM.JK, BBRI.JK
    """

    IDX_SUFFIX = ".JK"

    def __init__(self):
        """Initialize Yahoo Finance source."""
        self._cache: dict[str, Any] = {}

    def _get_ticker_symbol(self, symbol: str) -> str:
        """Convert symbol to Yahoo Finance format.

        Args:
            symbol: Stock symbol (e.g., BBCA)

        Returns:
            Yahoo Finance symbol (e.g., BBCA.JK)
        """
        symbol = symbol.upper().strip()
        if not symbol.endswith(self.IDX_SUFFIX):
            return f"{symbol}{self.IDX_SUFFIX}"
        return symbol

    def _clean_symbol(self, symbol: str) -> str:
        """Remove .JK suffix from symbol.

        Args:
            symbol: Yahoo Finance symbol (e.g., BBCA.JK)

        Returns:
            Clean symbol (e.g., BBCA)
        """
        return symbol.upper().replace(self.IDX_SUFFIX, "").strip()

    def get_stock_info(self, symbol: str) -> dict[str, Any] | None:
        """Get detailed stock information.

        Args:
            symbol: Stock symbol (e.g., BBCA)

        Returns:
            Dictionary with stock info or None if not found
        """
        ticker_symbol = self._get_ticker_symbol(symbol)
        try:
            ticker = yf.Ticker(ticker_symbol)
            with _track():
                info = ticker.info

            if not info or info.get("regularMarketPrice") is None:
                logger.warning(f"No data found for {ticker_symbol}")
                return None

            return {
                "symbol": self._clean_symbol(symbol),
                "name": info.get("longName") or info.get("shortName", ""),
                "sector": info.get("sector", ""),
                "industry": info.get("industry", ""),
                "market_cap": info.get("marketCap"),
                "currency": info.get("currency", "IDR"),
                "exchange": info.get("exchange", "JKT"),
                "current_price": info.get("regularMarketPrice"),
                "previous_close": info.get("previousClose"),
                "open": info.get("open"),
                "day_high": info.get("dayHigh"),
                "day_low": info.get("dayLow"),
                "volume": info.get("volume"),
                "avg_volume": info.get("averageVolume"),
                "fifty_two_week_high": info.get("fiftyTwoWeekHigh"),
                "fifty_two_week_low": info.get("fiftyTwoWeekLow"),
                "pe_ratio": info.get("trailingPE"),
                "pb_ratio": info.get("priceToBook"),
                "dividend_yield": info.get("dividendYield"),
                "eps": info.get("trailingEps"),
                "total_revenue": info.get("totalRevenue"),
                "profit_margin": info.get("profitMargins"),
                "return_on_assets": info.get("returnOnAssets"),
                "return_on_equity": info.get("returnOnEquity"),
                "debt_to_equity": info.get("debtToEquity"),
                "beta": info.get("beta"),
                "website": info.get("website"),
                "description": info.get("longBusinessSummary", ""),
            }
        except Exception as e:
            logger.error(f"Error fetching info for {ticker_symbol}: {e}")
            return None

    # Calendar days per yfinance period, for turning a period into a start date.
    _PERIOD_DAYS = {
        "1d": 1, "5d": 7, "1mo": 31, "3mo": 92, "6mo": 183,
        "1y": 366, "2y": 731, "5y": 1827, "10y": 3653,
    }
    _MAX_HISTORY_START = date(1990, 1, 1)
    _MAX_EMPTY_GAP_DAYS = 10

    def _period_start(self, period: str, today: date) -> date | None:
        if period in self._PERIOD_DAYS:
            return today - timedelta(days=self._PERIOD_DAYS[period])
        if period == "ytd":
            return date(today.year, 1, 1)
        if period == "max":
            return self._MAX_HISTORY_START
        return None

    def _fetch_daily_raw(self, symbol: str, start: date, end: date) -> pd.DataFrame:
        """Daily OHLCV for [start, end] inclusive straight from Yahoo. Raises on failure."""
        from yfinance.exceptions import YFPricesMissingError

        ticker = yf.Ticker(self._get_ticker_symbol(symbol))
        try:
            with warnings.catch_warnings(), _track():
                warnings.simplefilter("ignore", DeprecationWarning)
                # yfinance treats `end` as exclusive.
                df = ticker.history(
                    start=start, end=end + timedelta(days=1), interval="1d",
                    auto_adjust=True, actions=True, raise_errors=True
                )
        except YFPricesMissingError:
            # A weekend/holiday-only range legitimately has no candles. A long
            # range without any is more likely a bad symbol: let it fail.
            if (end - start).days <= self._MAX_EMPTY_GAP_DAYS:
                return pd.DataFrame()
            raise
        return self._standardize_history(symbol, df)

    def _standardize_history(self, symbol: str, df: pd.DataFrame) -> pd.DataFrame:
        if df.empty:
            return pd.DataFrame()

        df = df.reset_index()
        df.columns = [c.lower().replace(" ", "_") for c in df.columns]

        if "date" in df.columns:
            df["date"] = pd.to_datetime(df["date"]).dt.tz_localize(None)

        df["symbol"] = self._clean_symbol(symbol)

        columns = ["symbol", "date", "open", "high", "low", "close", "volume"]
        if "stock_splits" in df.columns:
            split_ratio = pd.to_numeric(df["stock_splits"], errors="coerce").fillna(0).replace(0, 1)
            # Express earlier volumes in post-split share units so volume and
            # turnover features do not treat a split as a liquidity shock.
            future_split = split_ratio.iloc[::-1].cumprod().iloc[::-1] / split_ratio
            df["volume"] = pd.to_numeric(df["volume"], errors="coerce") * future_split
        if "adj_close" in df.columns:
            columns.append("adj_close")
        elif "adj close" in df.columns:
            df = df.rename(columns={"adj close": "adj_close"})
            columns.append("adj_close")

        available_cols = [c for c in columns if c in df.columns]
        return df[available_cols]

    def _get_daily_from_store(
        self, symbol: str, period: str, start: datetime | None, end: datetime | None
    ) -> pd.DataFrame | None:
        """Serve daily prices through the local store; None = store not usable here."""
        from stockai.config import get_settings

        if not get_settings().price_store:
            return None
        today = date.today()
        start_day = start.date() if isinstance(start, datetime) else start
        if start_day is None:
            start_day = self._period_start(period, today)
        if start_day is None:
            return None
        end_day = end.date() if isinstance(end, datetime) else (end or today)

        try:
            from stockai.data.price_store import get_price_store

            df = get_price_store().get_daily(symbol, start_day, end_day, self._fetch_daily_raw)
        except Exception as e:
            logger.warning(f"Local price store unavailable for {symbol}, fetching directly: {e}")
            return None
        if df.empty:
            logger.warning(f"No price history found for {self._get_ticker_symbol(symbol)}")
            return pd.DataFrame()
        return df.assign(symbol=self._clean_symbol(symbol))

    def get_price_history(
        self,
        symbol: str,
        period: str = "1mo",
        interval: str = "1d",
        start: datetime | None = None,
        end: datetime | None = None,
    ) -> pd.DataFrame:
        """Get historical price data (OHLCV).

        Daily data goes through the local price store: dates already fetched are
        read from SQLite and only missing dates are requested from Yahoo.

        Args:
            symbol: Stock symbol (e.g., BBCA)
            period: Time period (1d, 5d, 1mo, 3mo, 6mo, 1y, 2y, 5y, 10y, ytd, max)
            interval: Data interval (1m, 2m, 5m, 15m, 30m, 60m, 90m, 1h, 1d, 5d, 1wk, 1mo, 3mo)
            start: Start date (overrides period if provided)
            end: End date (defaults to today)

        Returns:
            DataFrame with OHLCV data
        """
        if interval == "1d":
            stored = self._get_daily_from_store(symbol, period, start, end)
            if stored is not None:
                return stored

        ticker_symbol = self._get_ticker_symbol(symbol)
        try:
            ticker = yf.Ticker(ticker_symbol)

            with _track():
                if start is not None:
                    df = ticker.history(start=start, end=end or datetime.now(), interval=interval, auto_adjust=True, actions=True)
                else:
                    df = ticker.history(period=period, interval=interval, auto_adjust=True, actions=True)

            if df.empty:
                logger.warning(f"No price history found for {ticker_symbol}")
                return pd.DataFrame()

            return self._standardize_history(symbol, df)

        except Exception as e:
            logger.error(f"Error fetching history for {ticker_symbol}: {e}")
            return pd.DataFrame()

    def get_current_price(self, symbol: str) -> dict[str, Any] | None:
        """Get current/latest price data.

        Args:
            symbol: Stock symbol (e.g., BBCA)

        Returns:
            Dictionary with current price data or None
        """
        ticker_symbol = self._get_ticker_symbol(symbol)
        try:
            ticker = yf.Ticker(ticker_symbol)
            with _track():
                info = ticker.info

            if not info or info.get("regularMarketPrice") is None:
                return None

            return {
                "symbol": self._clean_symbol(symbol),
                "price": info.get("regularMarketPrice"),
                "change": info.get("regularMarketChange"),
                "change_percent": info.get("regularMarketChangePercent"),
                "volume": info.get("regularMarketVolume"),
                "market_time": datetime.fromtimestamp(info.get("regularMarketTime", 0))
                if info.get("regularMarketTime")
                else None,
            }
        except Exception as e:
            logger.error(f"Error fetching current price for {ticker_symbol}: {e}")
            return None

    QUOTE_LOOKBACK = "10d"

    def get_daily_quotes(self, symbols: list[str]) -> dict[str, dict[str, Any]]:
        """Last close, previous close and volume for many symbols in one batch download.

        Uses the last bar with a valid close: Yahoo sometimes serves the newest
        bar with an empty close, so `date` says which day the price is from.
        Symbols without data are left out.
        """
        if not symbols:
            return {}
        tickers = {self._get_ticker_symbol(s): self._clean_symbol(s) for s in symbols}
        with warnings.catch_warnings(), _track():
            warnings.simplefilter("ignore")
            df = yf.download(
                " ".join(tickers),
                period=self.QUOTE_LOOKBACK,
                interval="1d",
                group_by="ticker",
                auto_adjust=False,
                progress=False,
                threads=True,
            )
        quotes: dict[str, dict[str, Any]] = {}
        if df.empty:
            return quotes
        for ticker, symbol in tickers.items():
            if ticker not in df.columns.get_level_values(0):
                continue
            bars = df[ticker].dropna(subset=["Close"])
            if bars.empty:
                continue
            last = bars.iloc[-1]
            prev = float(bars["Close"].iloc[-2]) if len(bars) > 1 else None
            close = float(last["Close"])
            quotes[symbol] = {
                "price": round(close, 2),
                "previous_close": None if prev is None else round(prev, 2),
                "change": None if prev is None else round(close - prev, 2),
                "change_percent": None if not prev else round((close / prev - 1) * 100, 2),
                "volume": int(last["Volume"]) if pd.notna(last["Volume"]) else None,
                "date": pd.Timestamp(bars.index[-1]).date().isoformat(),
            }
        return quotes

    def get_technical_snapshots(self, symbols: list[str], period: str = "1y") -> dict[str, dict[str, Any]]:
        """Fetch one batch of daily history and derive the latest screener metrics."""
        if not symbols:
            return {}
        tickers = {self._get_ticker_symbol(symbol): self._clean_symbol(symbol) for symbol in symbols}
        try:
            with warnings.catch_warnings(), _track():
                warnings.simplefilter("ignore")
                frame = yf.download(
                    list(tickers), period=period, interval="1d", group_by="ticker",
                    auto_adjust=False, progress=False, threads=True,
                )
        except Exception as exc:
            logger.warning("Yahoo technical screener batch failed: %s", exc)
            return {}
        if frame.empty:
            return {}

        snapshots: dict[str, dict[str, Any]] = {}
        for ticker, symbol in tickers.items():
            try:
                if isinstance(frame.columns, pd.MultiIndex):
                    level0 = frame.columns.get_level_values(0)
                    level1 = frame.columns.get_level_values(1)
                    part = frame[ticker] if ticker in level0 else frame.xs(ticker, axis=1, level=1) if ticker in level1 else pd.DataFrame()
                elif len(tickers) == 1:
                    part = frame
                else:
                    continue
                if part.empty or "Close" not in part:
                    continue
                close = pd.to_numeric(part["Close"], errors="coerce").dropna()
                if close.empty:
                    continue
                volume = pd.to_numeric(part.get("Volume", pd.Series(index=part.index, dtype=float)), errors="coerce")
                change = close.pct_change() * 100
                aligned_volume = volume.reindex(close.index)
                avg_turnover = (close * aligned_volume).tail(20).mean()
                delta = close.diff()
                gain = delta.clip(lower=0).ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
                loss = (-delta.clip(upper=0)).ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
                relative = gain / loss.replace(0, float("nan"))
                rsi = (100 - 100 / (1 + relative)).where(loss.ne(0), 100.0)
                rsi = rsi.where(gain.ne(0) | loss.ne(0), 50.0)
                last_date = pd.Timestamp(close.index[-1])
                latest = float(close.iloc[-1])
                snapshots[symbol] = {
                    "price": round(latest, 2),
                    "change_percent": round(float(change.iloc[-1]), 2) if pd.notna(change.iloc[-1]) else None,
                    "volume": int(aligned_volume.iloc[-1]) if pd.notna(aligned_volume.iloc[-1]) else None,
                    "avg_volume_20d": round(float(aligned_volume.tail(20).mean())) if aligned_volume.tail(20).notna().any() else None,
                    "avg_turnover_20d": round(float(avg_turnover), 2) if pd.notna(avg_turnover) else None,
                    "rsi_14": round(float(rsi.iloc[-1]), 2) if pd.notna(rsi.iloc[-1]) else None,
                    "ma20": round(float(close.tail(20).mean()), 2) if len(close) >= 20 else None,
                    "ma50": round(float(close.tail(50).mean()), 2) if len(close) >= 50 else None,
                    "ma200": round(float(close.tail(200).mean()), 2) if len(close) >= 200 else None,
                    "price_date": last_date.date().isoformat(),
                }
            except (KeyError, TypeError, ValueError, IndexError) as exc:
                logger.debug("Could not derive screener metrics for %s: %s", symbol, exc)
        return snapshots

    def get_index_snapshot(self, ticker: str = "^JKSE", period: str = "5y") -> dict[str, Any] | None:
        """Latest index quote and five years of daily OHLCV bars (default IHSG).

        Like get_daily_quotes, uses the last bar with a valid close. None when Yahoo has no data.
        """
        with warnings.catch_warnings(), _track():
            warnings.simplefilter("ignore")
            df = yf.download(ticker, period=period, interval="1d", auto_adjust=False, progress=False)
        if df.empty:
            return None
        if isinstance(df.columns, pd.MultiIndex):
            df = df.xs(ticker, axis=1, level=1) if ticker in df.columns.get_level_values(1) else df.droplevel(1, axis=1)
        bars = df.dropna(subset=["Close"])
        if bars.empty:
            return None
        last = bars.iloc[-1]
        close = float(last["Close"])
        prev = float(bars["Close"].iloc[-2]) if len(bars) > 1 else None
        # Keep the compact IHSG card's change aligned to its 3-month sparkline,
        # while returning the full five-year series for the detail chart.
        period_start = float(bars["Close"].iloc[max(0, len(bars) - 64)])

        def opt(value: Any) -> float | None:
            return round(float(value), 2) if pd.notna(value) else None

        return {
            "ticker": ticker,
            "price": round(close, 2),
            "previous_close": None if prev is None else round(prev, 2),
            "change": None if prev is None else round(close - prev, 2),
            "change_percent": None if not prev else round((close / prev - 1) * 100, 2),
            "open": opt(last.get("Open")),
            "high": opt(last.get("High")),
            "low": opt(last.get("Low")),
            "volume": int(last["Volume"]) if pd.notna(last.get("Volume")) else None,
            "date": pd.Timestamp(bars.index[-1]).date().isoformat(),
            "period_change_percent": round((close / period_start - 1) * 100, 2) if period_start else None,
            "history": [
                {
                    "date": pd.Timestamp(d).date().isoformat(),
                    "open": round(float(row["Open"]), 2) if pd.notna(row.get("Open")) else None,
                    "high": round(float(row["High"]), 2) if pd.notna(row.get("High")) else None,
                    "low": round(float(row["Low"]), 2) if pd.notna(row.get("Low")) else None,
                    "close": round(float(row["Close"]), 2),
                    "volume": int(row["Volume"]) if pd.notna(row.get("Volume")) else None,
                }
                for d, row in bars.iterrows()
            ],
        }

    def get_multiple_prices(self, symbols: list[str]) -> dict[str, dict[str, Any]]:
        """Get current prices for multiple stocks.

        Args:
            symbols: List of stock symbols

        Returns:
            Dictionary mapping symbols to price data
        """
        results = {}
        for symbol in symbols:
            price_data = self.get_current_price(symbol)
            if price_data:
                results[self._clean_symbol(symbol)] = price_data
        return results

    def get_dividends(self, symbol: str) -> pd.DataFrame:
        """Get dividend history.

        Args:
            symbol: Stock symbol

        Returns:
            DataFrame with dividend history
        """
        ticker_symbol = self._get_ticker_symbol(symbol)
        try:
            ticker = yf.Ticker(ticker_symbol)
            with _track():
                dividends = ticker.dividends

            if dividends.empty:
                return pd.DataFrame()

            df = dividends.reset_index()
            df.columns = ["date", "dividend"]
            df["symbol"] = self._clean_symbol(symbol)
            df["date"] = pd.to_datetime(df["date"]).dt.tz_localize(None)

            return df[["symbol", "date", "dividend"]]
        except Exception as e:
            logger.error(f"Error fetching dividends for {ticker_symbol}: {e}")
            return pd.DataFrame()

    def get_financials(self, symbol: str) -> dict[str, pd.DataFrame]:
        """Get financial statements.

        Args:
            symbol: Stock symbol

        Returns:
            Dictionary with income_statement, balance_sheet, cash_flow DataFrames
        """
        ticker_symbol = self._get_ticker_symbol(symbol)
        try:
            ticker = yf.Ticker(ticker_symbol)

            with _track():
                return {
                    "income_statement": ticker.income_stmt,
                    "balance_sheet": ticker.balance_sheet,
                    "cash_flow": ticker.cashflow,
                }
        except Exception as e:
            logger.error(f"Error fetching financials for {ticker_symbol}: {e}")
            return {
                "income_statement": pd.DataFrame(),
                "balance_sheet": pd.DataFrame(),
                "cash_flow": pd.DataFrame(),
            }

    def get_quarterly_financials(self, symbol: str) -> dict[str, pd.DataFrame]:
        """Get quarterly income, balance sheet, and cash flow statements."""
        ticker_symbol = self._get_ticker_symbol(symbol)
        ticker = yf.Ticker(ticker_symbol)
        statements = {
            "income_statement": "quarterly_income_stmt",
            "cash_flow": "quarterly_cash_flow",
        }
        results: dict[str, pd.DataFrame] = {}
        for name, property_name in statements.items():
            try:
                with _track():
                    results[name] = getattr(ticker, property_name)
            except Exception as e:
                logger.warning("Quarterly %s fetch failed for %s: %s", name, ticker_symbol, e)
                results[name] = pd.DataFrame()
        return results

    def validate_symbol(self, symbol: str) -> bool:
        """Check if a symbol exists and has data.

        Args:
            symbol: Stock symbol to validate

        Returns:
            True if symbol exists and has data
        """
        info = self.get_stock_info(symbol)
        return info is not None and info.get("current_price") is not None

    def search_stocks(self, query: str, limit: int = 10) -> list[dict[str, str]]:
        """Search for stocks by name or symbol.

        Uses local IDX stock database for fast fuzzy search,
        with fallback to Yahoo Finance for unlisted stocks.

        Args:
            query: Search query
            limit: Maximum results

        Returns:
            List of matching stocks
        """
        from stockai.data.listings import search_stocks as local_search

        # First: Try local database (fast, fuzzy search)
        local_results = local_search(query, limit=limit)
        if local_results:
            return [
                {
                    "symbol": r["symbol"],
                    "name": r["name"],
                    "sector": r.get("sector", ""),
                    "score": r.get("score", 1.0),
                }
                for r in local_results
            ]

        # Fallback: Try Yahoo Finance direct lookup
        try:
            info = self.get_stock_info(query)
            if info:
                return [
                    {
                        "symbol": info["symbol"],
                        "name": info["name"],
                        "sector": info.get("sector", ""),
                        "score": 1.0,
                    }
                ]
        except Exception as e:
            logger.debug(f"Yahoo search fallback failed: {e}")

        return []


# Convenience functions
def get_yahoo_source() -> YahooFinanceSource:
    """Get a Yahoo Finance data source instance."""
    return YahooFinanceSource()


def fetch_stock_data(symbol: str, period: str = "1mo") -> pd.DataFrame:
    """Quick function to fetch stock price history.

    Args:
        symbol: Stock symbol (e.g., BBCA)
        period: Time period

    Returns:
        DataFrame with OHLCV data
    """
    source = YahooFinanceSource()
    return source.get_price_history(symbol, period=period)
