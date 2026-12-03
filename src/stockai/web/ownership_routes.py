"""On-demand ownership relationships for selected IDX issuers."""

from __future__ import annotations

import logging
import re
import threading
import time
from datetime import date, timedelta
from typing import Any
from urllib.parse import urljoin

import httpx
from fastapi import APIRouter, HTTPException, Query

from stockai.web.sector_routes import IDX_BASE, IDX_PROFILES_PAGE, _listed_companies

logger = logging.getLogger(__name__)
ownership_api_router = APIRouter(tags=["ownership"])

IDX_PROFILE_DETAIL_URL = f"{IDX_BASE}/primary/ListedCompany/GetCompanyProfilesDetail"
IDX_ANNOUNCEMENTS_URL = f"{IDX_BASE}/primary/ListedCompany/GetAnnouncement"
IDX_ANNOUNCEMENTS_PAGE = f"{IDX_BASE}/id/berita/pengumuman/"
OWNERSHIP_TTL_SECONDS = 12 * 60 * 60
ACTIVITY_TTL_SECONDS = 30 * 60
_ownership_lock = threading.Lock()
_ownership_cache: dict[str, dict[str, Any]] = {}
_activity_cache: dict[str, dict[str, Any]] = {}
_disclosure_cache: dict[str, dict[str, Any]] = {}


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
                # Keep all non-empty profile fields and data collections returned by
                # IDX so the stock detail page can show everything available there.
                "idx_profile": {key: value for key, value in profile.items() if value not in (None, "", [], {})},
                "idx_sections": {
                    key: value for key, value in payload.items()
                    if key.casefold() != "profiles" and isinstance(value, list) and value
                },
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


@ownership_api_router.get("/ownership/activity")
def ownership_activity(symbol: str = Query(..., min_length=2, max_length=10)) -> dict[str, Any]:
    """List official IDX ownership and shareholder registration disclosures."""
    code = symbol.strip().upper()
    if not re.fullmatch(r"[A-Z0-9]{2,10}", code):
        raise HTTPException(status_code=422, detail="Kode saham tidak valid.")

    now = time.time()
    with _ownership_lock:
        cached = _activity_cache.get(code)
        if cached and now - cached["at"] < ACTIVITY_TTL_SECONDS:
            from stockai.data.usage import get_usage_tracker

            get_usage_tracker().record("idx", "cache")
            return cached["data"]

    from stockai.data.usage import get_usage_tracker

    date_to = date.today()
    date_from = date_to - timedelta(days=365)
    try:
        with get_usage_tracker().track("idx"):
            response = httpx.get(
                IDX_ANNOUNCEMENTS_URL,
                params={
                    "kodeEmiten": code,
                    "emitenType": "*",
                    "indexFrom": 0,
                    "pageSize": 100,
                    "dateFrom": date_from.strftime("%Y%m%d"),
                    "dateTo": date_to.strftime("%Y%m%d"),
                    "lang": "id",
                    "keyword": "",
                },
                headers={"Referer": IDX_ANNOUNCEMENTS_PAGE, "Accept": "application/json", "User-Agent": "StockAI/1.0"},
                timeout=25,
            )
            response.raise_for_status()
            payload = response.json()
        rows = payload.get("Replies") or payload.get("Items") or []
        activities = []
        for row in rows:
            announcement = row.get("pengumuman") if isinstance(row.get("pengumuman"), dict) else row
            title = str(
                announcement.get("JudulPengumuman") or announcement.get("Title")
                or announcement.get("PerihalPengumuman") or announcement.get("Perihal") or ""
            ).strip()
            row_code = str(announcement.get("Kode_Emiten") or announcement.get("KodeEmiten") or announcement.get("Code") or "").strip().upper()
            normalized_title = title.casefold()
            is_ownership_report = any(term in normalized_title for term in ("kepemilikan", "pemegang saham", "pemegang efek"))
            if row_code and row_code != code or not title or not is_ownership_report:
                continue
            raw_date = str(announcement.get("TglPengumuman") or announcement.get("PublishDate") or announcement.get("Date") or "")
            if len(raw_date) >= 8 and raw_date[:8].isdigit() and raw_date[4] != "-":
                event_date = f"{raw_date[:4]}-{raw_date[4:6]}-{raw_date[6:8]}"
            else:
                event_date = raw_date[:10]
            attachments = row.get("attachments") or announcement.get("Attachments") or row.get("Attachments") or []
            documents = []
            for attachment in attachments:
                raw_url = str(attachment.get("FullSavePath") or attachment.get("Url") or attachment.get("url") or "").strip()
                if raw_url:
                    documents.append({
                        "name": str(attachment.get("OriginalFilename") or attachment.get("PDFFilename") or attachment.get("FileName") or "Dokumen BEI"),
                        "url": urljoin(IDX_BASE, raw_url),
                    })
            activities.append({
                "id": str(announcement.get("Id") or announcement.get("AnnouncementNo") or f"{code}-{raw_date}-{title}"),
                "date": event_date,
                "symbol": code,
                "title": title,
                "number": str(announcement.get("NoPengumuman") or announcement.get("AnnouncementNo") or "").strip() or None,
                "documents": documents,
            })

        activities.sort(key=lambda item: item["date"], reverse=True)
        result = {
            "symbol": code,
            "activities": activities,
            "period_from": date_from.isoformat(),
            "period_to": date_to.isoformat(),
            "source": "BEI",
            "source_url": f"{IDX_ANNOUNCEMENTS_PAGE}?search={code}",
            "updated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime()),
        }
    except Exception as exc:
        logger.warning("IDX ownership activity fetch failed for %s: %s", code, exc)
        raise HTTPException(status_code=502, detail=f"Pengumuman kepemilikan {code} dari BEI tidak tersedia.") from exc

    with _ownership_lock:
        _activity_cache[code] = {"at": time.time(), "data": result}
    return result


