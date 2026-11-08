"""FastAPI entry point."""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from anthropic import AsyncAnthropic
from fastapi import FastAPI

from app.api.chat import router as chat_router
from app.config import get_settings
from app.logging import setup_logging

log = logging.getLogger("app")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    setup_logging(settings.log_level)
    key = settings.anthropic_api_key
    app.state.anthropic = AsyncAnthropic(api_key=key.get_secret_value()) if key else None
    log.info(
        "startup",
        extra={"fields": {"model": settings.anthropic_model, "api_key_set": key is not None}},
    )
    yield
    if app.state.anthropic is not None:
        await app.state.anthropic.close()


app = FastAPI(title="Forest chatbot API", lifespan=lifespan)
app.include_router(chat_router)


@app.get("/api/health")
def health() -> dict:
    settings = get_settings()
    return {
        "status": "ok",
        "model": settings.anthropic_model,
        "anthropic_key_configured": settings.anthropic_api_key is not None,
    }
