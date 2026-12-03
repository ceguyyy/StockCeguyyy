"""Calendar events and published financial reports from the Indonesia Stock Exchange."""

from __future__ import annotations

import logging
import threading
import time
from datetime import date, datetime
from typing import Any
from urllib.parse import quote
from zoneinfo import ZoneInfo

import httpx
from fastapi import APIRouter, HTTPException, Query

logger = logging.getLogger(__name__)
calendar_api_router = APIRouter(tags=["calendar"])

IDX_BASE = "https://www.idx.id"
IDX_CALENDAR_URL = f"{IDX_BASE}/primary/Home/GetCalendar"
IDX_REPORTS_URL = f"{IDX_BASE}/primary/ListedCompany/GetFinancialReport"
IDX_CALENDAR_PAGE = f"{IDX_BASE}/id/perusahaan-tercatat/kalender-perusahaan-tercatat/"
IDX_ANNOUNCEMENTS_PAGE = f"{IDX_BASE}/id/berita/pengumuman"
IDX_REPORTS_PAGE = f"{IDX_BASE}/id/perusahaan-tercatat/laporan-keuangan-dan-tahunan/"
IDX_TTL_SECONDS = 10 * 60
REPORT_PAGE_SIZE = 100
MAX_REPORT_PAGES_PER_PERIOD = 20

_cache_lock = threading.Lock()
_cache: dict[str, Any] = {}
_issuer_reports_lock = threading.Lock()
_issuer_reports_cache: dict[str, dict[str, Any]] = {}


def _event_category(description: str) -> tuple[str, str]:
    text = description.casefold()
    if "dividen" in text or "dividend" in text:
        return "dividend", "Dividen"
    if any(term in text for term in ("stock split", "reverse stock", "pemecahan saham", "penggabungan saham")):
        return "split", "Stock split"
    if any(term in text for term in ("hmetd", "right issue", "rights issue")):
        return "rights", "HMETD"
    if "rups" in text or "rapat umum pemegang saham" in text:
        return "meeting", "RUPS"
    if "public expose" in text:
        return "expose", "Paparan publik"
    return "other", "Agenda emiten"


def _idx_get(client: httpx.Client, url: str, referer: str, params: dict[str, Any]) -> dict[str, Any]:
    from stockai.data.usage import get_usage_tracker

    with get_usage_tracker().track("idx"):
        response = client.get(url, params=params, headers={"Referer": referer, "Accept": "application/json"})
        response.raise_for_status()
        data = response.json()
        if not isinstance(data, dict):
            raise ValueError("Unexpected IDX response")
    return data


def _fetch_calendar(client: httpx.Client, year: int, month: int) -> list[dict[str, Any]]:
    data = _idx_get(
        client,
        IDX_CALENDAR_URL,
        IDX_CALENDAR_PAGE,
        {
            "start": 1,
            "length": 9999,
            "range": "m",
            "date": f"{year:04d}{month:02d}01",
            "code": "",
            "lang": "id",
            "search": "",
        },
    )
    events = []
    for row in data.get("Results", []):
        description = str(row.get("description") or "").strip()
        raw_date = str(row.get("start") or "")
        if not description or len(raw_date) < 10:
            continue
        category, label = _event_category(description)
        event_id = row.get("id") or f"{row.get('title', '')}-{raw_date}-{description}"
        events.append(
            {
                "id": f"idx-{event_id}",
                "date": raw_date[:10],
                "code": str(row.get("title") or "").strip(),
                "description": description,
                "location": str(row.get("location") or "").strip(),
                "category": category,
                "category_label": label,
                # The calendar feed does not return an individual document URL.
                # Send users to BEI's announcement list, prefilled with the issuer code.
                "source_url": f"{IDX_ANNOUNCEMENTS_PAGE}?search={quote(str(row.get('title') or '').strip())}",
            }
        )
    return events


