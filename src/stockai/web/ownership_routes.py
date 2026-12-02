"""On-demand ownership relationships for selected IDX issuers."""

from __future__ import annotations

import logging
import re
import threading
import time
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException, Query

from stockai.web.sector_routes import IDX_BASE, IDX_PROFILES_PAGE, _listed_companies

logger = logging.getLogger(__name__)
ownership_api_router = APIRouter(tags=["ownership"])

IDX_PROFILE_DETAIL_URL = f"{IDX_BASE}/primary/ListedCompany/GetCompanyProfilesDetail"
OWNERSHIP_TTL_SECONDS = 12 * 60 * 60
_ownership_lock = threading.Lock()
_ownership_cache: dict[str, dict[str, Any]] = {}


def _entity_key(value: str) -> str:
    value = re.sub(r"\b(PT|PERSERO|TBK|Tbk)\b", " ", value, flags=re.IGNORECASE)
    return " ".join(re.findall(r"[a-z0-9]+", value.casefold()))


def _company_details(symbol: str) -> dict[str, Any]:
    from stockai.data.usage import get_usage_tracker

    now = time.time()
    with _ownership_lock:
        cached = _ownership_cache.get(symbol)
        if cached and now - cached["at"] < OWNERSHIP_TTL_SECONDS:
            get_usage_tracker().record("idx", "cache")
            return cached["data"]

        try:
            with get_usage_tracker().track("idx"):
                response = httpx.get(
                    IDX_PROFILE_DETAIL_URL,
                    params={"kodeEmiten": symbol, "lang": "id-id"},
                    headers={"Referer": IDX_PROFILES_PAGE, "Accept": "application/json", "User-Agent": "StockAI/1.0"},
                    timeout=25,
                )
                response.raise_for_status()
                payload = response.json()
            profile = next(
                (row for row in payload.get("Profiles", []) if str(row.get("KodeEmiten", "")).upper() == symbol),
                None,
            )
            if not profile:
                raise HTTPException(status_code=404, detail=f"Profil BEI untuk {symbol} tidak ditemukan.")

            company = {
                "symbol": symbol,
                "name": str(profile.get("NamaEmiten") or symbol).strip(),
                "sector": str(profile.get("Sektor") or "").strip() or None,
                "logo_url": f"{IDX_BASE}{profile['Logo']}" if profile.get("Logo") else None,
                "shareholders": [
                    {
                        "name": str(holder.get("Nama") or "").strip(),
                        "percentage": holder.get("Persentase"),
                        "shares": holder.get("Jumlah"),
                        "category": str(holder.get("Kategori") or "").strip() or None,
                        "controller": bool(holder.get("Pengendali")),
                    }
                    for holder in payload.get("PemegangSaham", [])
                    if str(holder.get("Nama") or "").strip()
                ],
                "subsidiaries": [
                    {
                        "name": str(subsidiary.get("Nama") or "").strip(),
                        "percentage": subsidiary.get("Persentase"),
                        "industry": str(subsidiary.get("BidangUsaha") or "").strip() or None,
                        "status": str(subsidiary.get("StatusOperasi") or "").strip() or None,
                    }
                    for subsidiary in payload.get("AnakPerusahaan", [])
                    if str(subsidiary.get("Nama") or "").strip()
                ],
                "source_url": IDX_PROFILES_PAGE,
                "updated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime()),
            }
            _ownership_cache[symbol] = {"at": time.time(), "data": company}
            return company
        except HTTPException:
            raise
        except Exception as exc:
            logger.warning("IDX ownership profile fetch failed for %s: %s", symbol, exc)
            raise HTTPException(status_code=502, detail=f"Data kepemilikan {symbol} dari BEI tidak tersedia.") from exc


@ownership_api_router.get("/ownership")
def ownership_map(symbols: str = Query(..., min_length=2, max_length=24)) -> dict[str, Any]:
    """Compare ownership disclosures for up to four IDX-listed companies."""
    codes = list(dict.fromkeys(part.strip().upper() for part in symbols.split(",") if part.strip()))
    if not codes or len(codes) > 4 or any(not re.fullmatch(r"[A-Z0-9]{2,10}", code) for code in codes):
        raise HTTPException(status_code=422, detail="Pilih 1 sampai 4 kode emiten yang valid.")

    directory = _listed_companies()
    company_by_name = {_entity_key(row["name"]): row for row in directory}
    selected = []
    for code in codes:
        detail = _company_details(code)
        for collection in (detail["shareholders"], detail["subsidiaries"]):
            for entity in collection:
                match = company_by_name.get(_entity_key(entity["name"]))
                entity["listed_symbol"] = match["symbol"] if match and match["symbol"] != code else None
                entity["listed_name"] = match["name"] if entity["listed_symbol"] else None
        selected.append(detail)

    return {
        "companies": selected,
        "source": "BEI",
        "source_url": IDX_PROFILES_PAGE,
        "updated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime()),
    }
