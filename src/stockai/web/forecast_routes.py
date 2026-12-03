"""Today's signal (with the numbers behind it) and a short price forecast.

GET /api/stocks/{symbol}/outlook?days=7
"""

from __future__ import annotations

import logging
from datetime import date

from fastapi import APIRouter, HTTPException, Query

from stockai.core.backdate.analysis import BackdateError, BackdateResult, analyze_prices, load_ihsg_prices, load_prices
from stockai.core.forecast import DEFAULT_HORIZON, MAX_HORIZON, ForecastError, forecast_prices

logger = logging.getLogger(__name__)

forecast_api_router = APIRouter(tags=["forecast"])


@forecast_api_router.get("/stocks/{symbol}/outlook")
def stock_outlook(
    symbol: str,
    days: int = Query(DEFAULT_HORIZON, ge=1, le=MAX_HORIZON, description="Trading days ahead"),
) -> dict:
    """Signal as of the latest close, the scores that produced it, and an H+1..H+N forecast."""
    symbol = symbol.strip().upper()
    if not symbol.isalnum() or len(symbol) > 10:
        raise HTTPException(status_code=422, detail="Kode saham tidak valid")

    today = date.today()
    prices = load_prices(symbol, today)
    if prices.empty:
        raise HTTPException(status_code=404, detail=f"Tidak ada data harga untuk {symbol}")

    try:
        ihsg_prices = load_ihsg_prices()
        analysis = analyze_prices(symbol, today, prices, ihsg_prices=ihsg_prices)
        forecast = forecast_prices(prices, horizon=days, ihsg_prices=ihsg_prices)
    except (BackdateError, ForecastError) as e:
        raise HTTPException(status_code=422, detail=str(e))

    return outlook_payload(symbol, analysis, forecast.to_dict())


def outlook_payload(symbol: str, analysis: BackdateResult, forecast: dict | None) -> dict:
    """Response shape shared by stock and IHSG outlooks (the frontend's OutlookResponse)."""
    return {
        "symbol": symbol,
        "signal": {
            "signal": analysis.signal,
            "confidence": analysis.signal_confidence,
            "reasons": analysis.signal_reasons,
            "stop_loss": analysis.stop_loss,
            "target": analysis.target,
            "trading_date": analysis.trading_date,
            "scores": {
                "momentum": analysis.scores.momentum,
                "trend": analysis.scores.trend,
                "volatility": analysis.scores.volatility,
                "composite": analysis.scores.composite,
                "composite_month_before": analysis.scores.composite_month_before,
            },
            "rsi_14": analysis.snapshot.rsi_14,
        },
        "profile": analysis.profile,
        "forecast": forecast,
    }
