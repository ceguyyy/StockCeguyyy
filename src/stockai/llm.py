"""Central LLM factory.

Every part of StockAI that needs a chat model goes through ``create_chat_model``
so the provider can be switched in one place:

- ``9router`` (default): OpenAI-compatible local router (https://github.com/decolua/9router).
  The model is whatever ``STOCKAI_MODEL`` names, e.g. ``cc/claude-sonnet-5-5``
  or ``ds/deepseek-v4-flash``. Available ids come from ``GET {base_url}/models``.
- ``gemini``: Google Gemini through ``langchain-google-genai`` (needs GOOGLE_API_KEY).
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

from stockai.config import PROVIDER_9ROUTER, PROVIDER_GEMINI, Settings, get_settings

logger = logging.getLogger(__name__)

MODELS_TIMEOUT_SECONDS = 5.0
DEFAULT_GEMINI_MODEL = "gemini-2.0-flash"


class LLMNotConfiguredError(RuntimeError):
    """Raised when the selected provider is missing required configuration."""


@dataclass(frozen=True)
class RouterModel:
    """A model exposed by 9router's /models endpoint."""

    id: str
    owned_by: str = ""
    supports_tools: bool | None = None
    context_window: int | None = None


def list_9router_models(
    base_url: str | None = None,
    api_key: str | None = None,
    timeout: float = MODELS_TIMEOUT_SECONDS,
) -> list[RouterModel]:
    """Fetch the models 9router currently exposes.

    Raises:
        httpx.HTTPError: when 9router is unreachable or answers with an error.
        ValueError: when the response is not an OpenAI-style model list.
    """
    settings = get_settings()
    url = (base_url or settings.ninerouter_base_url).rstrip("/") + "/models"
    key = api_key if api_key is not None else settings.ninerouter_api_key
    headers = {"Authorization": f"Bearer {key}"} if key else {}

    response = httpx.get(url, headers=headers, timeout=timeout)
    response.raise_for_status()
    payload = response.json()

    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, list):
        raise ValueError(f"Unexpected response from {url}: no 'data' list")

    models = []
    for item in data:
        if not isinstance(item, dict) or not item.get("id"):
            continue
        caps = item.get("capabilities") or {}
        models.append(
            RouterModel(
                id=str(item["id"]),
                owned_by=str(item.get("owned_by") or ""),
                supports_tools=caps.get("tools"),
                context_window=item.get("context_length") or caps.get("contextWindow"),
            )
        )
    return models


def _create_9router_model(
    settings: Settings, model: str, temperature: float, max_tokens: int | None
) -> Any:
    from langchain_openai import ChatOpenAI

    if not model:
        raise LLMNotConfiguredError(
            "STOCKAI_MODEL belum di-set. Jalankan: uv run stockai llm setup"
        )
    kwargs: dict[str, Any] = {
        "model": model,
        "base_url": settings.ninerouter_base_url,
        # 9router may run without auth; the OpenAI client still needs a non-empty key.
        "api_key": settings.ninerouter_api_key or "9router",
        "temperature": temperature,
        "timeout": settings.llm_timeout,
    }
    if max_tokens:
        kwargs["max_tokens"] = max_tokens
    return ChatOpenAI(**kwargs)


def _create_gemini_model(
    settings: Settings,
    model: str,
    temperature: float,
    max_tokens: int | None,
    extra: dict[str, Any],
) -> Any:
    from langchain_google_genai import ChatGoogleGenerativeAI

    if not settings.has_google_api:
        raise LLMNotConfiguredError("GOOGLE_API_KEY belum di-set untuk provider gemini.")
    kwargs: dict[str, Any] = {
        "model": model,
        "google_api_key": settings.google_api_key,
        "temperature": temperature,
        **extra,
    }
    if max_tokens:
        kwargs["max_tokens"] = max_tokens
    return ChatGoogleGenerativeAI(**kwargs)


def create_chat_model(
    *,
    temperature: float = 0.3,
    max_tokens: int | None = None,
    model: str | None = None,
    gemini_model: str | None = None,
    gemini_kwargs: dict[str, Any] | None = None,
) -> Any:
    """Create a LangChain chat model for the configured provider.

    Args:
        temperature: Sampling temperature.
        max_tokens: Output token cap (None = provider default).
        model: Explicit model id; overrides STOCKAI_MODEL.
        gemini_model: Model to use only when the provider is gemini and no
            explicit ``model`` is given (keeps legacy per-feature Gemini picks).
        gemini_kwargs: Extra Gemini-only kwargs (e.g. thinking config).
    """
    settings = get_settings()
    provider = settings.llm_provider

    if provider == PROVIDER_9ROUTER:
        chosen = model or settings.model
        logger.info("Using 9router model %s at %s", chosen, settings.ninerouter_base_url)
        return _create_9router_model(settings, chosen, temperature, max_tokens)

    if provider == PROVIDER_GEMINI:
        chosen = model or gemini_model or settings.model or DEFAULT_GEMINI_MODEL
        return _create_gemini_model(
            settings, chosen, temperature, max_tokens, gemini_kwargs or {}
        )

    raise LLMNotConfiguredError(
        f"Unknown STOCKAI_LLM_PROVIDER '{provider}'. Use '{PROVIDER_9ROUTER}' or '{PROVIDER_GEMINI}'."
    )