def _report_event(row: dict[str, Any]) -> dict[str, Any] | None:
    raw_date = str(row.get("File_Modified") or "")
    code = str(row.get("KodeEmiten") or "").strip()
    name = str(row.get("NamaEmiten") or "").strip()
    if len(raw_date) < 10 or not code:
        return None
    period = str(row.get("Report_Period") or "").strip().upper()
    report_year = str(row.get("Report_Year") or "").strip()
    attachments = []
    for attachment in row.get("Attachments") or []:
        path = str(attachment.get("File_Path") or "").strip()
        if not path.startswith("/"):
            continue
        file_name = str(attachment.get("File_Name") or "Dokumen")
        attachments.append({"name": file_name, "url": IDX_BASE + quote(path, safe="/:@+$,.-_")})
    return {
        "id": f"report-{code}-{period}-{report_year}-{raw_date[:19]}",
        "date": raw_date[:10],
        "code": code,
        "description": f"Laporan keuangan {period} {report_year}".strip(),
        "company_name": name,
        "period": period,
        "category": "report",
        "category_label": "Laporan keuangan",
        "attachments": attachments,
        "source_url": IDX_REPORTS_PAGE,
    }


def _fetch_reports(client: httpx.Client, year: int, month: int) -> list[dict[str, Any]]:
    first_of_month = date(year, month, 1)
    if first_of_month > datetime.now(ZoneInfo("Asia/Jakarta")).date():
        return []

    found: dict[str, dict[str, Any]] = {}
    for period in ("tw1", "tw2", "tw3", "audit"):
        for page in range(MAX_REPORT_PAGES_PER_PERIOD):
            data = _idx_get(
                client,
                IDX_REPORTS_URL,
                IDX_REPORTS_PAGE,
                {
                    "indexFrom": page * REPORT_PAGE_SIZE + 1,
                    "pageSize": REPORT_PAGE_SIZE,
                    "year": year,
                    "reportType": "rdf",
                    "EmitenType": "s",
                    "periode": period,
                    "kodeEmiten": "",
                    "SortColumn": "FileModified",
                    "SortOrder": "desc",
                },
            )
            rows = data.get("Results") or []
            if not rows:
                break
            reached_older_month = False
            for row in rows:
                modified = str(row.get("File_Modified") or "")
                if len(modified) >= 10:
                    modified_date = date.fromisoformat(modified[:10])
                    if modified_date < first_of_month:
                        reached_older_month = True
                        continue
                    if modified_date.year == year and modified_date.month == month:
                        item = _report_event(row)
                        if item:
                            found[item["id"]] = item
            if reached_older_month or len(rows) < REPORT_PAGE_SIZE:
                break
    return list(found.values())


def _load_month(year: int, month: int) -> dict[str, Any]:
    key = f"{year:04d}-{month:02d}"
    now = time.time()
    with _cache_lock:
        cached = _cache.get(key)
        if cached and now - cached["at"] < IDX_TTL_SECONDS:
            from stockai.data.usage import get_usage_tracker

            get_usage_tracker().record("idx", "cache")
            return cached["data"]

    events: list[dict[str, Any]] = []
    reports: list[dict[str, Any]] = []
    warnings: list[str] = []
    try:
        with httpx.Client(timeout=20, headers={"User-Agent": "StockAI/1.0 (+https://www.idx.id/)"}) as client:
            events = _fetch_calendar(client, year, month)
            try:
                reports = _fetch_reports(client, year, month)
            except Exception as exc:
                logger.warning("IDX report calendar fetch failed for %s: %s", key, exc)
                warnings.append("Laporan keuangan tidak dapat dimuat saat ini.")
    except Exception as exc:
        logger.warning("IDX corporate calendar fetch failed for %s: %s", key, exc)
        warnings.append("Jadwal aksi korporasi BEI tidak dapat dimuat saat ini.")
        # Try reports independently if the corporate calendar endpoint is down.
        try:
            with httpx.Client(timeout=20, headers={"User-Agent": "StockAI/1.0 (+https://www.idx.id/)"}) as client:
                reports = _fetch_reports(client, year, month)
        except Exception as report_exc:
            logger.warning("IDX report fetch failed for %s: %s", key, report_exc)
            warnings.append("Laporan keuangan tidak dapat dimuat saat ini.")

    if not events and not reports and len(warnings) == 2:
        raise HTTPException(status_code=502, detail="Data kalender BEI sedang tidak tersedia.")

    result = {
        "month": key,
        "events": sorted(events, key=lambda item: (item["date"], item["code"], item["description"])),
        "reports": sorted(reports, key=lambda item: (item["date"], item["code"]), reverse=True),
        "warnings": warnings,
        "source": IDX_BASE,
        "updated_at": datetime.now(ZoneInfo("Asia/Jakarta")).isoformat(timespec="seconds"),
    }
    with _cache_lock:
        _cache[key] = {"at": time.time(), "data": result}
    return result


