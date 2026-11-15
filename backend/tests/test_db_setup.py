"""Database settings, startup without Postgres, and the 503 "database unavailable" path."""

import uuid
from collections.abc import Callable, Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.errors import install_error_handlers
from app.config import Settings, get_settings
from app.db.engine import create_engine, create_session_factory
from app.db.repo import DatabaseUnavailable, PgConversationRepo
from tests.conftest import fixture_server, offline_app

# Nothing listens on port 1, so connecting fails at once.
UNREACHABLE_URL = "postgresql+asyncpg://sookurg:sookurg@127.0.0.1:1/sookurg"

DB_SETTINGS = {
    "DATABASE_URL",
    "SESSION_TTL_DAYS",
    "SESSION_COOKIE_SECURE",
    "CONVERSATION_LIST_LIMIT",
}


def test_database_settings_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in DB_SETTINGS:
        monkeypatch.delenv(name, raising=False)
    settings = Settings(_env_file=None)
    assert settings.database_url == "postgresql+asyncpg://sookurg:sookurg@localhost:5432/sookurg"
    assert settings.session_ttl_days == 30
    assert settings.session_cookie_secure is False
    assert settings.conversation_list_limit == 200


@pytest.fixture
def unreachable_database(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv("DATABASE_URL", UNREACHABLE_URL)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.mark.usefixtures("unreachable_database")
def test_app_starts_without_database(monkeypatch: pytest.MonkeyPatch) -> None:
    with offline_app(monkeypatch, fixture_server) as client:
        response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


async def test_unreachable_postgres_raises_database_unavailable() -> None:
    engine = create_engine(UNREACHABLE_URL)
    sessions = create_session_factory(engine)
    try:
        with pytest.raises(DatabaseUnavailable):
            await PgConversationRepo(sessions).delete_all_conversations(uuid.uuid4())
    finally:
        await engine.dispose()


def test_database_unavailable_answers_503_and_logs_once(
    app_logs: Callable[[str], list[dict]],
) -> None:
    app = FastAPI()
    install_error_handlers(app)

    @app.get("/needs-db")
    def needs_db() -> None:
        raise DatabaseUnavailable() from ConnectionRefusedError()

    response = TestClient(app).get("/needs-db")
    assert response.status_code == 503
    assert response.json() == {"detail": "Andmebaas pole kättesaadav."}
    assert app_logs("db_unavailable") == [{"path": "/needs-db", "error": "ConnectionRefusedError"}]