def check_9router_chat(model: str, base_url: str, api_key: str) -> str | None:
    """Send a tiny chat request; return None on success or a short error message."""
    from openai import AuthenticationError, OpenAI, OpenAIError

    client = OpenAI(base_url=base_url, api_key=api_key or "9router", timeout=60.0)
    try:
        client.chat.completions.create(
            model=model,
            messages=[{"role": "user", "content": "Reply with OK"}],
            max_tokens=5,
        )
    except AuthenticationError:
        return "API key ditolak 9router (401). Isi NINEROUTER_API_KEY dari dashboard 9router."
    except OpenAIError as e:
        return f"{type(e).__name__}: {e}"
    return None


def check_gemini_chat(model: str, google_api_key: str) -> str | None:
    """Send a tiny Gemini request; return None on success or a short error message."""
    if not google_api_key:
        return "GOOGLE_API_KEY belum diisi."
    try:
        from langchain_google_genai import ChatGoogleGenerativeAI

        ChatGoogleGenerativeAI(
            model=model, google_api_key=google_api_key, max_tokens=5, timeout=60
        ).invoke("Reply with OK")
    except Exception as e:  # SDK raises many unrelated types; surface the message
        return f"{type(e).__name__}: {e}"
    return None


def describe_active_llm() -> str:
    """Human-readable summary, e.g. '9router · cc/claude-sonnet-5-5'."""
    settings = get_settings()
    return f"{settings.llm_provider} · {settings.model}"


def env_file_path() -> Path:
    """The .env that Settings reads (relative to the working directory)."""
    env_file = Settings.model_config.get("env_file") or ".env"
    return Path(str(env_file)).resolve()


def write_env_values(values: dict[str, str], env_path: Path | None = None) -> Path:
    """Set keys in the .env Settings reads (creating it if needed) and refresh settings."""
    from dotenv import set_key

    for key, value in values.items():
        if any(c in value for c in ("\r", "\n", "\x00")):
            raise ValueError(f"{key} tidak boleh berisi baris baru")
    path = env_path or env_file_path()
    path.touch(exist_ok=True)
    for key, value in values.items():
        set_key(str(path), key, value, quote_mode="never")
    get_settings.cache_clear()
    _reset_cached_llms()
    return path


def _reset_cached_llms() -> None:
    """Drop long-lived LLM singletons so a running web server picks up new settings."""
    from stockai.core.sentiment import gemini_analyzer

    gemini_analyzer._llm = None


def validate_base_url(url: str) -> str:
    """Accept only http(s) URLs; strip trailing slash."""
    parsed = urlparse(url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("URL 9router harus http:// atau https://, mis. http://localhost:20128/v1")
    return url.strip().rstrip("/")


@dataclass(frozen=True)
class LLMConfigUpdate:
    """A requested change to the LLM settings. None means 'keep current value'."""

    provider: str | None = None
    base_url: str | None = None
    api_key: str | None = None
    model: str | None = None
    google_api_key: str | None = None


def save_llm_config(update: LLMConfigUpdate, env_path: Path | None = None) -> Path:
    """Validate and persist an LLM config change (shared by CLI and web API)."""
    values: dict[str, str] = {}
    if update.provider is not None:
        provider = update.provider.strip().lower()
        if provider not in (PROVIDER_9ROUTER, PROVIDER_GEMINI):
            raise ValueError(f"Provider harus '{PROVIDER_9ROUTER}' atau '{PROVIDER_GEMINI}'")
        values["STOCKAI_LLM_PROVIDER"] = provider
    if update.base_url is not None:
        values["NINEROUTER_BASE_URL"] = validate_base_url(update.base_url)
    if update.api_key is not None:
        values["NINEROUTER_API_KEY"] = update.api_key.strip()
    if update.model is not None:
        values["STOCKAI_MODEL"] = update.model.strip()
    if update.google_api_key is not None:
        values["GOOGLE_API_KEY"] = update.google_api_key.strip()
    if not values:
        raise ValueError("Tidak ada yang diubah")
    return write_env_values(values, env_path=env_path)
