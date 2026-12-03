"""IHSG (^JKSE) analysis: the same statistics and AI commentary as a stock, for the index.

    from stockai.core.backdate.ihsg import analyze_ihsg, analyze_ihsg_and_save
    result = analyze_ihsg(forecast_days=7)                      # signal, scores, forecast
    saved, ai_error = analyze_ihsg_and_save(breadth=breadth)    # + AI, saved as symbol "IHSG"

Differences from a stock: prices come from the cached IHSG history, the forecast
gets no IHSG market context (it would be the series itself), news is general
Indonesian market news, and the AI also reads the day's market breadth.
"""

from __future__ import annotations

import logging
from dataclasses import replace
from datetime import date
from typing import Any

from stockai.core.backdate.analysis import (
    IHSG_SYMBOL,
    BackdateError,
    BackdateResult,
    analyze_prices,
    load_ihsg_prices,
)
from stockai.core.backdate.repository import SavedAnalysis, save_analysis

logger = logging.getLogger(__name__)

MARKET_NEWS_ARTICLES = 20


def analyze_ihsg(as_of: date | None = None, forecast_days: int | None = None) -> BackdateResult:
    """Signal, scores and forecast for IHSG as of the latest close (or `as_of`)."""
    prices = load_ihsg_prices()
    if prices.empty:
        raise BackdateError("Riwayat IHSG belum tersedia dari Yahoo Finance.")
    return analyze_prices(IHSG_SYMBOL, as_of or date.today(), prices, forecast_days=forecast_days)


def market_news() -> dict[str, Any] | None:
    """Sentiment of recent general Indonesian market news; None when news cannot be fetched."""
    from stockai.core.backdate.context import news_context
    from stockai.core.sentiment import NewsAggregator, SentimentAnalyzer

    try:
        articles = NewsAggregator().get_market_news(max_articles=MARKET_NEWS_ARTICLES)
        if not articles:
            return None
        return news_context(SentimentAnalyzer().aggregate_sentiment(articles, IHSG_SYMBOL).to_dict())
    except Exception as e:
        logger.warning("Market news for IHSG AI failed: %s", e)
        return None


def _track_record(result: BackdateResult) -> dict[str, Any] | None:
    from stockai.core.backdate.context import track_record

    try:
        return track_record(IHSG_SYMBOL, result.trading_date, load_ihsg_prices())
    except Exception as e:
        logger.warning("Track record for IHSG failed: %s", e)
        return None


def analyze_ihsg_and_save(
    forecast_days: int | None = None,
    with_ai: bool = True,
    breadth: dict[str, Any] | None = None,
) -> tuple[SavedAnalysis, str | None]:
    """Analyze IHSG as of today, add AI commentary, and save it to the backdate history.

    As with stocks, an AI failure does not fail the analysis: the numbers are
    saved and the error message is returned alongside.
    """
    result = analyze_ihsg(forecast_days=forecast_days)
    ai_text = ai_model = ai_error = None
    if with_ai:
        from stockai.core.backdate.ai import summarize

        result = replace(result, track_record=_track_record(result), news=market_news(), market=breadth)
        try:
            summary = summarize(result)
            ai_text, ai_model = summary.text, summary.model
            result = replace(result, ai_verdict=summary.verdict)
        except Exception as e:
            logger.warning("AI summary failed for IHSG: %s", e)
            ai_error = str(e)
    return save_analysis(result, ai_text, ai_model), ai_error
