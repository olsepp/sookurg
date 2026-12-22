"""The async engine and session factory, created once at startup (see ``main.lifespan``).

Creating the engine does not connect: the first connection is made when a request needs the
database, so the app starts (and the map endpoints work) while Postgres is down.
"""

from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

# Seconds to wait for a new connection before the request fails with "database unavailable"
CONNECT_TIMEOUT_SECONDS = 5


def create_engine(database_url: str) -> AsyncEngine:
    return create_async_engine(
        database_url,
        pool_pre_ping=True,  # drop connections that died while Postgres restarted
        connect_args={"timeout": CONNECT_TIMEOUT_SECONDS},
    )


def create_session_factory(engine: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(engine, expire_on_commit=False)
