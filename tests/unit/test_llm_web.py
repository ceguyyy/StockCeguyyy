"""Tests for the LLM settings web API (/api/llm/*) and /settings page."""

from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from stockai import llm as llm_module
from stockai.config import get_settings
from stockai.web import llm_routes

LOCAL = ("127.0.0.1", 50000)
JSON_HEADERS = {"Accept": "application/json"}

MODELS_PAYLOAD = {
    "data": [
        {"id": "cc/claude-sonnet-5-5", "owned_by": "cc", "capabilities": {"tools": True}},
        {"id": "ds/deepseek-v4-flash", "owned_by": "ds"},
    ]
}


@pytest.fixture
def env_file(monkeypatch, tmp_path: Path) -> Path:
    monkeypatch.chdir(tmp_path)
    for key in ("STOCKAI_LLM_PROVIDER", "STOCKAI_MODEL", "NINEROUTER_BASE_URL", "NINEROUTER_API_KEY", "GOOGLE_API_KEY"):
        monkeypatch.delenv(key, raising=False)
    path = tmp_path / ".env"
    path.write_text("NINEROUTER_API_KEY=sk-secret-1234\nFIRECRAWL_API_KEY=keep\n", encoding="utf-8")
    get_settings.cache_clear()
    yield path
    get_settings.cache_clear()


@pytest.fixture
def client(env_file) -> TestClient:
    from stockai.web.app import create_app

    return TestClient(create_app(), client=LOCAL)


@pytest.fixture
def fake_router(monkeypatch):
    seen: dict = {}

    def fake_get(url, headers=None, timeout=None):
        seen.update(url=url, headers=headers)
        return httpx.Response(200, json=MODELS_PAYLOAD, request=httpx.Request("GET", url))

    monkeypatch.setattr(httpx, "get", fake_get)
    return seen


def test_get_config_never_returns_keys(client):
    r = client.get("/api/llm/config")
    assert r.status_code == 200
    body = r.json()
    assert body["provider"] == "9router"
    assert body["ninerouter_api_key_set"] is True
    assert body["ninerouter_api_key_hint"] == "1234"
    assert "sk-secret-1234" not in r.text


def test_put_config_saves_to_env(client, env_file):
    r = client.put(
        "/api/llm/config",
        json={"provider": "9router", "ninerouter_base_url": "http://10.0.0.5:20128/v1", "model": "cc/claude-sonnet-5-5"},
        headers=JSON_HEADERS,
    )
    assert r.status_code == 200, r.text
    assert r.json()["model"] == "cc/claude-sonnet-5-5"
    assert r.json()["ready"] is True

    text = env_file.read_text(encoding="utf-8")
    assert "NINEROUTER_BASE_URL=http://10.0.0.5:20128/v1" in text
    assert "NINEROUTER_API_KEY=sk-secret-1234" in text  # untouched when omitted
    assert "FIRECRAWL_API_KEY=keep" in text


def test_put_config_switches_to_gemini(client, env_file):
    r = client.put(
        "/api/llm/config",
        json={"provider": "gemini", "google_api_key": "g-key", "model": "gemini-2.5-flash"},
        headers=JSON_HEADERS,
    )
    assert r.status_code == 200, r.text
    assert r.json()["provider"] == "gemini"
    assert r.json()["google_api_key_set"] is True


@pytest.mark.parametrize(
    "payload",
    [{"provider": "openai"}, {"ninerouter_base_url": "ftp://x"}, {"ninerouter_api_key": "a\nB=c"}, {}],
)
def test_put_config_rejects_invalid(client, payload):
    r = client.put("/api/llm/config", json=payload, headers=JSON_HEADERS)
    assert r.status_code == 422


def test_put_config_rejects_other_origin(client):
    r = client.put(
        "/api/llm/config",
        json={"model": "cc/x"},
        headers={**JSON_HEADERS, "Origin": "https://evil.example"},
    )
    assert r.status_code == 403


def test_put_config_rejects_remote_client(env_file):
    from stockai.web.app import create_app

    remote = TestClient(create_app(), client=("192.168.1.50", 50000))
    r = remote.put("/api/llm/config", json={"model": "cc/x"}, headers=JSON_HEADERS)
    assert r.status_code == 403


def test_put_config_accepts_same_origin(client):
    r = client.put(
        "/api/llm/config",
        json={"model": "cc/x"},
        headers={**JSON_HEADERS, "Origin": "http://testserver"},
    )
    assert r.status_code == 200


def test_get_models_uses_saved_router(client, fake_router):
    r = client.get("/api/llm/models")
    assert r.status_code == 200
    assert [m["id"] for m in r.json()["models"]] == ["cc/claude-sonnet-5-5", "ds/deepseek-v4-flash"]
    assert fake_router["headers"] == {"Authorization": "Bearer sk-secret-1234"}


def test_post_models_previews_unsaved_url(client, fake_router):
    r = client.post(
        "/api/llm/models",
        json={"ninerouter_base_url": "http://other:1/v1", "ninerouter_api_key": "k2"},
        headers=JSON_HEADERS,
    )
    assert r.status_code == 200
    assert fake_router["url"] == "http://other:1/v1/models"
    assert fake_router["headers"] == {"Authorization": "Bearer k2"}


def test_models_unreachable_returns_502(client, monkeypatch):
    def boom(*a, **k):
        raise httpx.ConnectError("refused")

    monkeypatch.setattr(httpx, "get", boom)
    r = client.get("/api/llm/models", headers=JSON_HEADERS)
    assert r.status_code == 502


def test_test_endpoint_uses_overrides(client, monkeypatch):
    calls = {}

    def fake_check(model, url, key):
        calls.update(model=model, url=url, key=key)
        return None

    monkeypatch.setattr(llm_routes, "check_9router_chat", fake_check)
    r = client.post("/api/llm/test", json={"model": "ds/deepseek-v4-flash"}, headers=JSON_HEADERS)
    assert r.status_code == 200
    assert r.json() == {"ok": True, "provider": "9router", "model": "ds/deepseek-v4-flash", "error": None}
    assert calls == {"model": "ds/deepseek-v4-flash", "url": "http://localhost:20128/v1", "key": "sk-secret-1234"}


def test_test_endpoint_reports_failure(client, monkeypatch):
    monkeypatch.setattr(llm_routes, "check_9router_chat", lambda *a: "401 bad key")
    r = client.post("/api/llm/test", json={"model": "cc/x"}, headers=JSON_HEADERS)
    assert r.json()["ok"] is False
    assert r.json()["error"] == "401 bad key"


def test_settings_page_renders(client):
    r = client.get("/settings")
    assert r.status_code == 200
    assert "Pengaturan AI" in r.text
    assert "sk-secret-1234" not in r.text


def test_saving_resets_cached_sentiment_llm(client):
    from stockai.core.sentiment import gemini_analyzer

    gemini_analyzer._llm = object()
    client.put("/api/llm/config", json={"model": "cc/x"}, headers=JSON_HEADERS)
    assert gemini_analyzer._llm is None