@calendar_api_router.get("/calendar")
def get_calendar(month: str = Query(..., pattern=r"^\d{4}-(0[1-9]|1[0-2])$")) -> dict[str, Any]:
    """Return official IDX corporate events and financial report publication dates for a month."""
    year, month_number = map(int, month.split("-"))
    return _load_month(year, month_number)


@calendar_api_router.get("/idx/financial-reports")
def issuer_financial_reports(symbol: str = Query(..., min_length=2, max_length=10, pattern="^[A-Za-z0-9]+$")) -> dict[str, Any]:
    """Latest official IDX financial-report filings and their attached documents."""
    import re

    code = symbol.strip().upper()
    if not re.fullmatch(r"[A-Z0-9]{2,10}", code):
        raise HTTPException(status_code=422, detail="Kode saham tidak valid.")
    now = time.time()
    with _issuer_reports_lock:
        cached = _issuer_reports_cache.get(code)
        if cached and now - cached["at"] < 60 * 60:
            from stockai.data.usage import get_usage_tracker

            get_usage_tracker().record("idx", "cache")
            return cached["data"]
    from stockai.data.usage import get_usage_tracker

    reports: dict[str, dict[str, Any]] = {}
    try:
        with httpx.Client(timeout=25, headers={"User-Agent": "StockAI/1.0", "Referer": IDX_REPORTS_PAGE, "Accept": "application/json"}) as client:
            for period in ("tw1", "tw2", "tw3", "audit"):
                payload = _idx_get(
                    client,
                    IDX_REPORTS_URL,
                    IDX_REPORTS_PAGE,
                    {
                        "indexFrom": 1,
                        "pageSize": 100,
                        "year": datetime.now(ZoneInfo("Asia/Jakarta")).year,
                        "reportType": "rdf",
                        "EmitenType": "s",
                        "periode": period,
                        "kodeEmiten": code,
                        "SortColumn": "FileModified",
                        "SortOrder": "desc",
                    },
                )
                for row in payload.get("Results") or []:
                    if str(row.get("KodeEmiten") or "").strip().upper() != code:
                        continue
                    report = _report_event(row)
                    if report:
                        reports[report["id"]] = report
        ordered = sorted(reports.values(), key=lambda item: (item["date"], item["period"]), reverse=True)
        result = {
            "symbol": code,
            "reports": ordered[:30],
            "source": "BEI",
            "source_url": f"{IDX_REPORTS_PAGE}?kodeEmiten={code}",
            "updated_at": datetime.now(ZoneInfo("Asia/Jakarta")).isoformat(timespec="seconds"),
            "note": "Dokumen resmi dari BEI. Angka laporan tidak diubah atau dinormalisasi aplikasi.",
        }
    except Exception as exc:
        logger.warning("IDX financial reports fetch failed for %s: %s", code, exc)
        if cached:
            return cached["data"]
        raise HTTPException(status_code=502, detail=f"Laporan keuangan BEI untuk {code} belum tersedia.") from exc

    with _issuer_reports_lock:
        _issuer_reports_cache[code] = {"at": time.time(), "data": result}
    return result
