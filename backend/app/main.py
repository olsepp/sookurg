"""FastAPI entry point."""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from anthropic import AsyncAnthropic
from fastapi import FastAPI

from app.api.auth import router as auth_router
from app.api.chat import router as chat_router
from app.api.conversations import router as conversations_router
from app.api.errors import install_error_handlers
from app.api.map import router as map_router
from app.codes import CodeLists
from app.config import get_settings
from app.db.engine import create_engine, create_session_factory
from app.history.turn import wait_for_pending_saves
from app.logging import setup_logging
from app.wfs.cache import TtlCache
from app.wfs.client import WfsClient

log = logging.getLogger("app")


def make_http_client(timeout: float) -> httpx.AsyncClient:
    """The shared HTTP client for the WFS services. Tests replace this to stay offline."""
    return httpx.AsyncClient(timeout=timeout, headers={"User-Agent": "sookurg-forest-chatbot"})


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    setup_logging(settings.log_level)
    key = settings.anthropic_api_key
    app.state.anthropic = AsyncAnthropic(api_key=key.get_secret_value()) if key else None
    http = make_http_client(settings.http_timeout_seconds)
    app.state.wfs = WfsClient(http, TtlCache(ttl_seconds=settings.cache_ttl_seconds))
    # Never fails: if the forest register is down, tools retry loading later.
    app.state.codes = CodeLists()
    await app.state.codes.load(app.state.wfs, settings.forest_wfs_url)
    # Does not connect: Postgres may be down, and only the endpoints that need it fail (503).
    app.state.db_engine = create_engine(settings.database_url)
    app.state.db_sessions = create_session_factory(app.state.db_engine)
    log.info(
        "startup",
        extra={
            "fields": {
                "model": settings.anthropic_model,
                "effort": settings.anthropic_effort,
                "api_key_set": key is not None,
                "cadastre_wfs_url": settings.cadastre_wfs_url,
                "forest_wfs_url": settings.forest_wfs_url,
                "code_lists_loaded": app.state.codes.loaded,
            }
        },
    )
    yield
    await wait_for_pending_saves()  # answers of streams cancelled just before shutdown
    await app.state.db_engine.dispose()
    await http.aclose()
    if app.state.anthropic is not None:
        await app.state.anthropic.close()


app = FastAPI(title="Forest chatbot API", lifespan=lifespan)
install_error_handlers(app)
app.include_router(auth_router)
app.include_router(chat_router)
app.include_router(conversations_router)
app.include_router(map_router)


@app.get("/api/health")
def health() -> dict:
    settings = get_settings()
    return {
        "status": "ok",
        "model": settings.anthropic_model,
        "anthropic_key_configured": settings.anthropic_api_key is not None,
    }
