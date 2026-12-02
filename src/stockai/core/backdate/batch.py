"""Fill the backdate history for a date range, and read back the saved forecasts.

A batch runs the normal as-of analysis for many dates (daily, weekly or monthly),
so every one of those dates gets a saved signal and price forecast. The Analyze
page then shows those past forecasts against what really happened.
"""

from __future__ import annotations

import calendar
import logging
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any, Literal

from sqlalchemy import select

from stockai.core.backdate.analysis import BackdateError, validate_as_of
from stockai.data.database import init_database, session_scope
from stockai.data.models import BackdateAnalysis

logger = logging.getLogger(__name__)

Step = Literal["daily", "weekly", "monthly"]
STEPS: tuple[Step, ...] = ("daily", "weekly", "monthly")
MAX_BATCH_RUNS = 120
MAX_BATCH_AI_RUNS = 20  # each AI run is a model call: keep a batch from taking many minutes
MAX_FORECAST_HISTORY = 200


def _add_months(day: date, months: int) -> date:
    month_index = day.month - 1 + months
    year, month = day.year + month_index // 12, month_index % 12 + 1
    return date(year, month, min(day.day, calendar.monthrange(year, month)[1]))


def batch_dates(start: date, end: date, step: Step) -> list[date]:
    """Analysis dates from start to end (inclusive). Daily skips weekends; weekly/monthly
    dates that fall on a weekend are kept: the analysis then uses the previous close."""
    if start > end:
        raise BackdateError("Tanggal mulai harus sebelum tanggal akhir.")
    if step not in STEPS:
        raise BackdateError(f"Langkah harus salah satu dari {', '.join(STEPS)}.")
    days: list[date] = []
    if step == "daily":
        d = start
        while d <= end:
            if d.weekday() < 5:
                days.append(d)
            d += timedelta(days=1)
    elif step == "weekly":
        d = start
        while d <= end:
            days.append(d)
            d += timedelta(days=7)
    else:
        k = 0
        while (d := _add_months(start, k)) <= end:
            days.append(d)
            k += 1
    return days


def existing_as_of_dates(symbol: str) -> set[str]:
    """As-of dates that already have a saved analysis for this symbol."""
    init_database()
    with session_scope() as session:
        rows = session.scalars(
            select(BackdateAnalysis.as_of_date).where(BackdateAnalysis.symbol == symbol.strip().upper())
        )
        return {r.date().isoformat() for r in rows}


@dataclass
class BatchResult:
    symbol: str
    requested: int
    created_ids: list[int] = field(default_factory=list)
    skipped_existing: list[str] = field(default_factory=list)
    failed: list[dict[str, str]] = field(default_factory=list)
    ai_errors: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "symbol": self.symbol,
            "requested": self.requested,
            "created": len(self.created_ids),
            "created_ids": self.created_ids,
            "skipped_existing": self.skipped_existing,
            "failed": self.failed,
            "ai_errors": self.ai_errors,
        }


def run_batch(
    symbol: str,
    start: date,
    end: date,
    step: Step = "weekly",
    *,
    forecast_days: int | None = None,
    with_ai: bool = False,
    skip_existing: bool = True,
) -> BatchResult:
    """Run and save an as-of analysis for every date in the range. One bad date does not stop the rest."""
    from stockai.core.backdate import analyze_and_save

    symbol = symbol.strip().upper()
    validate_as_of(end)
    days = batch_dates(start, end, step)
    limit = MAX_BATCH_AI_RUNS if with_ai else MAX_BATCH_RUNS
    if len(days) > limit:
        raise BackdateError(
            f"{len(days)} tanggal terlalu banyak (maks {limit}{' dengan AI' if with_ai else ''}). "
            "Perkecil rentang atau pakai langkah mingguan/bulanan."
        )

    result = BatchResult(symbol=symbol, requested=len(days))
    existing = existing_as_of_dates(symbol) if skip_existing else set()
    for day in days:
        iso = day.isoformat()
        if iso in existing:
            result.skipped_existing.append(iso)
            continue
        try:
            saved, ai_error = analyze_and_save(symbol, day, with_ai=with_ai, forecast_days=forecast_days)
        except BackdateError as e:
            result.failed.append({"date": iso, "error": str(e)})
            continue
        except Exception as e:  # e.g. a network error for one date
            logger.warning("Batch backdate %s %s failed: %s", symbol, iso, e)
            result.failed.append({"date": iso, "error": str(e)})
            continue
        result.created_ids.append(saved.id)
        if ai_error:
            result.ai_errors += 1
    return result


def forecast_history(symbol: str, limit: int = MAX_FORECAST_HISTORY) -> list[dict[str, Any]]:
    """Saved analyses of a symbol that carry a forecast, newest trading date first.

    When the same trading date was analysed more than once with the same horizon,
    one analysis is kept: the newest one with an AI verdict (so a later run without
    AI, or one whose AI reply had no verdict, does not hide the AI's call), else the newest.
    """
    from stockai.core.backdate.repository import list_analyses

    def ai_rank(verdict: dict[str, Any] | None) -> int:
        return 0 if not verdict else 1 if verdict.get("target") is None else 2

    by_key: dict[tuple[str, int], dict[str, Any]] = {}
    for a in list_analyses(symbol, min(limit, MAX_FORECAST_HISTORY)):  # newest first
        f = a.result.get("forecast")
        if not f or not f.get("points"):
            continue
        key = (a.trading_date, int(f.get("horizon", len(f["points"]))))
        kept = by_key.get(key)
        if kept is not None and ai_rank(a.result.get("ai_verdict")) <= ai_rank(kept["ai_verdict"]):
            continue
        by_key[key] = {
            "id": a.id,
            "as_of_date": a.as_of_date,
            "trading_date": a.trading_date,
            "close": a.close,
            "signal": a.signal,
            "created_at": a.created_at,
            "ai_verdict": a.result.get("ai_verdict"),
            "forecast": {
                "last_date": f["last_date"],
                "last_close": f["last_close"],
                "horizon": f.get("horizon", len(f["points"])),
                "points": f["points"],
            },
        }
    return sorted(by_key.values(), key=lambda i: i["trading_date"], reverse=True)
