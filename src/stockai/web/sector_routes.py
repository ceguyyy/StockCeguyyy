"""Stocks grouped by IDX-IC sector, with prices: GET /api/sectors.

The stock universe is the local listing (stockai.data.listings): IDX30, LQ45 and
other notable IDX stocks, not every listed company. Any other IDX code still
works on the Analyze page; it just is not in these cards.
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any
from urllib.parse import urljoin

import httpx
from fastapi import APIRouter, HTTPException, Query

logger = logging.getLogger(__name__)

sector_api_router = APIRouter(tags=["sectors"])

QUOTES_TTL_SECONDS = 5 * 60

# IDX-IC sector names (English, as in the listing) -> Indonesian labels used by IDX.
SECTOR_LABELS = {
    "Finance": "Keuangan",
    "Energy": "Energi",
    "Basic Materials": "Barang Baku",
    "Consumer Cyclicals": "Barang Konsumen Non-Primer",
    "Consumer Non-Cyclicals": "Barang Konsumen Primer",
    "Infrastructures": "Infrastruktur",
    "Property & Real Estate": "Properti & Real Estat",
    "Industrials": "Perindustrian",
    "Technology": "Teknologi",
    "Transportation & Logistics": "Transportasi & Logistik",
    "Healthcare": "Kesehatan",
}

_quotes_lock = threading.Lock()
_quotes_cache: dict[str, Any] = {"at": 0.0, "data": {}}

IDX_BASE = "https://www.idx.id"
IDX_PROFILES_URL = f"{IDX_BASE}/primary/ListedCompany/GetCompanyProfiles"
IDX_PROFILES_PAGE = f"{IDX_BASE}/id/perusahaan-tercatat/profil-perusahaan-tercatat/"
LISTINGS_TTL_SECONDS = 24 * 60 * 60
_listings_lock = threading.Lock()
_listings_cache: dict[str, Any] = {"at": 0.0, "data": []}
_universe_quotes_lock = threading.Lock()
_universe_quote_cache: dict[str, Any] = {"at": 0.0, "data": {}}


def _listed_companies() -> list[dict[str, Any]]:
    """Load the full share issuer directory from IDX and cache it for one day."""
    now = time.time()
    with _listings_lock:
        if _listings_cache["data"] and now - _listings_cache["at"] < LISTINGS_TTL_SECONDS:
            from stockai.data.usage import get_usage_tracker

            get_usage_tracker().record("idx", "cache")
            return _listings_cache["data"]
        try:
            from stockai.data.usage import get_usage_tracker

            with get_usage_tracker().track("idx"):
                response = httpx.get(
                    IDX_PROFILES_URL,
                    params={"start": 1, "length": 2000, "lang": "id-id", "search": ""},
                    headers={"Referer": IDX_PROFILES_PAGE, "Accept": "application/json", "User-Agent": "StockAI/1.0"},
                    timeout=25,
                )
                response.raise_for_status()
                payload = response.json()
            rows = payload.get("data", []) if isinstance(payload, dict) else []
            companies = []
            for row in rows:
                symbol = str(row.get("KodeEmiten") or "").strip().upper()
                name = str(row.get("NamaEmiten") or "").strip()
                logo_path = str(row.get("Logo") or "").strip()
                if not symbol or not name or row.get("EfekEmiten_Saham") is False:
                    continue
                companies.append({
                    "symbol": symbol,
                    "name": name,
                    "sector": str(row.get("Sektor") or "").strip() or None,
                    "industry": str(row.get("Industri") or "").strip() or None,
                    "listing_date": str(row.get("TanggalPencatatan") or "")[:10] or None,
                    "logo_url": urljoin(IDX_BASE, logo_path) if logo_path else None,
                })
            if not companies:
                raise ValueError("IDX returned an empty issuer list")
            _listings_cache.update(at=time.time(), data=companies)
            return companies
        except Exception as exc:
            logger.warning("IDX listed-company directory fetch failed: %s", exc)
            if _listings_cache["data"]:
                return _listings_cache["data"]
            raise HTTPException(status_code=502, detail="Daftar saham BEI sedang tidak tersedia.") from exc


def _universe_quotes(symbols: list[str]) -> dict[str, dict[str, Any]]:
    """Fetch only missing page quotes; reuse individual quotes for five minutes."""
    now = time.time()
    with _universe_quotes_lock:
        cached = _universe_quote_cache["data"]
        missing = [symbol for symbol in symbols if symbol not in cached or now - cached[symbol]["_fetched_at"] >= QUOTES_TTL_SECONDS]
        if missing:
            try:
                from stockai.data.sources.yahoo import YahooFinanceSource

                updated = YahooFinanceSource().get_daily_quotes(missing)
                fetched_at = time.time()
                for symbol in missing:
                    cached[symbol] = {**updated.get(symbol, {}), "_fetched_at": fetched_at}
                _universe_quote_cache.update(at=fetched_at, data=cached)
            except Exception as exc:
                logger.warning("IDX listed-stock page quotes failed: %s", exc)
        return {
            symbol: {key: value for key, value in cached[symbol].items() if key != "_fetched_at"}
            for symbol in symbols if symbol in cached
        }


@sector_api_router.get("/listed-stocks")
def list_all_listed_stocks(
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=10, le=100),
    search: str = Query("", max_length=80),
    sort: str = Query("symbol", pattern="^symbol$"),
    order: str = Query("asc", pattern="^(asc|desc)$"),
) -> dict[str, Any]:
    """All IDX-listed share issuers, with quotes fetched only for the visible page."""
    from stockai.data.listings import get_idx30_list, get_jii70_list, get_lq45_list

    companies = [dict(company) for company in _listed_companies()]
    query = search.strip().casefold()
    if query:
        companies = [
            company for company in companies
            if query in company["symbol"].casefold() or query in company["name"].casefold()
        ]

    idx30, lq45, jii70 = set(get_idx30_list()), set(get_lq45_list()), set(get_jii70_list())
    for company in companies:
        symbol = company["symbol"]
        company["indices"] = [name for name, members in (("IDX30", idx30), ("LQ45", lq45), ("JII70", jii70)) if symbol in members]

    reverse = order == "desc"
    companies.sort(key=lambda row: row.get("symbol") or "", reverse=reverse)

    total = len(companies)
    pages = max(1, (total + page_size - 1) // page_size)
    page = min(page, pages)
    start = (page - 1) * page_size
    page_companies = companies[start:start + page_size]
    quotes = _universe_quotes([company["symbol"] for company in page_companies])
    for company in page_companies:
        company.update(quotes.get(company["symbol"], {}))

    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "pages": pages,
        "source": "IDX",
        "source_url": IDX_PROFILES_PAGE,
        "stocks": page_companies,
    }


def _quotes(symbols: list[str], refresh: bool) -> tuple[dict[str, dict[str, Any]], float]:
    """Batch quotes, cached for QUOTES_TTL_SECONDS so the page does not hammer Yahoo."""
    from stockai.data.sources.yahoo import YahooFinanceSource

    with _quotes_lock:
        fresh = time.time() - _quotes_cache["at"] < QUOTES_TTL_SECONDS
        if fresh and not refresh and _quotes_cache["data"]:
            return _quotes_cache["data"], _quotes_cache["at"]
        try:
            data = YahooFinanceSource().get_daily_quotes(symbols)
        except Exception as e:
            logger.warning("Sector quotes failed: %s", e)
            # Serve the last good data rather than nothing.
            return _quotes_cache["data"], _quotes_cache["at"]
        _quotes_cache.update(at=time.time(), data=data)
        return data, _quotes_cache["at"]


_ihsg_lock = threading.Lock()
_ihsg_cache: dict[str, Any] = {"at": 0.0, "data": None}


@sector_api_router.get("/market/ihsg")
def market_ihsg(refresh: bool = Query(False, description="Ignore the 5-minute cache")) -> dict[str, Any]:
    """IHSG (Jakarta Composite, ^JKSE): last close, daily change and 3 months of closes."""
    from fastapi import HTTPException

    from stockai.data.sources.yahoo import YahooFinanceSource

    with _ihsg_lock:
        fresh = time.time() - _ihsg_cache["at"] < QUOTES_TTL_SECONDS
        if fresh and not refresh and _ihsg_cache["data"]:
            return _ihsg_cache["data"]
        try:
            data = YahooFinanceSource().get_index_snapshot("^JKSE")
        except Exception as e:
            logger.warning("IHSG fetch failed: %s", e)
            data = None
        if data is None:
            if _ihsg_cache["data"]:
                return _ihsg_cache["data"]  # serve the last good snapshot
            raise HTTPException(status_code=503, detail="Data IHSG belum tersedia dari Yahoo Finance")
        _ihsg_cache.update(at=time.time(), data=data)
        return data


def _avg(values: list[float]) -> float | None:
    return round(sum(values) / len(values), 2) if values else None


@sector_api_router.get("/sectors")
def list_sectors(
    prices: bool = Query(True, description="Include last close and daily change"),
    refresh: bool = Query(False, description="Ignore the 5-minute price cache"),
) -> dict[str, Any]:
    """All IDX-listed share issuers grouped by sector, with available prices."""
    from datetime import datetime, timezone

    from stockai.data.listings import ALL_IDX_STOCKS, get_idx30_list, get_jii70_list, get_lq45_list

    listed = _listed_companies()
    idx30, lq45, jii70 = set(get_idx30_list()), set(get_lq45_list()), set(get_jii70_list())
    quotes, fetched_at = _quotes([s["symbol"] for s in ALL_IDX_STOCKS], refresh) if prices else ({}, 0.0)

    groups: dict[str, list[dict[str, Any]]] = {}
    for stock in listed:
        symbol = stock["symbol"]
        sector = stock["sector"] or "Lainnya"
        q = quotes.get(symbol, {})
        groups.setdefault(sector, []).append({
            "symbol": symbol,
            "name": stock["name"],
            "logo_url": stock["logo_url"],
            "industry": stock["industry"],
            "listing_date": stock["listing_date"],
            "indices": [name for name, members in (("IDX30", idx30), ("LQ45", lq45), ("JII70", jii70)) if stock["symbol"] in members],
            "price": q.get("price"),
            "change": q.get("change"),
            "change_percent": q.get("change_percent"),
            "volume": q.get("volume"),
            "date": q.get("date"),
        })

    sectors = []
    for sector, stocks in groups.items():
        changes = [s["change_percent"] for s in stocks if s["change_percent"] is not None]
        stocks.sort(key=lambda s: (s["change_percent"] is None, -(s["change_percent"] or 0)))
        dates = sorted({s["date"] for s in stocks if s["date"]})
        sectors.append({
            "sector": sector,
            "label": SECTOR_LABELS.get(sector, sector),
            "count": len(stocks),
            "avg_change_percent": _avg(changes),
            "up": sum(1 for c in changes if c > 0),
            "down": sum(1 for c in changes if c < 0),
            "price_date": dates[-1] if dates else None,
            "stocks": stocks,
        })
    sectors.sort(key=lambda s: (s["avg_change_percent"] is None, -(s["avg_change_percent"] or 0)))

    return {
        "total": len(listed),
        "priced": len(quotes),
        "prices_fetched_at": (
            datetime.fromtimestamp(fetched_at, tz=timezone.utc).isoformat() if fetched_at else None
        ),
        "sectors": sectors,
    }
