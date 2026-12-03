"""Crypto news from Cryptowave (cryptowave.co.id), an Indonesian crypto/blockchain portal.

The site has no RSS feed and its sitemap is not kept up to date, so the latest
articles are read from the server-rendered listing pages (robots.txt allows
them; only the ?page= variants are disallowed, and those are not fetched).

Kept separate from the stock and IHSG news on purpose: crypto headlines would
skew IDX market sentiment.

    from stockai.core.sentiment.cryptowave import fetch_cryptowave_news
    articles = fetch_cryptowave_news(max_articles=20)
"""

from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta, timezone

import requests
from bs4 import BeautifulSoup, Tag

from stockai.core.sentiment.models import NewsArticle
from stockai.data.usage import get_usage_tracker

logger = logging.getLogger(__name__)

BASE_URL = "https://cryptowave.co.id"
SOURCE = "Cryptowave"
# Listing pages read per refresh; each shows about 8 recent articles.
LISTING_PATHS = ("/", "/category/news", "/category/breaking-news")
TIMEOUT_SECONDS = 15
USER_AGENT = "StockAI/1.0 (personal news reader)"
MIN_TITLE_LENGTH = 10
# Listing dates come in two forms: "Dec  4, 2026 | 01:46 AM UTC" and
# "December  4, 2026 | 02:54 WIB". The UTC form sometimes pairs a 24-hour time
# with PM ("19:55 PM UTC"), so AM/PM only applies to hours 1-12.
_DATE_RE = re.compile(
    r"([A-Z][a-z]{2,8})\s+(\d{1,2}),\s+(\d{4})\s*\|\s*(\d{1,2}):(\d{2})\s*(AM|PM)?\s*(UTC|WIB)"
)
_UTC_OFFSET_HOURS = {"UTC": 0, "WIB": 7}


def parse_cryptowave_date(text: str) -> datetime | None:
    """A listing date (see _DATE_RE) as an aware UTC datetime; None when the text has none."""
    match = _DATE_RE.search(text)
    if not match:
        return None
    month, day, year, hour_text, minute, half, zone = match.groups()
    hour = int(hour_text)
    if half and 1 <= hour <= 12:
        hour = hour % 12 + (12 if half == "PM" else 0)
    try:
        day_start = datetime.strptime(f"{month[:3]} {day} {year}", "%b %d %Y")
        local = day_start.replace(hour=hour, minute=int(minute))
    except ValueError:
        return None
    return (local - timedelta(hours=_UTC_OFFSET_HOURS[zone])).replace(tzinfo=timezone.utc)


def _article_hrefs(tag: Tag) -> set[str]:
    return {a["href"] for a in tag.select('a[href^="/articles/"]')}


def _card_of(link: Tag) -> Tag:
    """The largest ancestor of a headline link that links to no other article: its card."""
    href = link["href"]
    card: Tag = link
    for parent in link.parents:
        if not isinstance(parent, Tag) or parent.name in ("body", "html") or _article_hrefs(parent) != {href}:
            break
        card = parent
    return card


def parse_cryptowave_listing(html: str) -> list[NewsArticle]:
    """Articles on one listing page: headline links (in h2/h3) with their date and excerpt."""
    soup = BeautifulSoup(html, "html.parser")
    articles: dict[str, NewsArticle] = {}
    for link in soup.select('h2 a[href^="/articles/"], h3 a[href^="/articles/"]'):
        url = f"{BASE_URL}{link['href']}"
        title = " ".join(link.get_text(" ", strip=True).split())
        if url in articles or len(title) < MIN_TITLE_LENGTH:
            continue
        card = _card_of(link)
        excerpt = card.select_one("p")
        content = " ".join(excerpt.get_text(" ", strip=True).split()) if excerpt else title
        articles[url] = NewsArticle(
            title=title,
            content=content or title,
            source=SOURCE,
            url=url,
            published_at=parse_cryptowave_date(card.get_text(" ", strip=True)),
        )
    return list(articles.values())


def fetch_cryptowave_news(max_articles: int = 20) -> list[NewsArticle]:
    """Latest Cryptowave articles, newest first. A page that fails is skipped, not fatal."""
    session = requests.Session()
    session.headers.update({"User-Agent": USER_AGENT, "Accept": "text/html"})
    found: dict[str, NewsArticle] = {}
    for path in LISTING_PATHS:
        try:
            with get_usage_tracker().track("cryptowave"):
                response = session.get(f"{BASE_URL}{path}", timeout=TIMEOUT_SECONDS)
                response.raise_for_status()
            response.encoding = "utf-8"
            for article in parse_cryptowave_listing(response.text):
                found.setdefault(article.url, article)
        except Exception as e:
            logger.warning("Cryptowave listing %s failed: %s", path, e)
    oldest = datetime.min.replace(tzinfo=timezone.utc)
    ordered = sorted(found.values(), key=lambda a: a.published_at or oldest, reverse=True)
    logger.info("Fetched %d articles from Cryptowave", len(ordered))
    return ordered[:max_articles]
