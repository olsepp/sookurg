"""Repositories: the only way the rest of the app reads or writes the database.

Routers depend on the ``UserRepo`` and ``ConversationRepo`` protocols (see ``api/deps.py``),
so tests swap in the in-memory fakes from ``tests/fakes.py``. Both implementations return the
plain records defined here, never ORM objects.

Every conversation lookup is scoped by ``user_id``: another user's conversation behaves
exactly like a missing one. Each method runs in its own transaction.
"""

import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol

import asyncpg
from sqlalchemy import delete, exists, func, or_, select, update
from sqlalchemy.exc import DBAPIError, IntegrityError, InterfaceError, OperationalError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db import models as m

Clock = Callable[[], datetime]

# The error stored with the assistant placeholder until the answer is saved. If the server
# dies mid-answer, the chat later shows the question with this text instead of no answer.
PLACEHOLDER_ERROR = "Vastus jäi pooleli."


def utc_now() -> datetime:
    return datetime.now(UTC)


# --- Errors ---------------------------------------------------------------------------------


class DatabaseUnavailable(Exception):
    """Postgres could not be reached. The API answers 503 (see ``api/errors.py``)."""


class DuplicateEmail(Exception):
    """A user with this email already exists."""


class TurnConflict(Exception):
    """Another turn was stored at the same positions at the same time (two tabs sending)."""


class LastTurnNotRetryable(Exception):
    """The last answer has no error, or was stopped, so it can't be asked again."""


# --- Records --------------------------------------------------------------------------------


@dataclass(frozen=True)
class User:
    id: uuid.UUID
    email: str
    password_hash: str
    created_at: datetime


@dataclass(frozen=True)
class ConversationSummary:
    id: uuid.UUID
    title: str
    created_at: datetime
    updated_at: datetime


@dataclass(frozen=True)
class StoredMessage:
    position: int
    role: str  # "user", its "assistant" answer next, or "map" (a map note, spec 15 §5.4)
    content: str
    error: str | None = None
    stopped: bool = False
    sources: list[dict[str, Any]] = field(default_factory=list)
    stands_scope: str | None = None
    map_events: list[dict[str, Any]] = field(default_factory=list)


@dataclass(frozen=True)
class Conversation(ConversationSummary):
    messages: list[StoredMessage]
    # The saved lines and areas (spec 11 §4.1), or None. Small, so always loaded.
    measurements: dict[str, Any] | None = None


@dataclass(frozen=True)
class Answer:
    """What a finished (or stopped, or failed) turn stores in its assistant placeholder."""

    content: str
    error: str | None = None
    stopped: bool = False
    sources: list[dict[str, Any]] = field(default_factory=list)
    stands_scope: str | None = None
    map_events: list[dict[str, Any]] = field(default_factory=list)


# --- Protocols ------------------------------------------------------------------------------


class UserRepo(Protocol):
    async def create_user(self, email: str, password_hash: str) -> User:
        """Raises ``DuplicateEmail``. ``email`` is stored as given (normalise it first)."""
        ...

    async def get_user_by_email(self, email: str) -> User | None: ...

    async def get_user(self, user_id: uuid.UUID) -> User | None: ...

    async def update_password_hash(self, user_id: uuid.UUID, password_hash: str) -> None: ...

    async def create_session(self, token_hash: bytes, user_id: uuid.UUID, ttl: timedelta) -> None:
        """A session that expires ``ttl`` from now (by the repo's clock)."""
        ...

    async def get_session_user(self, token_hash: bytes) -> User | None:
        """The user of a session that has not expired. An expired session found here is
        deleted (there is no background cleanup)."""
        ...

    async def delete_session(self, token_hash: bytes) -> None: ...


