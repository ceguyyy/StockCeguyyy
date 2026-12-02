"""Request guards shared by dashboard API routes."""

from __future__ import annotations

import ipaddress
from urllib.parse import urlparse

from fastapi import HTTPException, Request


def _is_loopback(host: str | None) -> bool:
    if not host:
        return False
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def require_local_same_origin(request: Request) -> None:
    """Allow only requests from this machine, and from the dashboard itself if a browser sent them.

    Used on routes that change local data, send secrets elsewhere, or spend AI
    credits, so another website open in the browser cannot trigger them.
    """
    client_host = request.client.host if request.client else None
    if not _is_loopback(client_host):
        raise HTTPException(status_code=403, detail="Aksi ini hanya bisa dari komputer ini.")
    origin = request.headers.get("origin")
    if origin and urlparse(origin).netloc != request.headers.get("host"):
        raise HTTPException(status_code=403, detail="Origin tidak diizinkan.")
