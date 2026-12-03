"""IHSG statistics and AI commentary.

GET  /api/market/ihsg/outlook?days=7   signal, scores and H+1..H+N forecast
POST /api/market/ihsg/ai               AI commentary, saved to the backdate history as "IHSG"
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from stockai.core.backdate.analysis import IHSG_SYMBOL, BackdateError
from stockai.core.backdate.ihsg import analyze_ihsg, analyze_ihsg_and_save
from stockai.core.forecast import DEFAULT_HORIZON, MAX_HORIZON
from stockai.web.backdate_routes import BackdateOut
from stockai.web.forecast_routes import outlook_payload
from stockai.web.sector_routes import market_breadth
from stockai.web.security import require_local_same_origin

ihsg_api_router = APIRouter(tags=["ihsg"])


class IhsgAiIn(BaseModel):
    forecast_days: int = Field(default=DEFAULT_HORIZON, ge=1, le=MAX_HORIZON)


@ihsg_api_router.get("/market/ihsg/outlook")
def ihsg_outlook(days: int = Query(DEFAULT_HORIZON, ge=1, le=MAX_HORIZON, description="Trading days ahead")) -> dict:
    """IHSG signal as of the latest close, the scores behind it, and a statistical forecast."""
    try:
        result = analyze_ihsg(forecast_days=days)
    except BackdateError as e:
        raise HTTPException(status_code=422, detail=str(e))
    if result.forecast is None:
        raise HTTPException(status_code=422, detail="Riwayat IHSG belum cukup untuk prediksi statistik.")
    return outlook_payload(IHSG_SYMBOL, result, result.forecast)


@ihsg_api_router.post("/market/ihsg/ai", response_model=BackdateOut, dependencies=[Depends(require_local_same_origin)])
def ihsg_ai(body: IhsgAiIn) -> BackdateOut:
    """AI reads IHSG technicals, forecast, track record, market breadth and market news."""
    try:
        saved, ai_error = analyze_ihsg_and_save(forecast_days=body.forecast_days, breadth=market_breadth())
    except BackdateError as e:
        raise HTTPException(status_code=422, detail=str(e))
    return BackdateOut(**saved.to_dict(), ai_error=ai_error)
