"""Cryptowave listing parser: dates in both formats, one card per article, no network."""

from datetime import datetime, timezone

import pytest

from stockai.core.sentiment import cryptowave
from stockai.core.sentiment.cryptowave import parse_cryptowave_date, parse_cryptowave_listing

LISTING = """
<div class="slider">
  <div class="slide">
    <a href="/articles/btc-51k"><img alt="BTC" src="/x.webp" /></a>
    <div>
      <div>Breaking News</div>
      <h2><a href="/articles/btc-51k"> Bitcoin Anjlok ke $51.000, Coinbase Umumkan Code Red</a></h2>
      <div>Dec  4, 2026 | 01:46 AM UTC</div>
      <p>Di tengah anjloknya harga Bitcoin ke level $51.000.</p>
    </div>
  </div>
  <div class="slide">
    <h2><a href="/articles/btc-50k">Bitcoin Lanjut Anjlok ke Area $50.000</a></h2>
    <div>Dec  3, 2026 | 19:55 PM UTC</div>
    <p>Bitcoin turun ke area $50.000.</p>
  </div>
</div>
<ul>
  <li>
    <span>News - Web3</span>
    <h3><a href="/articles/old-btc">800 Bitcoin Era Awal Kembali Bergerak</a></h3>
    <span>December  4, 2026 | 02:54 WIB</span>
  </li>
  <li><h3><a href="/articles/btc-51k">Bitcoin Anjlok ke $51.000 (duplikat)</a></h3></li>
  <li><h3><a href="/articles/short">Pendek</a></h3></li>
</ul>
"""


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Dec  4, 2026 | 01:46 AM UTC", datetime(2026, 12, 4, 1, 46, tzinfo=timezone.utc)),
        ("Dec  3, 2026 | 19:55 PM UTC", datetime(2026, 12, 3, 19, 55, tzinfo=timezone.utc)),
        ("Dec 3, 2026 | 12:10 AM UTC", datetime(2026, 12, 3, 0, 10, tzinfo=timezone.utc)),
        ("Dec 3, 2026 | 01:10 PM UTC", datetime(2026, 12, 3, 13, 10, tzinfo=timezone.utc)),
        ("December  4, 2026 | 02:54 WIB", datetime(2026, 12, 3, 19, 54, tzinfo=timezone.utc)),
        ("no date here", None),
    ],
)
def test_parse_cryptowave_date(text, expected):
    assert parse_cryptowave_date(text) == expected


def test_listing_gives_each_article_its_own_date_and_excerpt():
    articles = {a.url.rsplit("/", 1)[-1]: a for a in parse_cryptowave_listing(LISTING)}

    assert set(articles) == {"btc-51k", "btc-50k", "old-btc"}  # duplicate and too-short titles dropped
    assert articles["btc-51k"].title == "Bitcoin Anjlok ke $51.000, Coinbase Umumkan Code Red"
    assert articles["btc-51k"].content.startswith("Di tengah anjloknya")
    assert articles["btc-50k"].published_at == datetime(2026, 12, 3, 19, 55, tzinfo=timezone.utc)
    assert articles["btc-50k"].content == "Bitcoin turun ke area $50.000."
    # A card without an excerpt falls back to its title, never to a neighbour's text.
    assert articles["old-btc"].content == articles["old-btc"].title
    assert articles["old-btc"].published_at == datetime(2026, 12, 3, 19, 54, tzinfo=timezone.utc)
    assert all(a.source == "Cryptowave" and a.url.startswith("https://cryptowave.co.id/articles/") for a in articles.values())


def test_fetch_skips_failed_pages_and_sorts_newest_first(monkeypatch):
    class FakeResponse:
        def __init__(self, text):
            self.text = text
            self.encoding = None

        def raise_for_status(self):
            pass

    def fake_get(self, url, timeout):
        if url.endswith("/category/news"):
            raise ConnectionError("down")
        return FakeResponse(LISTING)

    monkeypatch.setattr(cryptowave.requests.Session, "get", fake_get)
    articles = cryptowave.fetch_cryptowave_news(max_articles=2)

    assert [a.url.rsplit("/", 1)[-1] for a in articles] == ["btc-51k", "btc-50k"]
