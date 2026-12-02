"""LLM settings JSON API at /api/llm/* (the settings page lives in the React SPA).

Endpoints that write settings or send the 9router API key somewhere only accept
requests from this machine and from the dashboard's own origin, so a random
website open in the browser cannot reconfigure StockAI or exfiltrate the key.
"""

from __future__ import annotations

import logging
from typing import Literal, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from stockai.config import PROVIDER_9ROUTER, PROVIDER_GEMINI, get_settings
from stockai.web.security import require_local_same_origin
from stockai.llm import (
    LLMConfigUpdate,
    check_9router_chat,
    check_gemini_chat,
    list_9router_models,
    save_llm_config,
    validate_base_url,
)

logger = logging.getLogger(__name__)

llm_api_router = APIRouter(prefix="/llm", tags=["llm"])

GEMINI_SUGGESTED_MODELS = [
    "gemini-3-flash-preview",
    "gemini-2.5-flash",
    "gemini-2.5-pro",
    "gemini-2.0-flash",
    "gemini-2.0-flash-lite",
]

Provider = Literal["9router", "gemini"]


# ============ SCHEMAS ============

class LLMConfigOut(BaseModel):
    provider: str
    model: str
    ready: bool
    ninerouter_base_url: str
    ninerouter_api_key_set: bool
    ninerouter_api_key_hint: str = Field(description="Last 4 chars, or empty")
    google_api_key_set: bool
    gemini_suggested_models: list[str]


class LLMConfigIn(BaseModel):
    """Fields left out (null) keep their current value. An empty string clears a key."""

    provider: Optional[Provider] = None
    ninerouter_base_url: Optional[str] = None
    ninerouter_api_key: Optional[str] = None
    model: Optional[str] = None
    google_api_key: Optional[str] = None


class ModelsQuery(BaseModel):
    """Optional overrides to list models before saving; null = use saved value."""

    ninerouter_base_url: Optional[str] = None
    ninerouter_api_key: Optional[str] = None


class RouterModelOut(BaseModel):
    id: str
    owned_by: str
    supports_tools: Optional[bool]
    context_window: Optional[int]


class ModelsOut(BaseModel):
    base_url: str
    models: list[RouterModelOut]


class TestIn(LLMConfigIn):
    """Same shape as a config change: test it before (or without) saving."""


class TestOut(BaseModel):
    ok: bool
    provider: str
    model: str
    error: Optional[str] = None


# ============ HELPERS ============

def _config_out() -> LLMConfigOut:
    s = get_settings()
    key = s.ninerouter_api_key
    return LLMConfigOut(
        provider=s.llm_provider,
        model=s.model,
        ready=s.has_llm,
        ninerouter_base_url=s.ninerouter_base_url,
        ninerouter_api_key_set=bool(key),
        ninerouter_api_key_hint=key[-4:] if len(key) >= 8 else "",
        google_api_key_set=s.has_google_api,
        gemini_suggested_models=GEMINI_SUGGESTED_MODELS,
    )


def _to_update(body: LLMConfigIn) -> LLMConfigUpdate:
    return LLMConfigUpdate(
        provider=body.provider,
        base_url=body.ninerouter_base_url,
        api_key=body.ninerouter_api_key,
        model=body.model,
        google_api_key=body.google_api_key,
    )


def _fetch_models(base_url: str, api_key: str) -> list[RouterModelOut]:
    try:
        found = list_9router_models(base_url=base_url, api_key=api_key)
    except httpx.HTTPStatusError as e:
        raise HTTPException(status_code=502, detail=f"9router menjawab {e.response.status_code}")
    except (httpx.HTTPError, ValueError) as e:
        raise HTTPException(status_code=502, detail=f"Tidak bisa menghubungi 9router di {base_url}: {e}")
    return [RouterModelOut(**m.__dict__) for m in found]


# ============ API ============

@llm_api_router.get("/config", response_model=LLMConfigOut)
def get_llm_config() -> LLMConfigOut:
    """Current provider, model and 9router URL. API keys are never returned."""
    return _config_out()


@llm_api_router.put(
    "/config", response_model=LLMConfigOut, dependencies=[Depends(require_local_same_origin)]
)
def update_llm_config(body: LLMConfigIn) -> LLMConfigOut:
    """Change provider, 9router URL/API key, model or Google key; saved to .env."""
    try:
        path = save_llm_config(_to_update(body))
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    logger.info("LLM config updated via web (%s)", path)
    return _config_out()


@llm_api_router.get("/models", response_model=ModelsOut)
def get_llm_models() -> ModelsOut:
    """Models available on the saved 9router."""
    s = get_settings()
    return ModelsOut(
        base_url=s.ninerouter_base_url,
        models=_fetch_models(s.ninerouter_base_url, s.ninerouter_api_key),
    )


@llm_api_router.post(
    "/models", response_model=ModelsOut, dependencies=[Depends(require_local_same_origin)]
)
def discover_llm_models(body: ModelsQuery) -> ModelsOut:
    """Models on a 9router URL/key that is not saved yet (to preview before saving)."""
    s = get_settings()
    try:
        url = validate_base_url(body.ninerouter_base_url or s.ninerouter_base_url)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    key = body.ninerouter_api_key if body.ninerouter_api_key is not None else s.ninerouter_api_key
    return ModelsOut(base_url=url, models=_fetch_models(url, key))


@llm_api_router.post(
    "/test", response_model=TestOut, dependencies=[Depends(require_local_same_origin)]
)
def test_llm(body: TestIn) -> TestOut:
    """Send a tiny chat request with the given settings (falling back to saved ones)."""
    s = get_settings()
    provider = body.provider or s.llm_provider
    model = body.model if body.model is not None else s.model
    if not model:
        raise HTTPException(status_code=422, detail="Model belum dipilih")

    if provider == PROVIDER_9ROUTER:
        try:
            url = validate_base_url(body.ninerouter_base_url or s.ninerouter_base_url)
        except ValueError as e:
            raise HTTPException(status_code=422, detail=str(e))
        key = body.ninerouter_api_key if body.ninerouter_api_key is not None else s.ninerouter_api_key
        error = check_9router_chat(model, url, key)
    elif provider == PROVIDER_GEMINI:
        key = body.google_api_key if body.google_api_key is not None else s.google_api_key
        error = check_gemini_chat(model, key)
    else:
        raise HTTPException(status_code=422, detail=f"Provider tidak dikenal: {provider}")

    return TestOut(ok=error is None, provider=provider, model=model, error=error)
