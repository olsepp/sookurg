import pytest

from app.config import Settings


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ("postgresql://u:p@host:5432/db", "postgresql+asyncpg://u:p@host:5432/db"),
        ("postgres://u:p@host:5432/db", "postgresql+asyncpg://u:p@host:5432/db"),
        ("postgresql+asyncpg://u:p@host/db", "postgresql+asyncpg://u:p@host/db"),
    ],
)
def test_database_url_gets_the_async_driver(given: str, expected: str) -> None:
    # Railway's Postgres gives `postgresql://`; SQLAlchemy needs the asyncpg driver named.
    assert Settings(_env_file=None, database_url=given).database_url == expected
