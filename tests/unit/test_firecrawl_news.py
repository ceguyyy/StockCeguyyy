"""Firecrawl news search (SDK v4, search-only): dates, sources, limits, failures. No network."""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from stockai.core.sentiment import news
from stockai.core.sentiment.news import FIRECRAWL_SEARCH_LIMIT, NewsAggregator, firecrawl_source, parse_relative_date

NOW = datetime(2026, 12, 4, 0, 0, tzinfo=timezone.utc)


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("10 hours ago", NOW - timedelta(hours=10)),
        ("1 hour ago", NOW - timedelta(hours=1)),
        ("2 days ago", NOW - timedelta(days=2)),
        ("3 weeks ago", NOW - timedelta(weeks=3)),
        ("1 month ago", NOW - timedelta(days=30)),
        ("45 minutes ago", NOW - timedelta(minutes=45)),
        ("Dec 3, 2026", None),
        (None, None),
    ],
)
def test_parse_relative_date(text, expected):
    assert parse_relative_date(text, now=NOW) == expected


@pytest.mark.parametrize(
    ("url", "snippet", "expected"),
    [
        ("https://finansial.bisnis.com/read/1", "", "Bisnis.com"),
        ("https://www.periskop.id/a", "", "periskop.id"),
        ("https://www.google.com/url?q=CAES", "Periskop.id - Investor asing mencatat", "Periskop.id"),
        ("https://www.google.com/url?q=CAES", "Saham BBCA turun hari ini", "Firecrawl"),
    ],
)
def test_firecrawl_source(url, snippet, expected):
    assert firecrawl_source(url, snippet) == expected


class FakeClient:
    def __init__(self, items=None, error=None):
        self.items = items or []
        self.error = error
        self.calls = []

    def search(self, query, **kwargs):
        self.calls.append((query, kwargs))
        if self.error:
            raise self.error
        return SimpleNamespace(web=None, news=self.items)


def item(title, url="https://finansial.bisnis.com/read/1", snippet="Ringkasan berita.", date="10 hours ago"):
    return SimpleNamespace(title=title, url=url, snippet=snippet, date=date)


def test_search_only_news_with_capped_limit(monkeypatch):
    client = FakeClient([item("Saham BBCA turun tajam hari ini"), item("Pendek"), item("Tanpa URL panjang judul", url="")])
    monkeypatch.setattr(news, "_get_firecrawl_client", lambda: client)

    articles = NewsAggregator().fetch_firecrawl_news("bbca.jk", max_articles=15)

    query, kwargs = client.calls[0]
    assert query.startswith("BBCA OR ")
    assert kwargs["sources"] == ["news"]
    assert kwargs["limit"] == FIRECRAWL_SEARCH_LIMIT
    assert "scrape_options" not in kwargs  # no per-page scraping credits
    assert [a.title for a in articles] == ["Saham BBCA turun tajam hari ini"]
    assert articles[0].source == "Bisnis.com"
    assert articles[0].content == "Ringkasan berita."
    assert articles[0].published_at is not None
    assert articles[0].symbol == "BBCA"


def test_search_failure_returns_empty(monkeypatch):
    monkeypatch.setattr(news, "_get_firecrawl_client", lambda: FakeClient(error=RuntimeError("402 payment required")))
    assert NewsAggregator().fetch_firecrawl_news("BBCA") == []


def test_no_client_skips_firecrawl(monkeypatch):
    monkeypatch.setattr(news, "_get_firecrawl_client", lambda: None)
    assert NewsAggregator().fetch_firecrawl_news("BBCA") == []
