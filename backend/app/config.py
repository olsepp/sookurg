"""Application settings, loaded from environment variables and the .env file."""

from functools import lru_cache

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # Anthropic. The key is optional at startup so the app (and tests) can run without it;
    # the chat endpoint will refuse requests when it is missing.
    anthropic_api_key: SecretStr | None = None
    anthropic_model: str = "claude-sonnet-5-5"

    # External data services
    cadastre_wfs_url: str = "https://gsavalik.envir.ee/geoserver/kataster/ows"
    forest_wfs_url: str = "https://gsavalik.envir.ee/geoserver/metsaregister/ows"

    # Limits
    http_timeout_seconds: float = 10.0
    max_tool_calls_per_turn: int = 6
    cache_ttl_seconds: int = 3600


@lru_cache
def get_settings() -> Settings:
    return Settings()
