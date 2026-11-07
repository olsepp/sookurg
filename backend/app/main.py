"""FastAPI entry point."""

from fastapi import FastAPI

from app.config import get_settings

app = FastAPI(title="Forest chatbot API")


@app.get("/api/health")
def health() -> dict:
    settings = get_settings()
    return {
        "status": "ok",
        "model": settings.anthropic_model,
        "anthropic_key_configured": settings.anthropic_api_key is not None,
    }
