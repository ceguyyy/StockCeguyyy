"""Backdate analysis JSON API at /api/backdate/* and /api/prices/* (page lives in the React SPA)."""

from __future__ import annotations

import logging
from datetime import date as Date
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from stockai.core.backdate import (
    BackdateError,
    analyze_and_save,
    get_analysis,
    list_analyses,
)
from stockai.core.backdate.repository import list_analyses
from stockai.core.forecast import DEFAULT_HORIZON, MAX_HORIZON
from stockai.web.security import require_local_same_origin

logger = logging.getLogger(__name__)

backdate_api_router = APIRouter(tags=["backdate"])


class BackdateIn(BaseModel):
    symbol: str = Field(min_length=1, max_length=10, pattern=r"^[A-Za-z0-9]+$", examples=["BBCA"])
    date: Date = Field(examples=["2025-06-30"])
    ai: bool = Field(default=False, description="Add AI commentary (needs a configured LLM)")
    until: Optional[Date] = Field(
        default=None, description="Evaluate what happened only up to this date (default: latest)"
    )
    forecast_days: int = Field(
        default=DEFAULT_HORIZON, ge=1, le=MAX_HORIZON, description="Trading days the as-of forecast reaches"
    )


class SavedOut(BaseModel):
    id: int
    symbol: str
    as_of_date: str
    trading_date: str
    close: float
    signal: str
    ai_summary: Optional[str]
    ai_model: Optional[str]
    created_at: str
    result: Optional[dict[str, Any]] = None


class BackdateOut(SavedOut):
    ai_error: Optional[str] = None


class HistoryItemOut(SavedOut):
    return_to_latest_pct: Optional[float] = None
    ai_verdict: Optional[dict[str, Any]] = None
    ai_inputs: Optional[dict[str, Any]] = None  # what the AI was given besides the technicals


def _ai_inputs(result: dict[str, Any]) -> dict[str, Any]:
    forecast = result.get("forecast") or {}
    return {
        "forecast_days": forecast.get("horizon"),
        "track_record": (result.get("track_record") or {}).get("analisa_sebelumnya", 0),
        "news": (result.get("news") or {}).get("jumlah_artikel", 0),
        "breadth": bool(result.get("market")),
    }


class StoredPricesOut(BaseModel):
    symbol: str
    start_date: Date
    end_date: Date
    rows: int


@backdate_api_router.post(
    "/backdate", response_model=BackdateOut, dependencies=[Depends(require_local_same_origin)]
)
def create_backdate(body: BackdateIn) -> BackdateOut:
    """Analyze a stock as of `date`, add AI commentary if asked, and save it locally."""
    try:
        saved, ai_error = analyze_and_save(
            body.symbol, body.date, with_ai=body.ai, until=body.until, forecast_days=body.forecast_days
        )
    except BackdateError as e:
        raise HTTPException(status_code=422, detail=str(e))
    return BackdateOut(**saved.to_dict(), ai_error=ai_error)


@backdate_api_router.get("/backdate/history", response_model=list[HistoryItemOut])
def backdate_history(
    symbol: Optional[str] = Query(None, max_length=10),
    limit: Optional[int] = Query(None, ge=1),
) -> list[HistoryItemOut]:
    """Saved analyses, newest first (without the full result)."""
    return [
        HistoryItemOut(
            **a.to_dict(include_result=False),
            return_to_latest_pct=a.result.get("return_to_latest_pct"),
            ai_verdict=a.result.get("ai_verdict"),
            ai_inputs=_ai_inputs(a.result),
        )
        for a in list_analyses(symbol, limit)
    ]


class BatchIn(BaseModel):
    symbol: str = Field(min_length=1, max_length=10, pattern=r"^[A-Za-z0-9]+$", examples=["BBCA"])
    start: Date = Field(examples=["2026-01-02"])
    end: Date = Field(examples=["2026-11-27"])
    step: Literal["daily", "weekly", "monthly"] = "weekly"
    forecast_days: int = Field(default=DEFAULT_HORIZON, ge=1, le=MAX_HORIZON)
    ai: bool = Field(default=False, description="AI commentary for every date (slower; disabled by default)")
    skip_existing: bool = Field(default=True, description="Skip dates that already have an analysis")


@backdate_api_router.post("/backdate/batch", dependencies=[Depends(require_local_same_origin)])
def create_backdate_batch(body: BatchIn) -> dict[str, Any]:
    """Fill the history: run and save an as-of analysis (with forecast) for every date in the range."""
    from stockai.core.backdate.batch import run_batch

    try:
        result = run_batch(
            body.symbol,
            body.start,
            body.end,
            body.step,
            forecast_days=body.forecast_days,
            with_ai=body.ai,
            skip_existing=body.skip_existing,
        )
    except BackdateError as e:
        raise HTTPException(status_code=422, detail=str(e))
    return result.to_dict()


