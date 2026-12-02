"""Tests for the central LLM factory and 9router integration."""

from pathlib import Path

import httpx
import pytest
from typer.testing import CliRunner

from stockai import llm as llm_module
from stockai.config import get_settings

MODELS_PAYLOAD = {
    "object": "list",
    "data": [
        {"id": "cc/claude-sonnet-5-5", "owned_by": "cc", "capabilities": {"tools": True}, "context_length": 200000},
        {"id": "ds/deepseek-v4-flash", "owned_by": "ds", "capabilities": {"tools": True, "contextWindow": 1000000}},
        {"owned_by": "broken-entry-without-id"},
    ],
}


@pytest.fixture
def env(monkeypatch, tmp_path):
    """Isolate settings from the developer's real .env."""
    monkeypatch.chdir(tmp_path)
    for key in ("STOCKAI_LLM_PROVIDER", "STOCKAI_MODEL", "NINEROUTER_BASE_URL", "NINEROUTER_API_KEY", "GOOGLE_API_KEY"):
        monkeypatch.delenv(key, raising=False)

    def set_env(**values: str) -> None:
        for k, v in values.items():
            monkeypatch.setenv(k, v)
        get_settings.cache_clear()

    set_env()
    yield set_env
    get_settings.cache_clear()


def _fake_get(payload, status=200, seen=None):
    def fake_get(url, headers=None, timeout=None):
        if seen is not None:
            seen.update(url=url, headers=headers)
        return httpx.Response(status, json=payload, request=httpx.Request("GET", url))
    return fake_get


def test_default_provider_is_9router(env):
    settings = get_settings()
    assert settings.uses_9router
    assert settings.ninerouter_base_url == "http://localhost:20128/v1"
    assert not settings.has_llm  # no model chosen yet


def test_gemini_model_name_is_not_ready_on_9router(env):
    env(STOCKAI_MODEL="gemini-3-flash-preview")
    assert not get_settings().has_llm
    env(STOCKAI_MODEL="cc/claude-sonnet-5-5")
    assert get_settings().has_llm


def test_list_9router_models_parses_ids_and_capabilities(env, monkeypatch):
    seen: dict = {}
    monkeypatch.setattr(httpx, "get", _fake_get(MODELS_PAYLOAD, seen=seen))

    models = llm_module.list_9router_models(base_url="http://r:1/v1/", api_key="k")

    assert [m.id for m in models] == ["cc/claude-sonnet-5-5", "ds/deepseek-v4-flash"]
    assert models[0].supports_tools is True
    assert models[1].context_window == 1000000
    assert seen["url"] == "http://r:1/v1/models"
    assert seen["headers"] == {"Authorization": "Bearer k"}


def test_list_9router_models_rejects_bad_payload(env, monkeypatch):
    monkeypatch.setattr(httpx, "get", _fake_get({"oops": 1}))
    with pytest.raises(ValueError):
        llm_module.list_9router_models()


def test_create_chat_model_uses_9router(env):
    env(STOCKAI_MODEL="ds/deepseek-v4-flash", NINEROUTER_BASE_URL="http://r:1/v1")
    chat = llm_module.create_chat_model(temperature=0.1, max_tokens=100, gemini_model="gemini-2.0-flash")

    from langchain_openai import ChatOpenAI
    assert isinstance(chat, ChatOpenAI)
    assert chat.model_name == "ds/deepseek-v4-flash"  # gemini_model ignored for 9router
    assert str(chat.openai_api_base) == "http://r:1/v1"
    assert chat.max_tokens == 100


def test_create_chat_model_9router_without_model_raises(env):
    with pytest.raises(llm_module.LLMNotConfiguredError):
        llm_module.create_chat_model()


def test_create_chat_model_gemini_requires_key(env):
    env(STOCKAI_LLM_PROVIDER="gemini")
    with pytest.raises(llm_module.LLMNotConfiguredError):
        llm_module.create_chat_model()


