"""FastAPI Application for StockAI Web Dashboard.

Serves the JSON API under /api and the React dashboard (src/stockai/web/static/app,
built from frontend/) for every other path.
"""

import logging

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse

from stockai import __version__

logger = logging.getLogger(__name__)


def create_app() -> FastAPI:
    """Create and configure FastAPI application.

    Returns:
        Configured FastAPI instance
    """
    app = FastAPI(
        title="StockAI Dashboard",
        description=(
            "API dashboard analisis saham Indonesia. Dokumentasi interaktif tersedia "
            "di /api/docs; endpoint fundamental BEI menyertakan field screener mentah, "
            "dan endpoint financials menyajikan laporan kuartalan yang tersedia."
        ),
        version=__version__,
        docs_url="/api/docs",
        redoc_url="/api/redoc",
        openapi_url="/api/openapi.json",
    )

    from stockai.web.backdate_routes import backdate_api_router
    from stockai.web.calendar_routes import calendar_api_router
    from stockai.web.dividend_routes import dividend_api_router
    from stockai.web.forecast_routes import forecast_api_router
    from stockai.web.ihsg_routes import ihsg_api_router
    from stockai.web.financial_routes import financial_api_router
    from stockai.web.judgment_routes import judgment_api_router
    from stockai.web.llm_routes import llm_api_router
    from stockai.web.ownership_routes import ownership_api_router
    from stockai.web.portfolio_routes import portfolio_api_router
    from stockai.web.sector_routes import sector_api_router
    from stockai.web.routes import api_router
    from stockai.web.spa import mount_spa

    app.include_router(api_router, prefix="/api")
    app.include_router(llm_api_router, prefix="/api")
    app.include_router(backdate_api_router, prefix="/api")
    app.include_router(forecast_api_router, prefix="/api")
    app.include_router(ihsg_api_router, prefix="/api")
    app.include_router(portfolio_api_router, prefix="/api")
    app.include_router(sector_api_router, prefix="/api")
    app.include_router(ownership_api_router, prefix="/api")
    app.include_router(judgment_api_router, prefix="/api")
    app.include_router(calendar_api_router, prefix="/api")
    app.include_router(dividend_api_router, prefix="/api")
    app.include_router(financial_api_router, prefix="/api")

    @app.exception_handler(HTTPException)
    async def http_exception_handler(request: Request, exc: HTTPException):
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": exc.detail},
            headers=getattr(exc, "headers", None),
        )

    @app.exception_handler(Exception)
    async def general_exception_handler(request: Request, exc: Exception):
        logger.error(f"Unhandled exception: {exc}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content={"detail": "Internal server error"},
        )

    @app.get("/health")
    async def health_check():
        return {"status": "healthy", "version": __version__}

    # Last: catch-all for client-side routes.
    mount_spa(app)

    logger.info("StockAI Web Dashboard initialized")
    return app


# Create app instance
app = create_app()
