"""Count outgoing requests to external data sources, per source and outcome.

Yahoo Finance (yfinance) and the news sites publish no quota: they throttle
silently and answer HTTP 429 when they decide a client is asking too much. So
there is no "percent of limit" to report. What can be measured, and is shown on
the dashboard, is how many requests this server made, how many failed, how many
were rate limited (429) and how many price reads were served from the local
store instead of the network.

Counts live in memory for the running process (reset on restart).
"""

from __future__ import annotations

import threading
import time
from collections import deque
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Iterator

OK = "ok"
ERROR = "error"
RATE_LIMITED = "rate_limited"
CACHE = "cache"
OUTCOMES = (OK, ERROR, RATE_LIMITED, CACHE)

SOURCES: dict[str, str] = {
    "yahoo": "Yahoo Finance (yfinance)",
    "google_news": "Google News RSS",
    "yahoo_news": "Yahoo Finance RSS",
    "kontan": "Kontan",
    "bisnis": "Bisnis.com",
    "cnbc": "CNBC Indonesia",
    "detik": "Detik Finance",
    "cryptowave": "Cryptowave",
    "firecrawl": "Firecrawl",
    "idx": "Bursa Efek Indonesia (BEI)",
}

HOUR = 3600
DAY = 24 * HOUR
THROTTLED_WINDOW = 15 * 60  # a 429 this recent marks the source as throttled
MAX_EVENTS = 50_000
MAX_MESSAGE = 200
RATE_LIMIT_MARKERS = ("429", "too many requests", "rate limit", "ratelimit")


def is_rate_limit(error: BaseException | str) -> bool:
    if not isinstance(error, str) and type(error).__name__ == "YFRateLimitError":
        return True
    text = str(error).lower()
    return any(marker in text for marker in RATE_LIMIT_MARKERS)


@dataclass
class _LastError:
    at: float
    message: str
    rate_limited: bool


class UsageTracker:
    """Thread-safe rolling log of (time, source, outcome)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._events: deque[tuple[float, str, str]] = deque(maxlen=MAX_EVENTS)
        self._last_error: dict[str, _LastError] = {}
        self._last_ok: dict[str, float] = {}
        self._totals: dict[str, dict[str, int]] = {}
        self.started_at = time.time()

    def record(self, source: str, outcome: str, message: str | None = None) -> None:
        if outcome not in OUTCOMES:
            raise ValueError(f"Unknown outcome {outcome!r}")
        now = time.time()
        with self._lock:
            self._events.append((now, source, outcome))
            totals = self._totals.setdefault(source, dict.fromkeys(OUTCOMES, 0))
            totals[outcome] += 1
            if outcome == OK:
                self._last_ok[source] = now
            elif outcome in (ERROR, RATE_LIMITED):
                self._last_error[source] = _LastError(
                    now, (message or "")[:MAX_MESSAGE], outcome == RATE_LIMITED
                )

    def record_error(self, source: str, error: BaseException | str) -> None:
        self.record(source, RATE_LIMITED if is_rate_limit(error) else ERROR, str(error))

    @contextmanager
    def track(self, source: str) -> Iterator[None]:
        """Record one request: ok if the block finishes, error / rate_limited if it raises."""
        try:
            yield
        except Exception as e:
            self.record_error(source, e)
            raise
        self.record(source, OK)

    def record_feed(self, source: str, feed: Any) -> None:
        """Record a feedparser result (feedparser does not raise on HTTP errors)."""
        status = getattr(feed, "status", None) or (feed.get("status") if hasattr(feed, "get") else None)
        if status == 429:
            self.record(source, RATE_LIMITED, "HTTP 429 Too Many Requests")
        elif status is not None and status >= 400:
            self.record(source, ERROR, f"HTTP {status}")
        elif getattr(feed, "bozo", False) and not getattr(feed, "entries", None):
            self.record_error(source, getattr(feed, "bozo_exception", "Feed tidak bisa dibaca"))
        else:
            self.record(source, OK)

    def snapshot(self) -> dict[str, Any]:
        now = time.time()
        with self._lock:
            events = list(self._events)
            last_error = dict(self._last_error)
            last_ok = dict(self._last_ok)
            totals = {k: dict(v) for k, v in self._totals.items()}

        def window(seconds: int) -> dict[str, dict[str, int]]:
            counts: dict[str, dict[str, int]] = {}
            for ts, source, outcome in events:
                if now - ts <= seconds:
                    counts.setdefault(source, dict.fromkeys(OUTCOMES, 0))[outcome] += 1
            return counts

        hour, day = window(HOUR), window(DAY)
        sources = []
        for key, label in SOURCES.items():
            h = hour.get(key, dict.fromkeys(OUTCOMES, 0))
            d = day.get(key, dict.fromkeys(OUTCOMES, 0))
            err = last_error.get(key)
            ok_at = last_ok.get(key)
            sources.append({
                "source": key,
                "label": label,
                "last_hour": h,
                "last_24h": d,
                "total": totals.get(key, dict.fromkeys(OUTCOMES, 0)),
                "success_pct_24h": _pct(d[OK] + d[CACHE], d[OK] + d[CACHE] + d[ERROR] + d[RATE_LIMITED]),
                "cache_pct_24h": _pct(d[CACHE], d[OK] + d[CACHE] + d[ERROR] + d[RATE_LIMITED]),
                "last_ok_at": _iso(ok_at),
                "last_error": None if err is None else {
                    "at": _iso(err.at), "message": err.message, "rate_limited": err.rate_limited,
                },
                "status": _status(now, ok_at, err, d),
            })
        return {"started_at": _iso(self.started_at), "generated_at": _iso(now), "sources": sources}


def _pct(part: int, whole: int) -> float | None:
    return round(part / whole * 100, 1) if whole else None


def _iso(ts: float | None) -> str | None:
    return None if ts is None else datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()


def _status(now: float, ok_at: float | None, err: _LastError | None, day: dict[str, int]) -> str:
    """idle | ok | throttled | error — judged by the most recent signal."""
    if err and err.rate_limited and now - err.at <= THROTTLED_WINDOW:
        return "throttled"
    if err and (ok_at is None or err.at > ok_at) and now - err.at <= DAY:
        return "error"
    if sum(day.values()) == 0:
        return "idle"
    return "ok"


_tracker = UsageTracker()


def get_usage_tracker() -> UsageTracker:
    return _tracker
