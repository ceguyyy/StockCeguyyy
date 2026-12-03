"""Stocks grouped by IDX-IC sector, with official daily prices from IDX."""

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
# How far back to look for the latest IDX trading day (covers long holidays).
IDX_SUMMARY_LOOKBACK_DAYS = 10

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

# IDX's company profile feed can occasionally put an issuer name in `Sektor`.
# Use the IDX-IC industry to recover the sector for known classifications.
INDUSTRY_SECTOR_FALLBACKS = {
    "Logam & Mineral": "Barang Baku",
    "Barang Kimia": "Barang Baku",
    "Material Konstruksi": "Barang Baku",
    "Wadah & Kemasan": "Barang Baku",
    "Produk Kayu & Kertas": "Barang Baku",
}


def _company_sector(raw_sector: Any, industry: Any, name: str) -> str | None:
    sector = str(raw_sector or "").strip()
    industry = str(industry or "").strip()
    # An issuer name is not a valid sector label; prefer the known IDX-IC
    # industry mapping instead of creating a one-company sector group.
    if sector.casefold() == name.strip().casefold():
        return INDUSTRY_SECTOR_FALLBACKS.get(industry, sector)
    return sector or None

_quotes_lock = threading.Lock()
_quotes_cache: dict[str, Any] = {"at": 0.0, "data": {}}

