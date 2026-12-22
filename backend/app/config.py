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

    # External data services (WFS)
    cadastre_wfs_url: str = "https://gsavalik.envir.ee/geoserver/kataster/wfs"
    forest_wfs_url: str = "https://gsavalik.envir.ee/geoserver/metsaregister/ows"
    http_timeout_seconds: float = 10.0
    cache_ttl_seconds: int = 3600

    # Agent loop
    max_tool_calls_per_turn: int = 6

    # Forest tools: at most this many stands in a list_forest_stands result (largest first)
    max_stands_in_result: int = 60

    # Property search and whole properties (spec 07 §11)
    search_fetch_limit: int = 200  # units read in the first search step
    search_max_properties: int = 8  # more matches -> "too many"; also the most on the map
    max_units_in_result: int = 30  # units listed in a get_property result
    max_property_units: int = 20  # units whose stands list_property_stands fetches at once

    # Nature protection (spec 08 §11)
    eelis_wfs_url: str = "https://gsavalik.envir.ee/geoserver/eelis/ows"
    protection_radius_m: float = 500  # what counts as near the land
    protection_edge_m: float = 5  # reaching no further into the land than this: borders
    max_protection_areas: int = 15  # areas listed for the model
    max_protection_objects: int = 10  # protected objects listed for the model
    max_protection_species: int = 10  # protected species listed for the model (spec 09)
    # A compensation zone at least this much inside the public areas is in_listed_area
    protection_listed_area_share: float = 0.9

    # Forest notifications (spec 13 §11): items listed for the model
    max_notifications: int = 30

    # Database (accounts and chat history). Nothing connects at startup, so the app still
    # starts without Postgres; endpoints that need it answer 503.
    database_url: str = "postgresql+asyncpg://sookurg:sookurg@localhost:5432/sookurg"

    # Accounts: fixed session lifetime (not sliding); set the cookie's Secure flag behind HTTPS
    session_ttl_days: int = 30
    session_cookie_secure: bool = False
    # Who may register, log in and use a session: comma-separated emails, case-insensitive.
    # Empty means no one (closed by default).
    allowed_emails: str = ""

    # Chat history: the conversation list holds at most this many (newest first)
    conversation_list_limit: int = 200
    # The largest measurements body a saved chat accepts (spec 11 §4.2)
    measurements_max_bytes: int = 2 * 1024 * 1024

    # Logging
    log_level: str = "INFO"
    log_message_content: bool = False

    @field_validator("anthropic_api_key", mode="before")
    @classmethod
    def empty_key_is_none(cls, value: object) -> object:
        # `ANTHROPIC_API_KEY=` (empty, as in .env.example) means "not configured".
        return None if isinstance(value, str) and not value.strip() else value

    def email_allowed(self, email: str) -> bool:
        allowed = {e.strip().lower() for e in self.allowed_emails.split(",") if e.strip()}
        return email.strip().lower() in allowed

    @field_validator("database_url")
    @classmethod
    def async_driver(cls, value: str) -> str:
        # Hosts (Railway) give `postgresql://` or `postgres://`; SQLAlchemy needs the driver.
        for scheme in ("postgresql://", "postgres://"):
            if value.startswith(scheme):
                return "postgresql+asyncpg://" + value.removeprefix(scheme)
        return value


@lru_cache
def get_settings() -> Settings:
    return Settings()
