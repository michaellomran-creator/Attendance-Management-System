import logging
from typing import Any, Dict

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.api.v1.router import api_router
from app.core.config import Settings, settings
from app.core.database import SessionLocal, classify_db_exception
from app.core.exceptions import (
    database_unavailable_response,
    internal_server_error_response,
    register_exception_handlers,
)

logger = logging.getLogger(__name__)


def resolve_cors_options(app_settings: Settings) -> Dict[str, Any]:
    """Build explicit CORS allowlist options with regex matching permanently disabled."""
    origins = app_settings.cors_origins_list
    has_wildcard_origin = "*" in origins
    allow_credentials = bool(origins) and not has_wildcard_origin

    return {
        "allow_origins": ["*"] if has_wildcard_origin else origins,
        "allow_origin_regex": None,
        "allow_credentials": allow_credentials,
        "allow_methods": ["*"],
        "allow_headers": ["*"],
    }


def create_app(app_settings: Settings = settings) -> FastAPI:
    application = FastAPI(
        title=app_settings.APP_NAME,
        version="1.0.0",
        description="Multi-Organization Workforce Attendance Management Platform by NORAM DIGITAL SOLUTIONS",
        openapi_url=f"{app_settings.API_V1_PREFIX}/openapi.json",
        docs_url="/docs",
        redoc_url="/redoc",
    )

    register_exception_handlers(application)

    # Register inner HTTP error/security middleware BEFORE CORSMiddleware so
    # Starlette's insert(0) ordering places CORSMiddleware outermost, keeping
    # Access-Control-Allow-Origin headers intact even on 500/503 responses.
    @application.middleware("http")
    async def add_security_headers(request, call_next):
        try:
            response = await call_next(request)
        except SQLAlchemyError as exc:
            response = database_unavailable_response(exc)
        except Exception as exc:
            response = internal_server_error_response(exc)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        return response

    application.add_middleware(
        CORSMiddleware,
        **resolve_cors_options(app_settings),
    )

    @application.get("/health", tags=["Health"])
    def health_check() -> dict:
        db_status = "ok"
        try:
            with SessionLocal() as db:
                db.execute(text("SELECT 1"))
        except Exception as exc:
            diag = classify_db_exception(exc)
            logger.error(
                "Database health check failed (exception=%s, nested=%s, category=%s, sqlstate=%s, os_errno=%s)",
                diag["exception"],
                diag["nested"],
                diag["category"],
                diag["sqlstate"],
                diag["os_errno"],
            )
            db_status = "unavailable"
        return {"status": "ok" if db_status == "ok" else "degraded", "database": db_status}

    application.include_router(api_router, prefix=app_settings.API_V1_PREFIX)
    return application


app = create_app()
