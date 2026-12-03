"""Extra context for the AI judgment: the stock's own track record and recent news.

Track record: earlier saved analyses of the same stock (trading date strictly before
this analysis), scored only with prices up to this analysis date, so nothing from
after the date leaks in. It scores three things:

* the system signal  - did BUY/SELL point the right way 1 week / 1 month later?
* the price forecast - how far off was its last point, right direction, inside the band?
* the AI's own call  - did the AI direction / signal turn out right?

News: only for analyses of (about) today. News sources only serve recent articles,
so using them for a past date would mean reading the future.
"""

from __future__ import annotations

import logging
from datetime import date
from typing import Any

import pandas as pd

logger = logging.getLogger(__name__)

SIGNAL_HORIZONS = {"1_minggu": 5, "1_bulan": 21}
BULLISH = {"BUY", "STRONG_BUY"}
BEARISH = {"SELL", "STRONG_SELL"}
MAX_PAST_ANALYSES = 200
RECENT_EXAMPLES = 6
NEWS_MAX_AGE_DAYS = 3
NEWS_DAYS = 7
NEWS_HEADLINES = 6


def _pct(values: list[bool]) -> float | None:
    return round(sum(values) / len(values) * 100, 1) if values else None


def _mean(values: list[float]) -> float | None:
    return round(sum(values) / len(values), 2) if values else None


class _Closes:
    """Closes up to the analysis date, looked up by trading-day offset or by date."""

    def __init__(self, prices: pd.DataFrame, until: str):
        df = prices.dropna(subset=["close"]).sort_values("date")
        df = df[df["date"] <= pd.Timestamp(until)]
        self.dates = [pd.Timestamp(d).date().isoformat() for d in df["date"]]
        self.closes = df["close"].astype(float).tolist()
        self.index = {d: i for i, d in enumerate(self.dates)}

    def after(self, day: str, n: int) -> float | None:
        i = self.index.get(day)
        if i is None or i + n >= len(self.closes):
            return None
        return self.closes[i + n]

    def on_or_before(self, day: str) -> float | None:
        """Close on `day`, or the last close before it (holidays), if `day` is not after the data."""
        if not self.dates or day > self.dates[-1]:
            return None
        lo, hi = 0, len(self.dates)
        while lo < hi:
            mid = (lo + hi) // 2
            if self.dates[mid] <= day:
                lo = mid + 1
            else:
                hi = mid
        return self.closes[lo - 1] if lo else None


def _signal_right(signal: str, ret: float) -> bool | None:
    if signal in BULLISH:
        return ret > 0
    if signal in BEARISH:
        return ret < 0
    return None


def _direction_word(change: float, flat_pct: float = 0.5) -> str:
    return "NAIK" if change > flat_pct else "TURUN" if change < -flat_pct else "DATAR"