IDX_BASE = "https://www.idx.id"
IDX_PROFILES_URL = f"{IDX_BASE}/primary/ListedCompany/GetCompanyProfiles"
IDX_PROFILES_PAGE = f"{IDX_BASE}/id/perusahaan-tercatat/profil-perusahaan-tercatat/"
IDX_STOCK_SUMMARY_URL = f"{IDX_BASE}/primary/TradingSummary/GetStockSummary"
IDX_STOCK_SUMMARY_PAGE = f"{IDX_BASE}/id/data-pasar/ringkasan-perdagangan/ringkasan-saham/"
IDX_BROKER_SUMMARY_URL = f"{IDX_BASE}/primary/TradingSummary/GetBrokerSummary"
IDX_BROKER_SUMMARY_PAGE = f"{IDX_BASE}/id/data-pasar/ringkasan-perdagangan/ringkasan-broker/"
IDX_STOCK_SCREENER_URL = f"{IDX_BASE}/support/stock-screener/api/v1/stock-screener/get"
IDX_STOCK_SCREENER_PAGE = f"{IDX_BASE}/id/investhub/stock-screener/"
LISTINGS_TTL_SECONDS = 24 * 60 * 60
_listings_lock = threading.Lock()
_listings_cache: dict[str, Any] = {"at": 0.0, "data": []}
_universe_quotes_lock = threading.Lock()
_universe_quote_cache: dict[str, Any] = {"at": 0.0, "data": {}}
_screener_cache_lock = threading.Lock()
_screener_cache: dict[str, dict[str, Any]] = {}
_stock_summary_cache_lock = threading.Lock()
_stock_summary_cache: dict[str, dict[str, Any]] = {}
_broker_summary_cache: dict[str, Any] = {"at": 0.0, "data": None}
_broker_summary_lock = threading.Lock()
_stock_screener_cache: dict[str, Any] = {"at": 0.0, "rows": {}}
_stock_screener_lock = threading.Lock()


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
                industry = str(row.get("Industri") or "").strip() or None
                companies.append({
                    "symbol": symbol,
                    "name": name,
                    "sector": _company_sector(row.get("Sektor"), industry, name),
                    "industry": industry,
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


def _field_value(row: dict[str, Any], *names: str) -> Any:
    normalized = {"".join(char.casefold() for char in str(key) if char.isalnum()): value for key, value in row.items()}
    for name in names:
        value = normalized.get("".join(char.casefold() for char in name if char.isalnum()))
        if value not in (None, ""):
            return value
    return None


def _idx_rows(payload: Any) -> list[dict[str, Any]]:
    """Unwrap the common IDX JSON response shapes."""
    rows: Any = payload
    for _ in range(3):
        if isinstance(rows, list):
            return [row for row in rows if isinstance(row, dict)]
        if not isinstance(rows, dict):
            return []
        rows = next((rows[key] for key in ("Replies", "Items", "data", "Data", "result", "Result") if key in rows), [])
    return rows if isinstance(rows, list) else []


@sector_api_router.get("/idx/fundamentals")
def idx_fundamentals(symbol: str = Query(..., min_length=2, max_length=10, pattern="^[A-Za-z0-9]+$")) -> dict[str, Any]:
    """Return official IDX Stock Screener fundamentals, classifications, and status.

    Includes normalized common metrics and ``raw_fundamentals`` with every field
    returned for the issuer by the BEI screener feed. Cached for one hour.
    """
    from datetime import datetime
    from zoneinfo import ZoneInfo

    code = symbol.strip().upper()
    with _stock_screener_lock:
        now = time.time()
        cached_row = _stock_screener_cache["rows"].get(code)
        if cached_row and now - _stock_screener_cache["at"] < 60 * 60:
            from stockai.data.usage import get_usage_tracker

            get_usage_tracker().record("idx", "cache")
            return cached_row
        try:
            from stockai.data.usage import get_usage_tracker

            if now - _stock_screener_cache["at"] >= 60 * 60 or not _stock_screener_cache["rows"]:
                with get_usage_tracker().track("idx"):
                    response = httpx.get(
                        IDX_STOCK_SCREENER_URL,
                        params={"lang": "id"},
                        headers={"Referer": IDX_STOCK_SCREENER_PAGE, "Accept": "application/json", "User-Agent": "StockAI/1.0"},
                        timeout=25,
                    )
                    response.raise_for_status()
                    payload = response.json()
                rows = payload.get("results", []) if isinstance(payload, dict) else []
                _stock_screener_cache.update(at=time.time(), rows={str(row.get("stockCode") or "").upper(): row for row in rows if isinstance(row, dict)})
            row = _stock_screener_cache["rows"].get(code)
            if not row:
                raise HTTPException(status_code=404, detail=f"Data screener BEI untuk {code} tidak ditemukan.")
            return {
                "symbol": code,
                "raw_fundamentals": row,
                "company_name": _field_value(row, "companyName"),
                "sector": _field_value(row, "sector"),
                "sub_sector": _field_value(row, "subSector"),
                "industry": _field_value(row, "industry"),
                "sub_industry": _field_value(row, "subIndustry"),
                "indices": _field_value(row, "indexCode"),
                "market_cap": _field_value(row, "marketCapital"),
                "revenue": _field_value(row, "tRevenue"),
                "npm": _field_value(row, "npm"),
                "per": _field_value(row, "per"),
                "pbv": _field_value(row, "pbv"),
                "roa": _field_value(row, "roa"),
                "roe": _field_value(row, "roe"),
                "der": _field_value(row, "der"),
                "change_4w": _field_value(row, "week4PC"),
                "change_13w": _field_value(row, "week13PC"),
                "change_26w": _field_value(row, "week26PC"),
                "change_52w": _field_value(row, "week52PC"),
                "change_mtd": _field_value(row, "mtdpc"),
                "change_ytd": _field_value(row, "ytdpc"),
                "uma_date": _field_value(row, "umaDate"),
                "notation": _field_value(row, "notation"),
                "trading_status": _field_value(row, "status"),
                "corporate_action": _field_value(row, "corpAction"),
                "corporate_action_date": _field_value(row, "corpActionDate"),
                "source": "BEI Stock Screener",
                "source_url": f"{IDX_STOCK_SCREENER_PAGE}?search={code}",
                "period_note": "Kapitalisasi dan perubahan harga memakai acuan akhir bulan; rasio memakai laporan keuangan terakhir yang disampaikan emiten.",
                "updated_at": datetime.fromtimestamp(_stock_screener_cache["at"], tz=ZoneInfo("Asia/Jakarta")).isoformat(timespec="seconds"),
            }
        except HTTPException:
            raise
        except Exception as exc:
            logger.warning("IDX fundamentals fetch failed for %s: %s", code, exc)
            raise HTTPException(status_code=502, detail=f"Data screener BEI untuk {code} belum tersedia.") from exc


@sector_api_router.get("/idx/stock-summary")
def idx_stock_summary(symbol: str = Query(..., min_length=2, max_length=10, pattern="^[A-Za-z0-9]+$")) -> dict[str, Any]:
    """Latest official IDX daily trading summary for one listed share."""
    from datetime import datetime
    from zoneinfo import ZoneInfo

    code = symbol.upper()
    with _stock_summary_cache_lock:
        now = time.time()
        cached = _stock_summary_cache.get(code)
        if cached and now - cached["at"] < 5 * 60:
            from stockai.data.usage import get_usage_tracker

            get_usage_tracker().record("idx", "cache")
            return cached["data"]
        try:
            from stockai.data.usage import get_usage_tracker

            with get_usage_tracker().track("idx"):
                response = httpx.get(
                    IDX_STOCK_SUMMARY_URL,
                    params={
                        "start": 0, "length": 2000,
                        "date": datetime.now(ZoneInfo("Asia/Jakarta")).strftime("%Y%m%d"),
                        "board": "RG", "lang": "id-id", "language": "id-id",
                    },
                    headers={"Referer": IDX_STOCK_SUMMARY_PAGE, "Accept": "application/json", "User-Agent": "StockAI/1.0"},
                    timeout=25,
                )
                response.raise_for_status()
                payload = response.json()
            rows = _idx_rows(payload)
            row = next((item for item in rows if isinstance(item, dict) and str(_field_value(item, "KodeSaham", "StockCode", "KodeEmiten", "Code") or "").strip().upper() == code), None)
            if not row and cached:
                return cached["data"]
            if not row:
                raise HTTPException(status_code=404, detail=f"Ringkasan perdagangan BEI untuk {code} belum tersedia hari ini.")
            result = {
                "symbol": code,
                "date": _field_value(row, "Tanggal", "Date", "LastTradingDate", "TglPerdagangan"),
                "previous": _field_value(row, "Previous", "Prev", "PreviousPrice", "HargaSebelumnya"),
                "open": _field_value(row, "Open", "OpenPrice", "HargaPembukaan"),
                "first_trade": _field_value(row, "FirstTrade", "FirstTradePrice", "HargaTransaksiPertama"),
                "high": _field_value(row, "High", "HighPrice", "Tertinggi"),
                "low": _field_value(row, "Low", "LowPrice", "Terendah"),
                "close": _field_value(row, "Close", "ClosePrice", "Penutupan"),
                "change": _field_value(row, "Change", "Selisih", "Perubahan"),
                "volume": _field_value(row, "Volume", "VolumeShare"),
                "value": _field_value(row, "Value", "Nilai", "TradingValue"),
                "frequency": _field_value(row, "Frequency", "Frekuensi", "TradeFrequency"),
                "bid": _field_value(row, "Bid", "BidPrice", "HargaBeli"),
                "bid_volume": _field_value(row, "BidVolume", "VolumeBid"),
                "offer": _field_value(row, "Offer", "OfferPrice", "HargaJual"),
                "offer_volume": _field_value(row, "OfferVolume", "VolumeOffer"),
                "index_individual": _field_value(row, "IndexIndividual", "IndeksIndividual"),
                "foreign_buy": _field_value(row, "ForeignBuy", "PembelianAsing"),
                "foreign_sell": _field_value(row, "ForeignSell", "PenjualanAsing"),
                "non_regular_volume": _field_value(row, "NonRegularVolume", "VolumeNonRegular"),
                "non_regular_value": _field_value(row, "NonRegularValue", "NilaiNonRegular"),
                "non_regular_frequency": _field_value(row, "NonRegularFrequency", "FrekuensiNonRegular"),
                "remarks": _field_value(row, "Remarks", "Keterangan", "Status"),
                "special_notations": _field_value(row, "SpecialNotation", "SpecialNotations", "NotasiKhusus", "Notasi"),
                "board": _field_value(row, "Board", "ListingBoard", "PapanPencatatan"),
                "margin_eligible": _field_value(row, "MarginEligible", "Marginable", "IsMargin", "Margin"),
                "short_selling_eligible": _field_value(row, "ShortSellingEligible", "ShortSellEligible", "IsShortSelling", "ShortSelling"),
                "listed_shares": _field_value(row, "ListedShares", "ListedShare", "TotalListedShares", "JumlahSahamTercatat", "SahamTercatat"),
                "tradable_shares": _field_value(row, "TradebleShares", "TradableShares", "TradeableShares", "JumlahSahamDapatDiperdagangkan", "SahamDapatDiperdagangkan"),
                "source": "BEI",
                "source_url": f"{IDX_STOCK_SUMMARY_PAGE}?kode={code}",
                "updated_at": datetime.now(ZoneInfo("Asia/Jakarta")).isoformat(),
            }
            _stock_summary_cache[code] = {"at": time.time(), "data": result}
            return result
        except HTTPException:
            raise
        except Exception as exc:
            logger.warning("IDX stock summary failed for %s: %s", code, exc)
            if cached:
                return cached["data"]
            raise HTTPException(status_code=502, detail=f"Ringkasan perdagangan BEI untuk {code} tidak tersedia.") from exc


@sector_api_router.get("/idx/broker-summary")
def idx_broker_summary() -> dict[str, Any]:
    """Latest official IDX broker summary, which covers the market as a whole."""
    from datetime import datetime
    from zoneinfo import ZoneInfo

    with _broker_summary_lock:
        now = time.time()
        cached = _broker_summary_cache.get("data")
        if cached and now - _broker_summary_cache["at"] < 5 * 60:
            from stockai.data.usage import get_usage_tracker

            get_usage_tracker().record("idx", "cache")
            return cached
        try:
            from stockai.data.usage import get_usage_tracker

            trading_date = datetime.now(ZoneInfo("Asia/Jakarta")).strftime("%Y%m%d")
            with get_usage_tracker().track("idx"):
                response = httpx.get(
                    IDX_BROKER_SUMMARY_URL,
                    params={"length": 2000, "start": 0, "date": trading_date},
                    headers={"Referer": IDX_BROKER_SUMMARY_PAGE, "Accept": "application/json", "User-Agent": "StockAI/1.0"},
                    timeout=25,
                )
                response.raise_for_status()
                payload = response.json()
            rows = _idx_rows(payload)
            brokers = []
            for row in rows:
                code = str(_field_value(row, "IDFirm", "FirmCode", "KodeBroker", "Code") or "").strip()
                name = str(_field_value(row, "FirmName", "BrokerName", "NamaBroker", "Name") or "").strip()
                if not code and not name:
                    continue
                brokers.append({
                    "code": code or "–",
                    "name": name or code,
                    "volume": _field_value(row, "Volume", "TradingVolume"),
                    "value": _field_value(row, "Value", "TradingValue", "Nilai"),
                    "frequency": _field_value(row, "Frequency", "TradeFrequency", "Frekuensi"),
                })
            if not brokers:
                raise ValueError("IDX returned no broker rows")
            def sortable_value(item: dict[str, Any]) -> float:
                raw = item.get("value")
                if isinstance(raw, (int, float)):
                    return float(raw)
                digits = "".join(char for char in str(raw or "") if char.isdigit() or char in ".,-")
                if digits.count(".") > 1 or ("." in digits and "," in digits):
                    digits = digits.replace(".", "").replace(",", ".")
                elif "," in digits:
                    digits = digits.replace(",", ".")
                try:
                    return float(digits)
                except ValueError:
                    return 0.0

            brokers.sort(key=sortable_value, reverse=True)
            result = {
                "date": _field_value(rows[0], "Date", "Tanggal") if rows else trading_date,
                "brokers": brokers[:20],
                "scope": "marketwide",
                "source": "BEI",
                "source_url": IDX_BROKER_SUMMARY_PAGE,
                "updated_at": datetime.now(ZoneInfo("Asia/Jakarta")).isoformat(),
            }
            _broker_summary_cache.update(at=time.time(), data=result)
            return result
        except Exception as exc:
            logger.warning("IDX broker summary fetch failed: %s", exc)
            if cached:
                return cached
            raise HTTPException(status_code=502, detail="Ringkasan broker BEI belum tersedia.") from exc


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


@sector_api_router.get("/screener")
def stock_screener(
    index: str = Query("ALL", pattern="^(ALL|IDX30|LQ45|JII70|COMBINED)$"),
) -> dict[str, Any]:
    """Daily quote and technical metrics for all IDX shares or a selected index universe."""
    from datetime import datetime, timezone

    from stockai.data.listings import get_idx30_list, get_jii70_list, get_lq45_list
    from stockai.data.sources.yahoo import YahooFinanceSource

    membership = {
        "IDX30": set(get_idx30_list()),
        "LQ45": set(get_lq45_list()),
        "JII70": set(get_jii70_list()),
    }
    all_companies = _listed_companies()
    companies = {company["symbol"]: company for company in all_companies}
    if index == "ALL":
        ordered_symbols = sorted(companies)
    else:
        members = set.union(*membership.values()) if index == "COMBINED" else membership[index]
        ordered_symbols = sorted(members)

    with _screener_cache_lock:
        now = time.time()
        cached = _screener_cache.get(index)
        if cached and now - cached["fetched_at"] < 15 * 60:
            snapshots = cached["snapshots"]
            fetched_at = cached["fetched_at"]
        else:
            source = YahooFinanceSource()
            snapshots = {}
            # Yahoo's multi-ticker endpoint becomes unreliable for a whole
            # exchange-sized universe. Fetch bounded batches and keep partial
            # results so every IDX issuer remains searchable in the screener.
            for offset in range(0, len(ordered_symbols), 80):
                snapshots.update(source.get_technical_snapshots(ordered_symbols[offset:offset + 80], period="1y"))
            if snapshots or index == "ALL":
                fetched_at = time.time()
                _screener_cache[index] = {"fetched_at": fetched_at, "snapshots": snapshots}
            elif cached:
                snapshots = cached["snapshots"]
                fetched_at = cached["fetched_at"]
            else:
                raise HTTPException(status_code=503, detail="Data screener dari Yahoo Finance sedang tidak tersedia.")

    stocks = []
    for symbol in ordered_symbols:
        company = companies.get(symbol, {})
        quote = snapshots.get(symbol, {})
        sector = company.get("sector")
        stocks.append({
            "symbol": symbol,
            "name": company.get("name", symbol),
            "sector": SECTOR_LABELS.get(sector, sector) if sector else None,
            **quote,
        })
    dates = [stock.get("price_date") for stock in stocks if stock.get("price_date")]
    return {
        "index": index,
        "source": "Yahoo Finance (harga dan indikator) · BEI (nama dan sektor)",
        "updated_at": datetime.fromtimestamp(fetched_at, tz=timezone.utc).isoformat(),
        "price_date": max(dates) if dates else None,
        "count": len(stocks),
        "stocks": stocks,
    }


def _quotes(symbols: list[str], refresh: bool) -> tuple[dict[str, dict[str, Any]], float]:
    """Fetch the market-wide IDX daily summary once and cache quotes by symbol."""
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo

    with _quotes_lock:
        fresh = time.time() - _quotes_cache["at"] < QUOTES_TTL_SECONDS
        if fresh and not refresh and _quotes_cache["data"]:
            return _quotes_cache["data"], _quotes_cache["at"]
        try:
            from stockai.data.usage import get_usage_tracker

            # Before the session opens (or on weekends/holidays) IDX returns no
            # rows for today, so walk back to the latest trading day with data.
            # Without this, every symbol would fall through to Yahoo at once.
            today = datetime.now(ZoneInfo("Asia/Jakarta")).date()
            rows = []
            for days_back in range(IDX_SUMMARY_LOOKBACK_DAYS + 1):
                day = today - timedelta(days=days_back)
                if day.weekday() >= 5:
                    continue
                with get_usage_tracker().track("idx"):
                    response = httpx.get(
                        IDX_STOCK_SUMMARY_URL,
                        params={
                            "start": 0,
                            "length": 2000,
                            "date": day.strftime("%Y%m%d"),
                            "board": "RG",
                            "lang": "id-id",
                            "language": "id-id",
                        },
                        headers={"Referer": IDX_STOCK_SUMMARY_PAGE, "Accept": "application/json", "User-Agent": "StockAI/1.0"},
                        timeout=25,
                    )
                    response.raise_for_status()
                    rows = _idx_rows(response.json())
                if rows:
                    break

            wanted = set(symbols)
            data: dict[str, dict[str, Any]] = {}
            for row in rows:
                symbol = str(_field_value(row, "StockCode", "KodeSaham", "KodeEmiten", "Code") or "").strip().upper()
                if not symbol or symbol not in wanted:
                    continue

                def number(*fields: str) -> float | None:
                    raw = _field_value(row, *fields)
                    if isinstance(raw, (int, float)):
                        return float(raw)
                    if raw is None:
                        return None
                    try:
                        return float(str(raw).strip().replace(",", ""))
                    except ValueError:
                        return None

                price = number("Close", "ClosePrice", "Penutupan")
                previous = number("Previous", "Prev", "PreviousPrice", "HargaSebelumnya")
                change = number("Change", "Selisih", "Perubahan")
                volume = number("Volume", "VolumeShare")
                turnover = number("Value", "TradingValue", "Nilai")
                change_percent = number("percentage", "persen", "ChangePercent", "PercentChange")
                if change_percent is None and price is not None and previous:
                    change_percent = (price / previous - 1) * 100
                data[symbol] = {
                    "price": price,
                    "previous_close": previous,
                    "change": change,
                    "change_percent": change_percent,
                    "volume": int(volume) if volume is not None else None,
                    "turnover": turnover,
                    "date": str(_field_value(row, "Date", "Tanggal", "LastTradingDate") or "")[:10] or None,
                    "source": "BEI",
                }
            # The market-wide IDX feed can omit a small number of listed codes
            # (for example, when a share has no regular-board trade that day).
            # Fill only those gaps from Yahoo's latest daily close.
            missing = [symbol for symbol in symbols if data.get(symbol, {}).get("price") is None]
            if missing:
                try:
                    from stockai.data.sources.yahoo import YahooFinanceSource

                    yahoo_quotes = YahooFinanceSource().get_daily_quotes(missing)
                    for symbol in missing:
                        quote = yahoo_quotes.get(symbol)
                        if quote and quote.get("price") is not None:
                            data[symbol] = {
                                **quote,
                                "volume": None,
                                "turnover": None,
                                "source": "Yahoo Finance",
                            }
                except Exception as exc:
                    logger.warning("Yahoo fallback for missing IDX quotes failed: %s", exc)
            if not data:
                raise ValueError("IDX returned no stock-summary rows")
        except Exception as e:
            logger.warning("IDX market-wide stock summary failed: %s", e)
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

    from stockai.data.listings import get_idx30_list, get_jii70_list, get_lq45_list

    listed = _listed_companies()
    idx30, lq45, jii70 = set(get_idx30_list()), set(get_lq45_list()), set(get_jii70_list())
    quotes, fetched_at = _quotes([stock["symbol"] for stock in listed], refresh) if prices else ({}, 0.0)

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
            "turnover": q.get("turnover"),
            "price_source": q.get("source"),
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


BREADTH_TOP_SECTORS = 3
# Ignore tiny "sectors" (bad listing rows) when ranking the strongest and weakest.
BREADTH_MIN_SECTOR_STOCKS = 5


def market_breadth() -> dict[str, Any] | None:
    """Advancers vs decliners, traded value and the strongest/weakest sectors, for the IHSG AI.

    Uses the same cached IDX summary as the sector pages; None when prices are unavailable.
    """
    try:
        data = list_sectors(prices=True, refresh=False)
    except Exception as e:
        logger.warning("Market breadth for IHSG failed: %s", e)
        return None
    stocks = [s for group in data["sectors"] for s in group["stocks"] if s["change_percent"] is not None]
    if not stocks:
        return None
    ranked = [
        s for s in data["sectors"]
        if s["avg_change_percent"] is not None and s["count"] >= BREADTH_MIN_SECTOR_STOCKS
    ]

    def sector_row(s: dict[str, Any]) -> dict[str, Any]:
        return {"sektor": s["label"], "rata2_perubahan_pct": s["avg_change_percent"], "naik": s["up"], "turun": s["down"]}

    turnover = sum(s["turnover"] or 0 for s in stocks)
    dates = [g["price_date"] for g in data["sectors"] if g["price_date"]]
    return {
        "tanggal": max(dates) if dates else None,
        "saham_naik": sum(1 for s in stocks if s["change_percent"] > 0),
        "saham_turun": sum(1 for s in stocks if s["change_percent"] < 0),
        "saham_tetap": sum(1 for s in stocks if s["change_percent"] == 0),
        "nilai_transaksi_miliar_rp": round(turnover / 1e9, 1) if turnover else None,
        "sektor_terkuat": [sector_row(s) for s in ranked[:BREADTH_TOP_SECTORS]],
        "sektor_terlemah": [sector_row(s) for s in ranked[-BREADTH_TOP_SECTORS:][::-1]],
    }
