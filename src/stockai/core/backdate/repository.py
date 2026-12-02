"""Save and read back backdate analyses in the local database."""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import date, datetime, timezone

from sqlalchemy import select

from stockai.core.backdate.analysis import BackdateResult
from stockai.data.database import init_database, session_scope
from stockai.data.models import BackdateAnalysis

DEFAULT_HISTORY_LIMIT = 20
MAX_HISTORY_LIMIT = 200


@dataclass(frozen=True)
class SavedAnalysis:
    id: int
    symbol: str
    as_of_date: str
    trading_date: str
    close: float
    signal: str
    ai_summary: str | None
    ai_model: str | None
    created_at: str
    result: dict

    def to_dict(self, include_result: bool = True) -> dict:
        data = self.__dict__.copy()
        if not include_result:
            data.pop("result")
        return data


def _to_saved(row: BackdateAnalysis) -> SavedAnalysis:
    return SavedAnalysis(
        id=row.id,
        symbol=row.symbol,
        as_of_date=row.as_of_date.date().isoformat(),
        trading_date=row.trading_date.date().isoformat(),
        close=row.close,
        signal=row.signal,
        ai_summary=row.ai_summary,
        ai_model=row.ai_model,
        # Stored as naive UTC; say so, so browsers convert it to local time.
        created_at=row.created_at.replace(tzinfo=timezone.utc).isoformat(timespec="seconds"),
        result=json.loads(row.result_json),
    )


def _dt(iso_day: str) -> datetime:
    d = date.fromisoformat(iso_day)
    return datetime(d.year, d.month, d.day)


def save_analysis(
    result: BackdateResult, ai_summary: str | None = None, ai_model: str | None = None
) -> SavedAnalysis:
    init_database()
    with session_scope() as session:
        row = BackdateAnalysis(
            symbol=result.symbol,
            as_of_date=_dt(result.as_of_date),
            trading_date=_dt(result.trading_date),
            close=result.snapshot.close,
            signal=result.signal,
            result_json=json.dumps(result.to_dict(), ensure_ascii=False),
            ai_summary=ai_summary,
            ai_model=ai_model,
        )
        session.add(row)
        session.flush()
        return _to_saved(row)


def list_analyses(symbol: str | None = None, limit: int = DEFAULT_HISTORY_LIMIT) -> list[SavedAnalysis]:
    init_database()
    limit = max(1, min(limit, MAX_HISTORY_LIMIT))
    with session_scope() as session:
        query = select(BackdateAnalysis).order_by(BackdateAnalysis.created_at.desc(), BackdateAnalysis.id.desc())
        if symbol:
            query = query.where(BackdateAnalysis.symbol == symbol.strip().upper())
        return [_to_saved(r) for r in session.scalars(query.limit(limit))]


def get_analysis(analysis_id: int) -> SavedAnalysis | None:
    init_database()
    with session_scope() as session:
        row = session.get(BackdateAnalysis, analysis_id)
        return _to_saved(row) if row else None
