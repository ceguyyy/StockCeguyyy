"""Historical cash dividends for the dividend seasonality view."""

from __future__ import annotations

import logging
import re
import threading
import time
from typing import Any

from fastapi import APIRouter, HTTPException

logger = logging.getLogger(__name__)
dividend_api_router = APIRouter(tags=["dividends"])

_CACHE_TTL_SECONDS = 6 * 60 * 60
_cache_lock = threading.Lock()
_cache: dict[str, dict[str, Any]] = {}


@dividend_api_router.get("/dividends/{symbol}")
def get_dividend_history(symbol: str) -> dict[str, Any]:
    """Return historical per-share cash dividend events for one IDX issuer."""
    symbol = symbol.strip().upper()
    if not re.fullmatch(r"[A-Z0-9]{2,10}", symbol):
        raise HTTPException(status_code=422, detail="Kode saham tidak valid.")

    now = time.time()
    with _cache_lock:
        cached = _cache.get(symbol)
        if cached and now - cached["cached_at"] < _CACHE_TTL_SECONDS:
            from stockai.data.usage import get_usage_tracker

            get_usage_tracker().record("yahoo", "cache")
            return cached["data"]

    from stockai.data.sources.yahoo import YahooFinanceSource

    try:
        dividends = YahooFinanceSource().get_dividends(symbol)
    except Exception as exc:
        logger.warning("Dividend history fetch failed for %s: %s", symbol, exc)
        raise HTTPException(status_code=502, detail="Riwayat dividen belum dapat dimuat dari Yahoo Finance.") from exc

    events = []
    if not dividends.empty:
        for row in dividends.itertuples(index=False):
            events.append({
                "date": row.date.date().isoformat() if hasattr(row.date, "date") else str(row.date)[:10],
                "amount": round(float(row.dividend), 4),
            })
    events.sort(key=lambda item: item["date"])
    result = {
        "symbol": symbol,
        "events": events,
        "source": "Yahoo Finance",
        "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    with _cache_lock:
        _cache[symbol] = {"cached_at": time.time(), "data": result}
    return result
