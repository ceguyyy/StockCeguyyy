"""Tests for the backdate web API and page."""

from datetime import date

import pytest
from fastapi.testclient import TestClient

from stockai.core.backdate import analysis as bd
from tests.unit.test_backdate import make_prices, with_future

LOCAL = ("127.0.0.1", 50000)
JSON = {"Accept": "application/json"}


@pytest.fixture
def client(temp_db, monkeypatch):
    monkeypatch.setattr(bd, "load_prices", lambda symbol, as_of: with_future(make_prices(as_of), 40, 0.002))
    from stockai.web.app import create_app

    return TestClient(create_app(), client=LOCAL)


def test_create_returns_result_and_saves(client):
    r = client.post("/api/backdate", json={"symbol": "bbca", "date": "2025-06-30", "ai": False}, headers=JSON)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["symbol"] == "BBCA"
    assert body["trading_date"] == "2025-06-30"
    assert body["result"]["outcomes"][0]["horizon"] == "1 minggu"
    assert body["ai_summary"] is None and body["ai_error"] is None

    history = client.get("/api/backdate/history").json()
    assert [h["id"] for h in history] == [body["id"]]
    assert "result" not in history[0] or history[0]["result"] is None
    assert history[0]["return_to_latest_pct"] == body["result"]["return_to_latest_pct"]

    detail = client.get(f"/api/backdate/{body['id']}").json()
    assert detail["result"] == body["result"]


def test_ai_error_is_reported_not_fatal(client, monkeypatch):
    def boom(result):
        raise RuntimeError("AI belum di-setup")

    monkeypatch.setattr("stockai.core.backdate.ai.summarize", boom)
    r = client.post("/api/backdate", json={"symbol": "BBCA", "date": "2025-06-30", "ai": True}, headers=JSON)
    assert r.status_code == 200
    assert r.json()["ai_error"] == "AI belum di-setup"


@pytest.mark.parametrize(
    "payload",
    [
        {"symbol": "BB CA", "date": "2025-06-30"},
        {"symbol": "", "date": "2025-06-30"},
        {"symbol": "BBCA", "date": "30-06-2025"},
        {"symbol": "BBCA", "date": "2999-01-01"},
    ],
)
def test_invalid_input_is_422(client, payload):
    r = client.post("/api/backdate", json=payload, headers=JSON)
    assert r.status_code == 422


def test_create_rejects_other_origin_and_remote(client, temp_db):
    r = client.post(
        "/api/backdate", json={"symbol": "BBCA", "date": "2025-06-30"},
        headers={**JSON, "Origin": "https://evil.example"},
    )
    assert r.status_code == 403

    from stockai.web.app import create_app

    remote = TestClient(create_app(), client=("10.1.2.3", 5000))
    r = remote.post("/api/backdate", json={"symbol": "BBCA", "date": "2025-06-30"}, headers=JSON)
    assert r.status_code == 403


def test_detail_404(client):
    assert client.get("/api/backdate/12345", headers=JSON).status_code == 404


def test_history_limit_validation(client):
    assert client.get("/api/backdate/history?limit=0", headers=JSON).status_code == 422


def test_daily_prices_endpoint(client, monkeypatch):
    def fake_history(self, symbol, period="1mo", interval="1d", start=None, end=None):
        return make_prices(end.date(), days=10)

    monkeypatch.setattr("stockai.data.sources.yahoo.YahooFinanceSource.get_price_history", fake_history)
    r = client.get("/api/prices/BBCA/daily?start=2025-06-01&end=2025-06-30")
    assert r.status_code == 200
    assert len(r.json()) == 10 and set(r.json()[0]) == {"date", "open", "high", "low", "close", "volume"}

    assert client.get("/api/prices/BBCA/daily?start=2025-07-01&end=2025-06-01", headers=JSON).status_code == 422
    assert client.get("/api/prices/BB%20CA/daily?start=2025-06-01&end=2025-06-30", headers=JSON).status_code == 422


def test_stored_prices_endpoint(client):
    assert client.get("/api/prices/stored").json() == []


def test_page_renders(client):
    r = client.get("/backdate")
    assert r.status_code == 200
    assert "Backdate Analysis" in r.text
    assert f'max="{date.today().isoformat()}"' in r.text