class ConversationRepo(Protocol):
    async def create_conversation(self, user_id: uuid.UUID, title: str) -> ConversationSummary: ...

    async def list_conversations(
        self, user_id: uuid.UUID, limit: int, query: str | None = None
    ) -> list[ConversationSummary]:
        """Newest ``updated_at`` first. With a ``query``, only conversations whose title or
        any message's content contains it (case-insensitive, matched literally). Never loads
        ``map_events``."""
        ...

    async def get_conversation(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, *, map_events: bool = True
    ) -> Conversation | None:
        """With all messages in position order and the saved ``measurements``. The messages'
        ``map_events`` (large) are loaded only when ``map_events`` is true, otherwise left
        empty."""
        ...

    async def get_message_map_events(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, position: int
    ) -> list[dict[str, Any]] | None:
        """One message's ``map_events`` (for a map note's context line, spec 15 §5.4); None
        if there is no such conversation or message."""
        ...

    async def set_measurements(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, measurements: dict[str, Any] | None
    ) -> bool:
        """Replace the saved measurements (None: none). Doesn't touch ``updated_at``, so
        measuring doesn't reorder the list. False if there is no such conversation."""
        ...

    async def rename_conversation(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, title: str
    ) -> ConversationSummary | None: ...

    async def delete_conversation(self, user_id: uuid.UUID, conversation_id: uuid.UUID) -> bool:
        """False if there was no such conversation (of this user)."""
        ...

    async def delete_all_conversations(self, user_id: uuid.UUID) -> None: ...

    async def append_turn(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, content: str
    ) -> int | None:
        """Store a user message and an assistant placeholder (``content=''``,
        ``error=PLACEHOLDER_ERROR``) at the next two positions, in one transaction, and touch
        ``updated_at``. Returns the placeholder's position, or None if there is no such
        conversation. Raises ``TurnConflict`` if those positions were taken meanwhile."""
        ...

    async def finish_turn(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, position: int, answer: Answer
    ) -> bool:
        """Overwrite the assistant placeholder at ``position`` and touch ``updated_at``.
        False if it no longer exists (the conversation or turn was deleted meanwhile)."""
        ...

    async def delete_last_turn(self, user_id: uuid.UUID, conversation_id: uuid.UUID) -> bool:
        """Delete the last user message and its answer, but only if the answer is the last
        message, has an ``error`` and was not ``stopped`` (otherwise
        ``LastTurnNotRetryable``; so a map note is never deleted). False if there is no such
        conversation."""
        ...

    async def append_map_note(
        self,
        user_id: uuid.UUID,
        conversation_id: uuid.UUID | None,
        title: str,
        content: str,
        map_events: list[dict[str, Any]],
        sources: list[dict[str, Any]] | None = None,
    ) -> ConversationSummary | None:
        """Store a map note (role ``map``, spec 15 §5.4) at the next position and touch
        ``updated_at``. ``conversation_id`` None creates the conversation first, titled
        ``title`` (ignored otherwise). Returns the conversation, or None if there is no such
        conversation. Raises ``TurnConflict`` if the position was taken meanwhile."""
        ...


def like_pattern(query: str) -> str:
    """A LIKE pattern matching ``query`` literally anywhere (escape character ``\\``)."""
    escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


# --- Postgres -------------------------------------------------------------------------------

# Errors that mean "can't talk to Postgres" rather than a bug in a query. SQLAlchemy wraps
# connect-time asyncpg errors in a plain DBAPIError, so the whole cause chain is checked.
_UNAVAILABLE = (
    OSError,  # includes ConnectionRefusedError and socket errors while connecting
    TimeoutError,
    OperationalError,
    InterfaceError,
    asyncpg.PostgresConnectionError,
    asyncpg.CannotConnectNowError,  # Postgres is starting up or shutting down
    asyncpg.InvalidCatalogNameError,  # the database doesn't exist
    asyncpg.InvalidAuthorizationSpecificationError,  # wrong user or password
)


def _is_unavailable(error: BaseException) -> bool:
    current: BaseException | None = error
    for _ in range(5):
        if current is None:
            return False
        if isinstance(current, _UNAVAILABLE):
            return True
        if isinstance(current, DBAPIError) and current.connection_invalidated:
            return True
        current = current.__cause__ or getattr(current, "orig", None)
    return False


class _PgRepo:
    def __init__(self, sessions: async_sessionmaker[AsyncSession], clock: Clock = utc_now):
        self._sessions = sessions
        self._clock = clock

    @asynccontextmanager
    async def _tx(self) -> AsyncIterator[AsyncSession]:
        """A session in a transaction (committed on success), with connection failures
        turned into ``DatabaseUnavailable``."""
        try:
            async with self._sessions.begin() as session:
                yield session
        except IntegrityError:
            raise
        except Exception as e:
            if _is_unavailable(e):
                raise DatabaseUnavailable() from e
            raise


def _user(row: m.User) -> User:
    return User(
        id=row.id, email=row.email, password_hash=row.password_hash, created_at=row.created_at
    )


_SUMMARY_COLUMNS = (
    m.Conversation.id,
    m.Conversation.title,
    m.Conversation.created_at,
    m.Conversation.updated_at,
)


def _summary(row: Any) -> ConversationSummary:
    return ConversationSummary(
        id=row.id, title=row.title, created_at=row.created_at, updated_at=row.updated_at
    )


