"""In-memory ``UserRepo`` and ``ConversationRepo`` with the same behaviour as the Postgres
ones (``tests/test_repo_contract.py`` runs the same tests against both).

Both repos share one ``FakeDb``. Set ``db.down = True`` to make every call raise
``DatabaseUnavailable``.
"""

import asyncio
import copy
import uuid
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta

from app.auth import hash_token
from app.db.repo import (
    PLACEHOLDER_ERROR,
    Answer,
    Conversation,
    ConversationSummary,
    DatabaseUnavailable,
    DuplicateEmail,
    LastTurnNotRetryable,
    StoredMessage,
    TurnConflict,
    User,
)


class FakeClock:
    """A clock that moves one second forward on every call, so timestamps are distinct and
    ordered. ``advance`` / ``set`` move it explicitly."""

    def __init__(self, start: datetime | None = None) -> None:
        self.now = start or datetime(2026, 11, 15, 12, 0, tzinfo=UTC)

    def __call__(self) -> datetime:
        self.now += timedelta(seconds=1)
        return self.now

    def advance(self, **delta: float) -> None:
        self.now += timedelta(**delta)

    def set(self, now: datetime) -> None:
        self.now = now


@dataclass
class _Session:
    user_id: uuid.UUID
    expires_at: datetime


@dataclass
class _Conversation:
    summary: ConversationSummary
    user_id: uuid.UUID
    messages: list[StoredMessage] = field(default_factory=list)
    measurements: dict | None = None


@dataclass
class FakeDb:
    clock: FakeClock = field(default_factory=FakeClock)
    down: bool = False
    users: dict[uuid.UUID, User] = field(default_factory=dict)
    sessions: dict[bytes, _Session] = field(default_factory=dict)
    conversations: dict[uuid.UUID, _Conversation] = field(default_factory=dict)
    # The next append_turn raises TurnConflict, as if another tab stored a turn just before.
    conflict_next_append: bool = False

    # --- Sync helpers for setting up API tests (no argon2, no event loop) ---

    def add_user(self, email: str = "oliver@example.ee") -> User:
        user = User(uuid.uuid4(), email, "not-a-real-hash", self.clock())
        self.users[user.id] = user
        return user

    def add_session(self, user_id: uuid.UUID, token: str) -> None:
        self.sessions[hash_token(token)] = _Session(user_id, self.clock() + timedelta(days=30))

    def add_conversation(
        self,
        user_id: uuid.UUID,
        title: str = "Vestlus",
        messages: list[StoredMessage] | None = None,
    ) -> ConversationSummary:
        now = self.clock()
        summary = ConversationSummary(uuid.uuid4(), title, now, now)
        self.conversations[summary.id] = _Conversation(summary, user_id, list(messages or []))
        return summary

    def messages(self, conversation_id: uuid.UUID) -> list[StoredMessage]:
        return self.conversations[conversation_id].messages

    async def io(self) -> None:
        """Every repo call starts here: a real suspension point, like a network round trip
        (so cancellation tests can't pass by accident), and the "database down" switch."""
        await asyncio.sleep(0)
        if self.down:
            raise DatabaseUnavailable()


class FakeUserRepo:
    def __init__(self, db: FakeDb) -> None:
        self.db = db

    async def create_user(self, email: str, password_hash: str) -> User:
        await self.db.io()
        if any(u.email == email for u in self.db.users.values()):
            raise DuplicateEmail()
        user = User(uuid.uuid4(), email, password_hash, self.db.clock())
        self.db.users[user.id] = user
        return user

    async def get_user_by_email(self, email: str) -> User | None:
        await self.db.io()
        return next((u for u in self.db.users.values() if u.email == email), None)

    async def get_user(self, user_id: uuid.UUID) -> User | None:
        await self.db.io()
        return self.db.users.get(user_id)

    async def update_password_hash(self, user_id: uuid.UUID, password_hash: str) -> None:
        await self.db.io()
        if user := self.db.users.get(user_id):
            self.db.users[user_id] = replace(user, password_hash=password_hash)

    async def create_session(self, token_hash: bytes, user_id: uuid.UUID, ttl: timedelta) -> None:
        await self.db.io()
        self.db.sessions[token_hash] = _Session(user_id, self.db.clock() + ttl)

    async def get_session_user(self, token_hash: bytes) -> User | None:
        await self.db.io()
        session = self.db.sessions.get(token_hash)
        if session is None:
            return None
        if session.expires_at <= self.db.clock():
            del self.db.sessions[token_hash]
            return None
        return self.db.users.get(session.user_id)

    async def delete_session(self, token_hash: bytes) -> None:
        await self.db.io()
        self.db.sessions.pop(token_hash, None)


def _matches(conversation: _Conversation, query: str) -> bool:
    """ILIKE '%query%' with the pattern characters escaped: a plain case-insensitive
    substring test."""
    needle = query.lower()
    return needle in conversation.summary.title.lower() or any(
        needle in message.content.lower() for message in conversation.messages
    )


