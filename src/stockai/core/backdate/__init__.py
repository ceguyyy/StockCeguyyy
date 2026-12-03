"""Backdate analysis: analyze a stock as of a past date, with what happened next.

    from stockai.core.backdate import analyze_and_save
    saved, ai_error = analyze_and_save("BBCA", date(2025, 6, 30), with_ai=True)
"""

from __future__ import annotations

import logging
from dataclasses import replace
from datetime import date

from stockai.core.backdate.analysis import (
    BackdateError,
    BackdateResult,
    Outcome,
    Scores,
    run_backdate,
)
from stockai.core.backdate.repository import (
    SavedAnalysis,
    get_analysis,
    list_analyses,
    save_analysis,
)

logger = logging.getLogger(__name__)


def analyze_and_save(
    symbol: str,
    as_of: date,
    with_ai: bool = False,
    until: date | None = None,
    forecast_days: int | None = None,
) -> tuple[SavedAnalysis, str | None]:
    """Run the analysis, optionally add AI commentary, and save it locally.

    An AI failure does not fail the analysis: the numbers are saved and the
    error message is returned alongside.
    """
    result = run_backdate(symbol, as_of, until, forecast_days=forecast_days)
    ai_text = ai_model = ai_error = None
    if with_ai:
        from stockai.core.backdate.ai import summarize

        result = _with_ai_context(result, as_of)
        try:
            summary = summarize(result)
            ai_text, ai_model = summary.text, summary.model
            result = replace(result, ai_verdict=summary.verdict)
        except Exception as e:
            logger.warning("AI summary failed for %s: %s", result.symbol, e)
            ai_error = str(e)
    return save_analysis(result, ai_text, ai_model), ai_error


def _with_ai_context(result: BackdateResult, as_of: date) -> BackdateResult:
    """Add the stock's track record and (for today) news. Failures only drop that context."""
    from stockai.core.backdate.analysis import load_prices
    from stockai.core.backdate.context import recent_news, track_record

    record = news = None
    try:
        record = track_record(result.symbol, result.trading_date, load_prices(result.symbol, as_of))
    except Exception as e:
        logger.warning("Track record for %s failed: %s", result.symbol, e)
    news = recent_news(result.symbol, result.trading_date)
    return replace(result, track_record=record, news=news)


__all__ = [
    "BackdateError",
    "BackdateResult",
    "Outcome",
    "SavedAnalysis",
    "Scores",
    "analyze_and_save",
    "get_analysis",
    "list_analyses",
    "run_backdate",
]