class PgUserRepo(_PgRepo):
    async def create_user(self, email: str, password_hash: str) -> User:
        row = m.User(
            id=uuid.uuid4(), email=email, password_hash=password_hash, created_at=self._clock()
        )
        try:
            async with self._tx() as s:
                s.add(row)
        except IntegrityError as e:
            raise DuplicateEmail() from e
        return _user(row)

    async def get_user_by_email(self, email: str) -> User | None:
        async with self._tx() as s:
            row = await s.scalar(select(m.User).where(m.User.email == email))
            return _user(row) if row else None

    async def get_user(self, user_id: uuid.UUID) -> User | None:
        async with self._tx() as s:
            row = await s.get(m.User, user_id)
            return _user(row) if row else None

    async def update_password_hash(self, user_id: uuid.UUID, password_hash: str) -> None:
        async with self._tx() as s:
            await s.execute(
                update(m.User).where(m.User.id == user_id).values(password_hash=password_hash)
            )

    async def create_session(self, token_hash: bytes, user_id: uuid.UUID, ttl: timedelta) -> None:
        now = self._clock()
        async with self._tx() as s:
            s.add(
                m.Session(
                    token_hash=token_hash, user_id=user_id, created_at=now, expires_at=now + ttl
                )
            )

    async def get_session_user(self, token_hash: bytes) -> User | None:
        async with self._tx() as s:
            found = (
                await s.execute(
                    select(m.Session.expires_at, m.User)
                    .join(m.User, m.User.id == m.Session.user_id)
                    .where(m.Session.token_hash == token_hash)
                )
            ).first()
            if found is None:
                return None
            if found.expires_at <= self._clock():
                await s.execute(delete(m.Session).where(m.Session.token_hash == token_hash))
                return None
            return _user(found.User)

    async def delete_session(self, token_hash: bytes) -> None:
        async with self._tx() as s:
            await s.execute(delete(m.Session).where(m.Session.token_hash == token_hash))