@backdate_api_router.get("/backdate/forecasts")
def backdate_forecasts(
    symbol: str = Query(..., min_length=1, max_length=10, pattern=r"^[A-Za-z0-9]+$"),
    limit: Optional[int] = Query(None, ge=1),
) -> list[dict[str, Any]]:
    """Forecasts saved with backdate analyses of a symbol, newest trading date first."""
    from stockai.core.backdate.batch import forecast_history

    return forecast_history(symbol, limit)


@backdate_api_router.get("/backdate/forecast-quality")
def backdate_forecast_quality(
    limit: Optional[int] = Query(None, ge=1),
) -> dict[str, Any]:
    """Aggregate saved statistical forecast backtests by horizon and OOS baseline."""
    by_horizon: dict[int, list[dict[str, Any]]] = {}
    for analysis in list_analyses(limit=limit):
        forecast = analysis.result.get("forecast") or {}
        backtest = forecast.get("backtest") or {}
        if not forecast or backtest.get("in_sample", True):
            continue
        try:
            horizon = int(forecast.get("horizon") or len(forecast.get("points") or []))
            samples = int(backtest.get("samples") or 0)
        except (TypeError, ValueError):
            continue
        if horizon < 1 or samples < 1:
            continue
        by_horizon.setdefault(horizon, []).append({"samples": samples, **backtest})

    horizons = []
    for horizon, rows in sorted(by_horizon.items()):
        samples = sum(row["samples"] for row in rows)
        comparable = [
            row for row in rows
            if isinstance(row.get("mape_last_pct"), (int, float))
            and isinstance(row.get("baseline_mape_last_pct"), (int, float))
        ]

        def weighted(key: str, source: list[dict[str, Any]] = rows) -> float | None:
            available = [(row[key], row["samples"]) for row in source if isinstance(row.get(key), (int, float))]
            total = sum(weight for _, weight in available)
            return round(sum(value * weight for value, weight in available) / total, 2) if total else None

        model_error = weighted("mape_last_pct", comparable) if comparable else weighted("mape_last_pct")
        baseline_error = weighted("baseline_mape_last_pct", comparable)
        horizons.append({
            "horizon": horizon,
            "forecast_runs": len(rows),
            "samples": samples,
            "comparison_samples": sum(row["samples"] for row in comparable),
            "model_mape_pct": model_error,
            "baseline_mape_pct": baseline_error,
            "model_better_pct": round((baseline_error - model_error) / baseline_error * 100, 2) if model_error is not None and baseline_error not in (None, 0) else None,
            "direction_hit_pct": weighted("direction_hit_last_pct"),
            "band_coverage_pct": weighted("band_coverage_pct"),
        })
    return {"source_runs": sum(item["forecast_runs"] for item in horizons), "horizons": horizons}


@backdate_api_router.get("/backdate/{analysis_id}", response_model=SavedOut)
def backdate_detail(analysis_id: int) -> SavedOut:
    """One saved analysis with its full result."""
    saved = get_analysis(analysis_id)
    if saved is None:
        raise HTTPException(status_code=404, detail=f"Analisa #{analysis_id} tidak ada")
    return SavedOut(**saved.to_dict())


@backdate_api_router.get("/prices/stored", response_model=list[StoredPricesOut])
def stored_prices() -> list[StoredPricesOut]:
    """Symbols whose daily prices are stored locally, with the covered date range."""
    from stockai.data.price_store import get_price_store

    return [
        StoredPricesOut(symbol=s.symbol, start_date=s.start_date, end_date=s.end_date, rows=s.rows)
        for s in get_price_store().list_symbols()
    ]


class DailyPriceOut(BaseModel):
    date: Date
    open: float
    high: float
    low: float
    close: float
    volume: int


@backdate_api_router.get("/prices/{symbol}/daily", response_model=list[DailyPriceOut])
def daily_prices(
    symbol: str,
    start: Date = Query(..., description="YYYY-MM-DD"),
    end: Date = Query(..., description="YYYY-MM-DD"),
) -> list[DailyPriceOut]:
    """Daily OHLCV for a date range (served from, and saved to, the local store)."""
    from datetime import datetime

    from stockai.data.sources.yahoo import YahooFinanceSource

    if not symbol.isalnum() or len(symbol) > 10:
        raise HTTPException(status_code=422, detail="Kode saham tidak valid")
    if start > end:
        raise HTTPException(status_code=422, detail="Rentang tanggal tidak valid")
    df = YahooFinanceSource().get_price_history(
        symbol.upper(),
        start=datetime(start.year, start.month, start.day),
        end=datetime(end.year, end.month, end.day),
    )
    return [
        DailyPriceOut(
            date=row.date.date(), open=row.open, high=row.high, low=row.low,
            close=row.close, volume=int(row.volume),
        )
        for row in df.itertuples(index=False)
    ]