@ownership_api_router.get("/idx/disclosures")
def issuer_disclosures(symbol: str = Query(..., min_length=2, max_length=10)) -> dict[str, Any]:
    """Recent official IDX announcements and disclosure documents for one issuer."""
    code = symbol.strip().upper()
    if not re.fullmatch(r"[A-Z0-9]{2,10}", code):
        raise HTTPException(status_code=422, detail="Kode saham tidak valid.")
    now = time.time()
    with _ownership_lock:
        cached = _disclosure_cache.get(code)
        if cached and now - cached["at"] < 30 * 60:
            from stockai.data.usage import get_usage_tracker

            get_usage_tracker().record("idx", "cache")
            return cached["data"]

    from stockai.data.usage import get_usage_tracker

    date_to = date.today()
    date_from = date_to - timedelta(days=365)
    try:
        with get_usage_tracker().track("idx"):
            response = httpx.get(
                IDX_ANNOUNCEMENTS_URL,
                params={
                    "kodeEmiten": code,
                    "emitenType": "*",
                    "indexFrom": 0,
                    "pageSize": 100,
                    "dateFrom": date_from.strftime("%Y%m%d"),
                    "dateTo": date_to.strftime("%Y%m%d"),
                    "lang": "id",
                    "keyword": "",
                },
                headers={"Referer": IDX_ANNOUNCEMENTS_PAGE, "Accept": "application/json", "User-Agent": "StockAI/1.0"},
                timeout=25,
            )
            response.raise_for_status()
            payload = response.json()
        rows = payload.get("Replies") or payload.get("Items") or []
        disclosures = []
        for row in rows:
            item = row.get("pengumuman") if isinstance(row.get("pengumuman"), dict) else row
            title = str(item.get("JudulPengumuman") or item.get("Title") or item.get("PerihalPengumuman") or item.get("Perihal") or "").strip()
            row_code = str(item.get("Kode_Emiten") or item.get("KodeEmiten") or item.get("Code") or "").strip().upper()
            if not title or (row_code and row_code != code):
                continue
            raw_date = str(item.get("TglPengumuman") or item.get("PublishDate") or item.get("Date") or "")
            if len(raw_date) >= 8 and raw_date[:8].isdigit() and raw_date[4] != "-":
                published = f"{raw_date[:4]}-{raw_date[4:6]}-{raw_date[6:8]}"
            else:
                published = raw_date[:10]
            normalized = title.casefold()
            if any(word in normalized for word in ("laporan keuangan", "laporan tahunan", "financial statement")):
                category = "Laporan"
            elif any(word in normalized for word in ("dividen", "stock split", "pemecahan saham", "rights issue", "waran", "aksi korporasi")):
                category = "Aksi korporasi"
            elif any(word in normalized for word in ("rups", "rapat umum pemegang saham")):
                category = "RUPS"
            elif any(word in normalized for word in ("kepemilikan", "pemegang saham", "pemegang efek")):
                category = "Kepemilikan"
            elif any(word in normalized for word in ("suspensi", "penghentian sementara", "unusual market activity", "uma")):
                category = "Perdagangan"
            else:
                category = "Keterbukaan"
            attachments = row.get("attachments") or item.get("Attachments") or row.get("Attachments") or []
            documents = []
            for attachment in attachments:
                raw_url = str(attachment.get("FullSavePath") or attachment.get("Url") or attachment.get("url") or "").strip()
                if raw_url:
                    documents.append({
                        "name": str(attachment.get("OriginalFilename") or attachment.get("PDFFilename") or attachment.get("FileName") or "Dokumen BEI"),
                        "url": urljoin(IDX_BASE, raw_url),
                    })
            disclosures.append({
                "id": str(item.get("Id") or item.get("AnnouncementNo") or f"{code}-{raw_date}-{title}"),
                "date": published,
                "title": title,
                "category": category,
                "documents": documents,
            })
        disclosures.sort(key=lambda entry: entry["date"], reverse=True)
        result = {
            "symbol": code,
            "disclosures": disclosures,
            "period_from": date_from.isoformat(),
            "period_to": date_to.isoformat(),
            "source": "BEI",
            "source_url": f"{IDX_ANNOUNCEMENTS_PAGE}?search={code}",
            "updated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime()),
        }
    except Exception as exc:
        logger.warning("IDX disclosures fetch failed for %s: %s", code, exc)
        if cached:
            return cached["data"]
        raise HTTPException(status_code=502, detail=f"Keterbukaan informasi BEI untuk {code} tidak tersedia.") from exc

    with _ownership_lock:
        _disclosure_cache[code] = {"at": time.time(), "data": result}
    return result