class PgConversationRepo(_PgRepo):
    @staticmethod
    def _owned(user_id: uuid.UUID, conversation_id: uuid.UUID) -> Any:
        return (m.Conversation.id == conversation_id) & (m.Conversation.user_id == user_id)

    async def create_conversation(self, user_id: uuid.UUID, title: str) -> ConversationSummary:
        now = self._clock()
        row = m.Conversation(
            id=uuid.uuid4(), user_id=user_id, title=title, created_at=now, updated_at=now
        )
        async with self._tx() as s:
            s.add(row)
        return _summary(row)

    async def list_conversations(
        self, user_id: uuid.UUID, limit: int, query: str | None = None
    ) -> list[ConversationSummary]:
        stmt = select(*_SUMMARY_COLUMNS).where(m.Conversation.user_id == user_id)
        if query:
            pattern = like_pattern(query)
            in_messages = exists().where(
                m.Message.conversation_id == m.Conversation.id,
                m.Message.content.ilike(pattern, escape="\\"),
            )
            stmt = stmt.where(or_(m.Conversation.title.ilike(pattern, escape="\\"), in_messages))
        stmt = stmt.order_by(
            m.Conversation.updated_at.desc(), m.Conversation.created_at.desc()
        ).limit(limit)
        async with self._tx() as s:
            return [_summary(row) for row in await s.execute(stmt)]

    async def get_conversation(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, *, map_events: bool = True
    ) -> Conversation | None:
        columns = [
            m.Message.position,
            m.Message.role,
            m.Message.content,
            m.Message.error,
            m.Message.stopped,
            m.Message.sources,
            m.Message.stands_scope,
        ]
        if map_events:
            columns.append(m.Message.map_events)
        async with self._tx() as s:
            head = (
                await s.execute(
                    select(*_SUMMARY_COLUMNS, m.Conversation.measurements).where(
                        self._owned(user_id, conversation_id)
                    )
                )
            ).first()
            if head is None:
                return None
            rows = await s.execute(
                select(*columns)
                .where(m.Message.conversation_id == conversation_id)
                .order_by(m.Message.position)
            )
            messages = [StoredMessage(**row._asdict()) for row in rows]
        return Conversation(
            id=head.id,
            title=head.title,
            created_at=head.created_at,
            updated_at=head.updated_at,
            messages=messages,
            measurements=head.measurements,
        )

    async def get_message_map_events(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, position: int
    ) -> list[dict[str, Any]] | None:
        async with self._tx() as s:
            return await s.scalar(
                select(m.Message.map_events)
                .join(m.Conversation, m.Conversation.id == m.Message.conversation_id)
                .where(self._owned(user_id, conversation_id), m.Message.position == position)
            )

    async def set_measurements(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, measurements: dict[str, Any] | None
    ) -> bool:
        async with self._tx() as s:
            updated = await s.scalar(
                update(m.Conversation)
                .where(self._owned(user_id, conversation_id))
                .values(measurements=measurements)
                .returning(m.Conversation.id)
            )
        return updated is not None

    async def rename_conversation(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, title: str
    ) -> ConversationSummary | None:
        async with self._tx() as s:
            row = (
                await s.execute(
                    update(m.Conversation)
                    .where(self._owned(user_id, conversation_id))
                    .values(title=title, updated_at=self._clock())
                    .returning(*_SUMMARY_COLUMNS)
                )
            ).first()
        return _summary(row) if row else None

    async def delete_conversation(self, user_id: uuid.UUID, conversation_id: uuid.UUID) -> bool:
        async with self._tx() as s:
            deleted = await s.scalar(
                delete(m.Conversation)
                .where(self._owned(user_id, conversation_id))
                .returning(m.Conversation.id)
            )
        return deleted is not None

    async def delete_all_conversations(self, user_id: uuid.UUID) -> None:
        async with self._tx() as s:
            await s.execute(delete(m.Conversation).where(m.Conversation.user_id == user_id))

    async def append_turn(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, content: str
    ) -> int | None:
        try:
            async with self._tx() as s:
                touched = await s.scalar(
                    update(m.Conversation)
                    .where(self._owned(user_id, conversation_id))
                    .values(updated_at=self._clock())
                    .returning(m.Conversation.id)
                )
                if touched is None:
                    return None
                last = await s.scalar(
                    select(func.max(m.Message.position)).where(
                        m.Message.conversation_id == conversation_id
                    )
                )
                position = -1 if last is None else last
                now = self._clock()
                s.add_all(
                    [
                        m.Message(
                            conversation_id=conversation_id,
                            position=position + 1,
                            role="user",
                            content=content,
                            created_at=now,
                        ),
                        m.Message(
                            conversation_id=conversation_id,
                            position=position + 2,
                            role="assistant",
                            content="",
                            error=PLACEHOLDER_ERROR,
                            created_at=now,
                        ),
                    ]
                )
                await s.flush()
        except IntegrityError as e:
            raise TurnConflict() from e
        return position + 2

    async def finish_turn(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, position: int, answer: Answer
    ) -> bool:
        async with self._tx() as s:
            touched = await s.scalar(
                update(m.Conversation)
                .where(self._owned(user_id, conversation_id))
                .values(updated_at=self._clock())
                .returning(m.Conversation.id)
            )
            if touched is None:
                return False
            updated = await s.scalar(
                update(m.Message)
                .where(
                    m.Message.conversation_id == conversation_id,
                    m.Message.position == position,
                    m.Message.role == "assistant",
                )
                .values(
                    content=answer.content,
                    error=answer.error,
                    stopped=answer.stopped,
                    sources=answer.sources,
                    stands_scope=answer.stands_scope,
                    map_events=answer.map_events,
                )
                .returning(m.Message.id)
            )
        return updated is not None

    async def append_map_note(
        self,
        user_id: uuid.UUID,
        conversation_id: uuid.UUID | None,
        title: str,
        content: str,
        map_events: list[dict[str, Any]],
        sources: list[dict[str, Any]] | None = None,
    ) -> ConversationSummary | None:
        now = self._clock()
        try:
            async with self._tx() as s:
                if conversation_id is None:
                    created = m.Conversation(
                        id=uuid.uuid4(),
                        user_id=user_id,
                        title=title,
                        created_at=now,
                        updated_at=now,
                    )
                    s.add(created)
                    await s.flush()
                    summary = _summary(created)
                    position = 0
                else:
                    row = (
                        await s.execute(
                            update(m.Conversation)
                            .where(self._owned(user_id, conversation_id))
                            .values(updated_at=now)
                            .returning(*_SUMMARY_COLUMNS)
                        )
                    ).first()
                    if row is None:
                        return None
                    summary = _summary(row)
                    last = await s.scalar(
                        select(func.max(m.Message.position)).where(
                            m.Message.conversation_id == conversation_id
                        )
                    )
                    position = 0 if last is None else last + 1
                s.add(
                    m.Message(
                        conversation_id=summary.id,
                        position=position,
                        role="map",
                        content=content,
                        sources=list(sources or []),
                        map_events=map_events,
                        created_at=now,
                    )
                )
                await s.flush()
        except IntegrityError as e:
            raise TurnConflict() from e
        return summary

    async def delete_last_turn(self, user_id: uuid.UUID, conversation_id: uuid.UUID) -> bool:
        async with self._tx() as s:
            owned = await s.scalar(
                select(m.Conversation.id).where(self._owned(user_id, conversation_id))
            )
            if owned is None:
                return False
            last = (
                await s.execute(
                    select(m.Message.position, m.Message.role, m.Message.error, m.Message.stopped)
                    .where(m.Message.conversation_id == conversation_id)
                    .order_by(m.Message.position.desc())
                    .limit(1)
                )
            ).first()
            if last is None or last.role != "assistant" or last.error is None or last.stopped:
                raise LastTurnNotRetryable()
            await s.execute(
                delete(m.Message).where(
                    m.Message.conversation_id == conversation_id,
                    m.Message.position >= last.position - 1,
                )
            )
        return True
