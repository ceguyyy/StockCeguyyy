"""Quarterly financial statement comparison data."""

from __future__ import annotations

import logging
import re
import threading
import time
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

import pandas as pd
from fastapi import APIRouter, HTTPException

from stockai.data.sources.yahoo import YahooFinanceSource

logger = logging.getLogger(__name__)
financial_api_router = APIRouter(tags=["financials"])
_CACHE_TTL_SECONDS = 6 * 60 * 60
_cache_lock = threading.Lock()
_cache: dict[str, dict[str, Any]] = {}

_METRICS: dict[str, tuple[str, ...]] = {
    "revenue": ("total revenue", "operating revenue", "revenue"),
    "net_income": ("net income common stockholders", "net income", "net income from continuing operations"),
    "operating_cash_flow": ("operating cash flow", "cash flow from continuing operating activities", "net cash provided by operating activities"),
    "free_cash_flow": ("free cash flow",),
}


def _key(value: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value).casefold())


def _find_value(statement: pd.DataFrame, aliases: tuple[str, ...], period: Any) -> float | None:
    if statement.empty or period not in statement.columns:
        return None
    rows = {_key(label): label for label in statement.index}
    for alias in aliases:
        label = rows.get(_key(alias))
        if label is not None:
            value = statement.at[label, period]
            if pd.notna(value):
                return float(value)
    return None


def _to_period(value: Any) -> str | None:
    try:
        return pd.Timestamp(value).date().isoformat()
    except (TypeError, ValueError, OverflowError):
        return None


@financial_api_router.get("/stocks/{symbol}/financials/quarterly")
def quarterly_financials(symbol: str) -> dict[str, Any]:
    """Return up to 12 recent quarterly revenue, net income, and cash-flow rows.

    Data is sourced from Yahoo Finance and cached for six hours. Values use the
    source-provided units; unavailable statement fields are null.
    """
    code = symbol.strip().upper()
    if not re.fullmatch(r"[A-Z0-9]{2,10}", code):
        raise HTTPException(status_code=422, detail="Kode saham tidak valid.")

    now = time.time()
    with _cache_lock:
        cached = _cache.get(code)
        if cached and now - cached["at"] < _CACHE_TTL_SECONDS:
            from stockai.data.usage import get_usage_tracker

            get_usage_tracker().record("yahoo", "cache")
            return cached["data"]

        try:
            statements = YahooFinanceSource().get_quarterly_financials(code)
        except Exception as exc:
            logger.warning("Quarterly financial data fetch failed for %s: %s", code, exc)
            raise HTTPException(status_code=502, detail="Laporan keuangan kuartalan belum tersedia.") from exc

        period_columns: dict[str, Any] = {}
        for frame in statements.values():
            if not frame.empty:
                for column in frame.columns:
                    normalized = _to_period(column)
                    if normalized:
                        period_columns[normalized] = column

        quarters = []
        for period in sorted(period_columns)[-12:]:
            source_period = period_columns[period]
            row: dict[str, Any] = {"period": period}
            for metric, aliases in _METRICS.items():
                statement = "cash_flow" if metric in ("operating_cash_flow", "free_cash_flow") else "income_statement"
                row[metric] = _find_value(statements.get(statement, pd.DataFrame()), aliases, source_period)
            quarters.append(row)

        result = {
            "symbol": code,
            "quarters": quarters,
            "source": "Yahoo Finance",
            "updated_at": datetime.now(ZoneInfo("Asia/Jakarta")).isoformat(timespec="seconds"),
        }
        _cache[code] = {"at": time.time(), "data": result}
        return result