def test_create_chat_model_gemini(env):
    env(STOCKAI_LLM_PROVIDER="gemini", GOOGLE_API_KEY="test-key")
    chat = llm_module.create_chat_model(gemini_model="gemini-2.0-flash")

    from langchain_google_genai import ChatGoogleGenerativeAI
    assert isinstance(chat, ChatGoogleGenerativeAI)
    assert "gemini-2.0-flash" in chat.model


def test_unknown_provider_raises(env):
    env(STOCKAI_LLM_PROVIDER="nope", STOCKAI_MODEL="x")
    with pytest.raises(llm_module.LLMNotConfiguredError):
        llm_module.create_chat_model()


def test_write_env_values_updates_and_keeps_other_keys(env, tmp_path: Path):
    env_file = tmp_path / ".env"
    env_file.write_text("FIRECRAWL_API_KEY=abc\nSTOCKAI_MODEL=old\n", encoding="utf-8")

    llm_module.write_env_values({"STOCKAI_MODEL": "cc/claude-sonnet-5-5"}, env_path=env_file)

    text = env_file.read_text(encoding="utf-8")
    assert "FIRECRAWL_API_KEY=abc" in text
    assert "STOCKAI_MODEL=cc/claude-sonnet-5-5" in text
    assert "old" not in text


def test_cli_use_selects_model_by_number(env, monkeypatch, tmp_path: Path):
    from stockai.cli.main import app

    monkeypatch.setattr(httpx, "get", _fake_get(MODELS_PAYLOAD))
    written: dict = {}
    monkeypatch.setattr(
        "stockai.cli.llm_cmd.save_llm_config",
        lambda update: written.update(provider=update.provider, model=update.model) or tmp_path / ".env",
    )

    result = CliRunner().invoke(app, ["llm", "use", "2"])

    assert result.exit_code == 0, result.output
    assert written == {"provider": "9router", "model": "ds/deepseek-v4-flash"}


def test_cli_use_rejects_unknown_model(env, monkeypatch):
    from stockai.cli.main import app

    monkeypatch.setattr(httpx, "get", _fake_get(MODELS_PAYLOAD))
    result = CliRunner().invoke(app, ["llm", "use", "not/a-model"])
    assert result.exit_code == 1


def test_cli_models_reports_unreachable_router(env, monkeypatch):
    from stockai.cli.main import app

    def boom(*a, **k):
        raise httpx.ConnectError("refused")

    monkeypatch.setattr(httpx, "get", boom)
    result = CliRunner().invoke(app, ["llm", "models"])
    assert result.exit_code == 1
    assert "9router" in result.output


def test_save_llm_config_validates_and_writes(env, tmp_path: Path):
    env_file = tmp_path / ".env"
    llm_module.save_llm_config(
        llm_module.LLMConfigUpdate(provider="9ROUTER", base_url="http://r:1/v1/", model="cc/x"),
        env_path=env_file,
    )
    text = env_file.read_text(encoding="utf-8")
    assert "STOCKAI_LLM_PROVIDER=9router" in text
    assert "NINEROUTER_BASE_URL=http://r:1/v1" in text
    assert "NINEROUTER_API_KEY" not in text  # None = keep current


@pytest.mark.parametrize(
    "update",
    [
        llm_module.LLMConfigUpdate(provider="openai"),
        llm_module.LLMConfigUpdate(base_url="ftp://x"),
        llm_module.LLMConfigUpdate(base_url="localhost:20128"),
        llm_module.LLMConfigUpdate(api_key="abc\nSTOCKAI_MODEL=evil"),
        llm_module.LLMConfigUpdate(),
    ],
)
def test_save_llm_config_rejects_bad_input(env, tmp_path: Path, update):
    with pytest.raises(ValueError):
        llm_module.save_llm_config(update, env_path=tmp_path / ".env")


def test_env_file_path_is_working_directory(env, tmp_path: Path):
    assert llm_module.env_file_path() == (tmp_path / ".env").resolve()
