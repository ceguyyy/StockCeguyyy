"""Serve the React dashboard (built from frontend/ into static/app).

Every GET that is not an API route returns index.html so client-side routes such
as /analyze/BBCA work on reload. Real files in the build (favicon, icons) are
served as-is; hashed bundles live under /assets and are cached for a year.
"""

from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles

SPA_DIR = Path(__file__).parent / "static" / "app"
RESERVED_PREFIXES = ("api/", "assets/")
IMMUTABLE_CACHE = "public, max-age=31536000, immutable"

NOT_BUILT_HTML = """<!doctype html><meta charset="utf-8"><title>StockAI</title>
<body style="font-family:system-ui;max-width:40rem;margin:4rem auto;line-height:1.5">
<h1>Dashboard belum di-build</h1>
<p>Jalankan sekali: <code>cd frontend &amp;&amp; npm install &amp;&amp; npm run build</code>,
lalu muat ulang halaman ini. API tetap tersedia di <a href="/api/docs">/api/docs</a>.</p>"""


class _ImmutableStatic(StaticFiles):
    """StaticFiles with long-lived caching (file names carry a content hash)."""

    async def get_response(self, path, scope):  # type: ignore[override]
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            response.headers["Cache-Control"] = IMMUTABLE_CACHE
        return response


def _build_file(path: str) -> Path | None:
    """A top-level file in the build (e.g. favicon.svg), or None. Blocks traversal."""
    if not path or "/" in path or "\\" in path or path.startswith("."):
        return None
    candidate = (SPA_DIR / path).resolve()
    if candidate.parent != SPA_DIR.resolve() or not candidate.is_file():
        return None
    return candidate


def mount_spa(app: FastAPI) -> None:
    """Register the static bundle and the catch-all route. Call after the API routers."""
    index = SPA_DIR / "index.html"
    assets = SPA_DIR / "assets"
    if assets.is_dir():
        app.mount("/assets", _ImmutableStatic(directory=assets), name="spa-assets")

    @app.get("/{path:path}", include_in_schema=False)
    async def spa(path: str):
        if path.startswith(RESERVED_PREFIXES):
            raise HTTPException(status_code=404, detail="Not found")
        file = _build_file(path)
        if file is not None and file.name != "index.html":
            return FileResponse(file)
        if not index.is_file():
            return HTMLResponse(NOT_BUILT_HTML, status_code=503)
        return FileResponse(index, headers={"Cache-Control": "no-cache"})