def track_record(symbol: str, trading_date: str, prices: pd.DataFrame) -> dict[str, Any] | None:
    """How earlier signals, forecasts and AI calls for this stock turned out, as of `trading_date`."""
    from stockai.core.backdate.repository import list_analyses

    closes = _Closes(prices, trading_date)
    past = sorted(
        (a for a in list_analyses(symbol, MAX_PAST_ANALYSES) if a.trading_date < trading_date),
        key=lambda a: a.trading_date,
    )
    # One analysis per trading date (the newest), so repeated runs do not count twice.
    unique = list({a.trading_date: a for a in past}.values())
    if not unique:
        return None

    by_signal: dict[str, dict[str, list]] = {}
    fc_err, fc_dir, fc_band = [], [], []
    ai_dir, ai_sig, ai_err, ai_band = [], [], [], []
    examples = []
    for a in unique:
        base = a.close
        rets = {k: (c / base - 1) * 100 for k, n in SIGNAL_HORIZONS.items() if (c := closes.after(a.trading_date, n))}
        stats = by_signal.setdefault(a.signal, {"n": [], **{k: [] for k in SIGNAL_HORIZONS}, "ret_1_bulan": []})
        stats["n"].append(1)
        for k, ret in rets.items():
            if (ok := _signal_right(a.signal, ret)) is not None:
                stats[k].append(ok)
        if "1_bulan" in rets:
            stats["ret_1_bulan"].append(rets["1_bulan"])

        example: dict[str, Any] = {"tanggal": a.trading_date, "sinyal": a.signal, "harga": base}
        if "1_bulan" in rets:
            example["return_1_bulan_pct"] = round(rets["1_bulan"], 2)

        f = a.result.get("forecast") or {}
        last = (f.get("points") or [None])[-1]
        if last and (actual := closes.on_or_before(last["date"])) is not None and last["date"] <= trading_date:
            fc_err.append(abs(last["price"] - actual) / actual * 100)
            if last["price"] != base and actual != base:
                fc_dir.append((last["price"] > base) == (actual > base))
            fc_band.append(last["low"] <= actual <= last["high"])
            example["prediksi_vs_asli"] = [last["price"], actual]

        v = a.result.get("ai_verdict") or {}
        days = int(v.get("jangka") or 0)
        if v and days and (end := closes.after(a.trading_date, days)) is not None:
            change = (end / base - 1) * 100
            if v.get("arah"):
                ai_dir.append(v["arah"] == _direction_word(change))
            if (ok := _signal_right(v.get("sinyal", ""), change)) is not None:
                ai_sig.append(ok)
            example["ai"] = f"{v.get('sinyal')} / {v.get('arah')} → asli {change:+.1f}%"
            if (target := v.get("target")) is not None:
                ai_err.append(abs(target - end) / end * 100)
                if v.get("low") is not None and v.get("high") is not None:
                    ai_band.append(v["low"] <= end <= v["high"])
                example["ai"] += f", target {target:.0f} vs asli {end:.0f}"
        examples.append(example)

    return {
        "analisa_sebelumnya": len(unique),
        "periode": [unique[0].trading_date, unique[-1].trading_date],
        "sinyal_sistem": {
            sig: {
                "jumlah": len(s["n"]),
                **{f"benar_{k}_pct": _pct(s[k]) for k in SIGNAL_HORIZONS},
                "rata2_return_1_bulan_pct": _mean(s["ret_1_bulan"]),
            }
            for sig, s in by_signal.items()
        },
        "prediksi_harga": {
            "dinilai": len(fc_err),
            "rata2_meleset_pct": _mean(fc_err),
            "arah_benar_pct": _pct(fc_dir),
            "masuk_rentang_pct": _pct(fc_band),
        },
        "penilaian_ai": {
            "dinilai": len(ai_dir),
            "arah_benar_pct": _pct(ai_dir),
            "sinyal_benar_pct": _pct(ai_sig),
            "target_dinilai": len(ai_err),
            "rata2_target_meleset_pct": _mean(ai_err),
            "masuk_rentang_pct": _pct(ai_band),
        },
        "contoh_terakhir": examples[-RECENT_EXAMPLES:],
    }


def recent_news(symbol: str, trading_date: str, today: date | None = None) -> dict[str, Any] | None:
    """News sentiment for an analysis of (about) today; None for older dates or when news fails."""
    today = today or date.today()
    if (today - date.fromisoformat(trading_date)).days > NEWS_MAX_AGE_DAYS:
        return None
    try:
        data = _cached_or_fresh_sentiment(symbol)
    except Exception as e:
        logger.warning("News for AI judgment failed (%s): %s", symbol, e)
        return None
    return news_context(data)


def news_context(data: dict[str, Any] | None) -> dict[str, Any] | None:
    """Aggregated sentiment (SentimentAnalyzer.to_dict) in the compact form the AI prompt reads."""
    if not data or not data.get("article_count"):
        return None
    return {
        "jumlah_artikel": data["article_count"],
        "skor_rata2": data.get("avg_sentiment_score"),  # -1 bearish .. 1 bullish
        "bullish": data.get("bullish_count"),
        "bearish": data.get("bearish_count"),
        "netral": data.get("neutral_count"),
        "dominan": data.get("dominant_label"),
        "judul": [
            {
                "judul": a.get("title"),
                "sumber": a.get("source"),
                "tanggal": (a.get("published_at") or "")[:10] or None,
                "sentimen": (a.get("sentiment") or {}).get("label"),
            }
            for a in (data.get("articles") or [])[:NEWS_HEADLINES]
        ],
    }


def _cached_or_fresh_sentiment(symbol: str) -> dict[str, Any] | None:
    """Reuse the sentiment the Analyze page already fetched (same cache key), else fetch it."""
    from stockai.core.sentiment import NewsAggregator, SentimentAnalyzer
    from stockai.data.cache import get_cache

    cache = get_cache()
    key = cache._make_key("sentiment", symbol, NEWS_DAYS)
    cached = cache.get(key)
    if cached is not None:
        return cached
    articles = NewsAggregator().fetch_all(symbol, max_articles=15, days_back=NEWS_DAYS)
    if not articles:
        return None
    data = SentimentAnalyzer().aggregate_sentiment(articles, symbol).to_dict()
    cache.set(key, data)
    return data