class FakeConversationRepo:
    def __init__(self, db: FakeDb) -> None:
        self.db = db

    def _owned(self, user_id: uuid.UUID, conversation_id: uuid.UUID) -> _Conversation | None:
        found = self.db.conversations.get(conversation_id)
        return found if found is not None and found.user_id == user_id else None

    def _touch(self, conversation: _Conversation, **changes: object) -> None:
        conversation.summary = replace(conversation.summary, updated_at=self.db.clock(), **changes)

    async def create_conversation(self, user_id: uuid.UUID, title: str) -> ConversationSummary:
        await self.db.io()
        now = self.db.clock()
        summary = ConversationSummary(uuid.uuid4(), title, now, now)
        self.db.conversations[summary.id] = _Conversation(summary, user_id)
        return summary

    async def list_conversations(
        self, user_id: uuid.UUID, limit: int, query: str | None = None
    ) -> list[ConversationSummary]:
        await self.db.io()
        found = [
            c
            for c in self.db.conversations.values()
            if c.user_id == user_id and (not query or _matches(c, query))
        ]
        found.sort(key=lambda c: (c.summary.updated_at, c.summary.created_at), reverse=True)
        return [c.summary for c in found[:limit]]

    async def get_conversation(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, *, map_events: bool = True
    ) -> Conversation | None:
        await self.db.io()
        found = self._owned(user_id, conversation_id)
        if found is None:
            return None
        s = found.summary
        messages = [m if map_events else replace(m, map_events=[]) for m in found.messages]
        measurements = copy.deepcopy(found.measurements)
        return Conversation(s.id, s.title, s.created_at, s.updated_at, messages, measurements)

    async def get_message_map_events(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, position: int
    ) -> list[dict] | None:
        await self.db.io()
        found = self._owned(user_id, conversation_id)
        if found is None:
            return None
        row = next((r for r in found.messages if r.position == position), None)
        return copy.deepcopy(row.map_events) if row is not None else None

    async def set_measurements(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, measurements: dict | None
    ) -> bool:
        await self.db.io()
        found = self._owned(user_id, conversation_id)
        if found is None:
            return False
        # A copy, as a database would keep: later changes to the caller's dict don't leak in.
        found.measurements = copy.deepcopy(measurements)
        return True

    async def rename_conversation(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, title: str
    ) -> ConversationSummary | None:
        await self.db.io()
        found = self._owned(user_id, conversation_id)
        if found is None:
            return None
        self._touch(found, title=title)
        return found.summary

    async def delete_conversation(self, user_id: uuid.UUID, conversation_id: uuid.UUID) -> bool:
        await self.db.io()
        if self._owned(user_id, conversation_id) is None:
            return False
        del self.db.conversations[conversation_id]
        return True

    async def delete_all_conversations(self, user_id: uuid.UUID) -> None:
        await self.db.io()
        for key in [k for k, c in self.db.conversations.items() if c.user_id == user_id]:
            del self.db.conversations[key]

    async def append_turn(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, content: str
    ) -> int | None:
        await self.db.io()
        found = self._owned(user_id, conversation_id)
        if found is None:
            return None
        if self.db.conflict_next_append:
            self.db.conflict_next_append = False
            raise TurnConflict()
        position = len(found.messages)
        found.messages += [
            StoredMessage(position, "user", content),
            StoredMessage(position + 1, "assistant", "", error=PLACEHOLDER_ERROR),
        ]
        self._touch(found)
        return position + 1

    async def finish_turn(
        self, user_id: uuid.UUID, conversation_id: uuid.UUID, position: int, answer: Answer
    ) -> bool:
        await self.db.io()
        found = self._owned(user_id, conversation_id)
        if found is None or position >= len(found.messages):
            return False
        if found.messages[position].role != "assistant":
            return False
        found.messages[position] = StoredMessage(
            position,
            "assistant",
            answer.content,
            error=answer.error,
            stopped=answer.stopped,
            sources=answer.sources,
            stands_scope=answer.stands_scope,
            map_events=answer.map_events,
        )
        self._touch(found)
        return True

    async def append_map_note(
        self,
        user_id: uuid.UUID,
        conversation_id: uuid.UUID | None,
        title: str,
        content: str,
        map_events: list[dict],
        sources: list[dict] | None = None,
    ) -> ConversationSummary | None:
        await self.db.io()
        if conversation_id is None:
            now = self.db.clock()
            found = _Conversation(ConversationSummary(uuid.uuid4(), title, now, now), user_id)
            self.db.conversations[found.summary.id] = found
        else:
            owned = self._owned(user_id, conversation_id)
            if owned is None:
                return None
            found = owned
            self._touch(found)
        found.messages.append(
            StoredMessage(
                len(found.messages),
                "map",
                content,
                sources=copy.deepcopy(list(sources or [])),
                map_events=copy.deepcopy(map_events),
            )
        )
        return found.summary

    async def delete_last_turn(self, user_id: uuid.UUID, conversation_id: uuid.UUID) -> bool:
        await self.db.io()
        found = self._owned(user_id, conversation_id)
        if found is None:
            return False
        last = found.messages[-1] if found.messages else None
        if last is None or last.role != "assistant" or last.error is None or last.stopped:
            raise LastTurnNotRetryable()
        del found.messages[-2:]
        return True
