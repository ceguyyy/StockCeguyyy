"""Judgment profiles (score weights, signal thresholds, rules, risk, AI style).

GET    /api/judgment/profiles           all profiles + the active id
POST   /api/judgment/profiles           create a custom profile
PUT    /api/judgment/profiles/{id}      update a custom profile
DELETE /api/judgment/profiles/{id}      delete a custom profile
PUT    /api/judgment/active             choose the active profile

Built-in profiles are read-only. Changes are local-only (require_local_same_origin).
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel, Field

from stockai.core.judgment import (
    HORIZONS,
    RISK_APPETITES,
    ProfileError,
    from_dict,
    get_profile_store,
)
from stockai.web.security import require_local_same_origin

judgment_api_router = APIRouter(prefix="/judgment", tags=["judgment"])
guard = [Depends(require_local_same_origin)]


class ActiveIn(BaseModel):
    id: str = Field(min_length=1, max_length=40)


def _http(e: ProfileError) -> HTTPException:
    status = 404 if "tidak ada" in str(e) else 422
    return HTTPException(status_code=status, detail=str(e))


def _listing() -> dict[str, Any]:
    profiles, active_id = get_profile_store().list()
    return {
        "active_id": active_id,
        "profiles": [p.to_dict() for p in profiles],
        "options": {"risk_appetites": list(RISK_APPETITES), "horizons": list(HORIZONS)},
    }


@judgment_api_router.get("/profiles")
def list_profiles() -> dict[str, Any]:
    return _listing()


@judgment_api_router.post("/profiles", dependencies=guard, status_code=201)
def create_profile(data: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return get_profile_store().save(from_dict(data), create=True).to_dict()
    except (ProfileError, TypeError) as e:
        raise _http(ProfileError(str(e)))


@judgment_api_router.put("/profiles/{profile_id}", dependencies=guard)
def update_profile(profile_id: str, data: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return get_profile_store().save(from_dict({**data, "id": profile_id}), create=False).to_dict()
    except (ProfileError, TypeError) as e:
        raise _http(ProfileError(str(e)))


@judgment_api_router.delete("/profiles/{profile_id}", dependencies=guard)
def delete_profile(profile_id: str) -> dict[str, Any]:
    try:
        get_profile_store().delete(profile_id)
    except ProfileError as e:
        raise _http(e)
    return _listing()


@judgment_api_router.put("/active", dependencies=guard)
def set_active(body: ActiveIn) -> dict[str, Any]:
    try:
        get_profile_store().set_active(body.id)
    except ProfileError as e:
        raise _http(e)
    return _listing()
