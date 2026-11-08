"""Application settings, loaded from environment variables and the .env file."""

from functools import lru_cache
from typing import Literal

from pydantic import SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

Effort = Literal["low", "medium", "high", "xhigh", "max"]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # Anthropic. The key is optional at startup so the app (and tests) can run without it;
    # the chat endpoint answers with an error event when it is missing.
    anthropic_api_key: SecretStr | None = None
    anthropic_model: str = "claude-haiku-5-5"
    anthropic_effort: Effort = "medium"
    anthropic_max_tokens: int = 8000

    # Chat request limits
    chat_max_messages: int = 40
    chat_max_message_chars: int = 4000

    # External data services (used from spec 02 onwards)
    cadastre_wfs_url: str = "https://gsavalik.envir.ee/geoserver/kataster/ows"
    forest_wfs_url: str = "https://gsavalik.envir.ee/geoserver/metsaregister/ows"
    http_timeout_seconds: float = 10.0
    max_tool_calls_per_turn: int = 6
    cache_ttl_seconds: int = 3600

    # Logging
    log_level: str = "INFO"
    log_message_content: bool = False

    @field_validator("anthropic_api_key", mode="before")
    @classmethod
    def empty_key_is_none(cls, value: object) -> object:
        # `ANTHROPIC_API_KEY=` (empty, as in .env.example) means "not configured".
        return None if isinstance(value, str) and not value.strip() else value


@lru_cache
def get_settings() -> Settings:
    return Settings()
