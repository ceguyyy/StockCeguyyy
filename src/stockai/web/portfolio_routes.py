"""Portfolio CRUD at /api/portfolio/positions and /api/portfolio/transactions.

Read-only P&L and analytics stay in routes.py (/api/portfolio, /api/portfolio/analytics).
Changes are local-only (require_local_same_origin), like the other write routes.
"""

from __future__ import annotations

import logging
from datetime import date as Date
from datetime import datetime, timedelta
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from stockai.web.security import require_local_same_origin

logger = logging.getLogger(__name__)

portfolio_api_router = APIRouter(tags=["portfolio"])

SYMBOL_FIELD = dict(min_length=1, max_length=10, pattern=r"^[A-Za-z0-9]+$")
MAX_SHARES = 10_000_000_000
MAX_PRICE = 100_000_000
MAX_NOTES = 500
guard = [Depends(require_local_same_origin)]


class BuyIn(BaseModel):
    symbol: str = Field(**SYMBOL_FIELD, examples=["BBCA"])
    shares: int = Field(gt=0, le=MAX_SHARES, description="Lembar saham (1 lot = 100 lembar)")
    price: float = Field(gt=0, le=MAX_PRICE)
    date: Optional[Date] = None
    notes: Optional[str] = Field(default=None, max_length=MAX_NOTES)


class UpdateIn(BaseModel):
    shares: int = Field(gt=0, le=MAX_SHARES)
    avg_price: float = Field(gt=0, le=MAX_PRICE)
    purchase_date: Optional[Date] = None
    notes: Optional[str] = Field(default=None, max_length=MAX_NOTES)


class SellIn(BaseModel):
    shares: Optional[int] = Field(default=None, gt=0, le=MAX_SHARES, description="Kosong = jual semua")
    price: float = Field(gt=0, le=MAX_PRICE)
    date: Optional[Date] = None
    notes: Optional[str] = Field(default=None, max_length=MAX_NOTES)


def _symbol(raw: str) -> str:
    symbol = raw.strip().upper()
    if not symbol.isalnum() or len(symbol) > 10:
        raise HTTPException(status_code=422, detail="Kode saham tidak valid")
    return symbol


def _dt(day: Optional[Date]) -> Optional[datetime]:
    if day is None:
        return None
    if day > Date.today():
        raise HTTPException(status_code=422, detail="Tanggal tidak boleh di masa depan")
    return datetime(day.year, day.month, day.day)


def _manager():
    from stockai.core.portfolio import PortfolioManager
    from stockai.data.database import init_database

    init_database()
    return PortfolioManager()


def _require_listed(symbol: str) -> None:
    """Reject typos: the symbol must have recent prices on Yahoo (IDX, .JK)."""
    from stockai.data.sources.yahoo import YahooFinanceSource

    today = datetime.now()
    df = YahooFinanceSource().get_price_history(symbol, start=today - timedelta(days=14), end=today)
    if df.empty:
        raise HTTPException(status_code=422, detail=f"{symbol} tidak ditemukan di bursa (IDX).")


@portfolio_api_router.get("/portfolio/positions")
def list_positions() -> list[dict[str, Any]]:
    """Stored positions as entered (shares, average price, date, notes), without live prices."""
    return _manager().get_positions()


@portfolio_api_router.post("/portfolio/positions", status_code=201, dependencies=guard)
def buy(body: BuyIn) -> dict[str, Any]:
    """Buy: open a position, or add to one (the average price is re-weighted)."""
    symbol = _symbol(body.symbol)
    _require_listed(symbol)
    try:
        return _manager().add_position(symbol, body.shares, body.price, _dt(body.date), body.notes)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


@portfolio_api_router.put("/portfolio/positions/{symbol}", dependencies=guard)
def update(symbol: str, body: UpdateIn) -> dict[str, Any]:
    """Correct a position (no transaction is recorded)."""
    try:
        return _manager().update_position(
            _symbol(symbol), body.shares, body.avg_price, _dt(body.purchase_date), body.notes
        )
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


@portfolio_api_router.post("/portfolio/positions/{symbol}/sell", dependencies=guard)
def sell(symbol: str, body: SellIn) -> dict[str, Any]:
    """Sell part or all of a position and record the realized P&L."""
    try:
        return _manager().remove_position(_symbol(symbol), body.shares, body.price, _dt(body.date), body.notes)
    except ValueError as e:
        status = 404 if "not found" in str(e).lower() else 422
        raise HTTPException(status_code=status, detail=str(e))


@portfolio_api_router.delete("/portfolio/positions/{symbol}", dependencies=guard)
def delete(symbol: str) -> dict[str, Any]:
    """Delete a position and its transactions (for one entered by mistake; use sell for a trade)."""
    symbol = _symbol(symbol)
    if not _manager().delete_position(symbol):
        raise HTTPException(status_code=404, detail=f"Tidak ada posisi {symbol}")
    return {"symbol": symbol, "deleted": True}


@portfolio_api_router.get("/portfolio/transactions")
def transactions(
    symbol: Optional[str] = Query(None, max_length=10),
    limit: int = Query(50, ge=1, le=500),
) -> list[dict[str, Any]]:
    """Buy/sell history, newest first."""
    return _manager().get_transactions(_symbol(symbol) if symbol else None, limit)
