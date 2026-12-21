"""One set of repository tests, run against the in-memory fakes and, when TEST_DATABASE_URL
is set, against Postgres (each test in a transaction that is rolled back; the schema comes
from ``alembic upgrade head`` once per session)."""

import asyncio
import os
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.db.repo import (
    PLACEHOLDER_ERROR,
    Answer,
    ConversationRepo,
    DuplicateEmail,
    LastTurnNotRetryable,
    PgConversationRepo,
    PgUserRepo,
    User,
    UserRepo,
)
from tests.fakes import FakeClock, FakeConversationRepo, FakeDb, FakeUserRepo

TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
needs_postgres = pytest.mark.skipif(not TEST_DATABASE_URL, reason="TEST_DATABASE_URL not set")
BACKEND = Path(__file__).parent.parent


def alembic_config(url: str) -> Config:
    config = Config(str(BACKEND / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", url.replace("%", "%%"))
    config.attributes["configure_logger"] = False
    return config


@pytest.fixture(scope="session")
def postgres_schema() -> None:
    """Migrate the test database once per session (a no-op without TEST_DATABASE_URL). Sync,
    so alembic's own event loop doesn't clash with the test's."""
    if TEST_DATABASE_URL:
        command.upgrade(alembic_config(TEST_DATABASE_URL), "head")


@dataclass
class Repos:
    users: UserRepo
    conversations: ConversationRepo
    clock: FakeClock


@pytest.fixture(params=["fake", pytest.param("postgres", marks=needs_postgres)])
async def repos(request: pytest.FixtureRequest, postgres_schema: None) -> AsyncIterator[Repos]:
    clock = FakeClock()
    if request.param == "fake":
        db = FakeDb(clock=clock)
        yield Repos(FakeUserRepo(db), FakeConversationRepo(db), clock)
        return
    assert TEST_DATABASE_URL
    engine = create_async_engine(TEST_DATABASE_URL, poolclass=NullPool)
    async with engine.connect() as connection:
        transaction = await connection.begin()
        # Each repo transaction becomes a savepoint inside the outer one.
        sessions = async_sessionmaker(
            bind=connection, expire_on_commit=False, join_transaction_mode="create_savepoint"
        )
        yield Repos(PgUserRepo(sessions, clock), PgConversationRepo(sessions, clock), clock)
        await transaction.rollback()
    await engine.dispose()


async def make_user(repos: Repos, email: str = "oliver@example.ee") -> User:
    return await repos.users.create_user(email, "hash")


# --- Users ----------------------------------------------------------------------------------


async def test_create_and_find_user(repos: Repos) -> None:
    user = await make_user(repos)
    assert user.email == "oliver@example.ee"
    assert await repos.users.get_user_by_email("oliver@example.ee") == user
    assert await repos.users.get_user(user.id) == user
    assert await repos.users.get_user_by_email("keegi@example.ee") is None
    assert await repos.users.get_user(uuid.uuid4()) is None


async def test_duplicate_email(repos: Repos) -> None:
    await make_user(repos)
    with pytest.raises(DuplicateEmail):
        await make_user(repos)


async def test_update_password_hash(repos: Repos) -> None:
    user = await make_user(repos)
    await repos.users.update_password_hash(user.id, "new-hash")
    found = await repos.users.get_user(user.id)
    assert found is not None and found.password_hash == "new-hash"


# --- Sessions -------------------------------------------------------------------------------


async def test_session_lookup_and_delete(repos: Repos) -> None:
    user = await make_user(repos)
    await repos.users.create_session(b"token-1", user.id, timedelta(days=30))
    assert await repos.users.get_session_user(b"token-1") == user
    assert await repos.users.get_session_user(b"other") is None
    await repos.users.delete_session(b"token-1")
    assert await repos.users.get_session_user(b"token-1") is None
    await repos.users.delete_session(b"token-1")  # deleting twice is fine


async def test_expired_session_is_deleted_when_found(repos: Repos) -> None:
    user = await make_user(repos)
    start = repos.clock.now
    await repos.users.create_session(b"token-1", user.id, timedelta(days=30))
    repos.clock.advance(days=31)
    assert await repos.users.get_session_user(b"token-1") is None
    # Back before the expiry: still gone, because the expired row was deleted.
    repos.clock.set(start)
    assert await repos.users.get_session_user(b"token-1") is None


# --- Conversations --------------------------------------------------------------------------


async def test_list_newest_first_with_limit(repos: Repos) -> None:
    user = await make_user(repos)
    convs = repos.conversations
    first = await convs.create_conversation(user.id, "Esimene")
    second = await convs.create_conversation(user.id, "Teine")
    third = await convs.create_conversation(user.id, "Kolmas")

    listed = await convs.list_conversations(user.id, limit=10)
    assert [c.id for c in listed] == [third.id, second.id, first.id]
    assert [c.id for c in await convs.list_conversations(user.id, limit=2)] == [
        third.id,
        second.id,
    ]

    # A new turn and a rename both move a conversation to the top.
    await convs.append_turn(user.id, first.id, "Tere")
    assert (await convs.list_conversations(user.id, limit=10))[0].id == first.id
    renamed = await convs.rename_conversation(user.id, second.id, "Uus nimi")
    assert renamed is not None and renamed.title == "Uus nimi"
    assert renamed.updated_at > second.updated_at
    listed = await convs.list_conversations(user.id, limit=10)
    assert [(c.id, c.title) for c in listed][0] == (second.id, "Uus nimi")


async def test_search_title_and_content(repos: Repos) -> None:
    user = await make_user(repos)
    convs = repos.conversations
    by_title = await convs.create_conversation(user.id, "Boniteet ja kasvukoht")
    by_content = await convs.create_conversation(user.id, "Katastriüksus 21401:001:0123")
    await convs.append_turn(user.id, by_content.id, "Mis on eraldise BONITEET?")
    await convs.create_conversation(user.id, "Midagi muud")

    found = await convs.list_conversations(user.id, limit=10, query="boniteet")
    assert {c.id for c in found} == {by_title.id, by_content.id}
    assert await convs.list_conversations(user.id, limit=10, query="männik") == []
    assert len(await convs.list_conversations(user.id, limit=10, query="")) == 3


async def test_search_escapes_like_characters(repos: Repos) -> None:
    user = await make_user(repos)
    convs = repos.conversations
    percent = await convs.create_conversation(user.id, "Kuusik 100%")
    await convs.create_conversation(user.id, "Kuusik 1000")
    underscore = await convs.create_conversation(user.id, "kvartal_SJ286")
    await convs.create_conversation(user.id, "kvartal SJ286")
    backslash = await convs.create_conversation(user.id, "tee\\rada")
    await convs.create_conversation(user.id, "tee rada")

    async def search(query: str) -> list[uuid.UUID]:
        return [c.id for c in await convs.list_conversations(user.id, limit=10, query=query)]

    assert await search("100%") == [percent.id]
    assert await search("l_S") == [underscore.id]
    assert await search("e\\r") == [backslash.id]


async def test_other_users_conversations_look_missing(repos: Repos) -> None:
    owner = await make_user(repos)
    other = await make_user(repos, "teine@example.ee")
    convs = repos.conversations
    conv = await convs.create_conversation(owner.id, "Minu vestlus")
    await convs.append_turn(owner.id, conv.id, "Tere")
    await convs.finish_turn(owner.id, conv.id, 1, Answer(content="", error="Viga"))

    assert await convs.list_conversations(other.id, limit=10) == []
    assert await convs.list_conversations(other.id, limit=10, query="Minu") == []
    assert await convs.get_conversation(other.id, conv.id) is None
    assert await convs.rename_conversation(other.id, conv.id, "Võõras") is None
    assert await convs.append_turn(other.id, conv.id, "Tere") is None
    assert await convs.finish_turn(other.id, conv.id, 1, Answer(content="Võõras")) is False
    assert await convs.delete_last_turn(other.id, conv.id) is False
    assert await convs.delete_conversation(other.id, conv.id) is False
    await convs.delete_all_conversations(other.id)

    # Nothing changed for the owner.
    kept = await convs.get_conversation(owner.id, conv.id)
    assert kept is not None and kept.title == "Minu vestlus"
    assert [m.content for m in kept.messages] == ["Tere", ""]
    assert kept.messages[1].error == "Viga"


async def test_delete_one_and_all(repos: Repos) -> None:
    user = await make_user(repos)
    other = await make_user(repos, "teine@example.ee")
    convs = repos.conversations
    a = await convs.create_conversation(user.id, "A")
    b = await convs.create_conversation(user.id, "B")
    others = await convs.create_conversation(other.id, "C")
    await convs.append_turn(user.id, a.id, "kustutatav sisu")

    assert await convs.delete_conversation(user.id, a.id) is True
    assert await convs.get_conversation(user.id, a.id) is None
    assert await convs.delete_conversation(user.id, a.id) is False
    # Its messages went with it (cascade): the search no longer finds their content.
    assert await convs.list_conversations(user.id, limit=10, query="kustutatav") == []

    await convs.delete_all_conversations(user.id)
    assert await convs.list_conversations(user.id, limit=10) == []
    assert await convs.get_conversation(user.id, b.id) is None
    assert [c.id for c in await convs.list_conversations(other.id, limit=10)] == [others.id]


async def test_turn_positions_and_placeholder(repos: Repos) -> None:
    user = await make_user(repos)
    convs = repos.conversations
    conv = await convs.create_conversation(user.id, "Vestlus")
    assert await convs.append_turn(user.id, conv.id, "Esimene küsimus") == 1
    assert await convs.append_turn(user.id, conv.id, "Teine küsimus") == 3

    loaded = await convs.get_conversation(user.id, conv.id)
    assert loaded is not None
    assert [(m.position, m.role, m.content) for m in loaded.messages] == [
        (0, "user", "Esimene küsimus"),
        (1, "assistant", ""),
        (2, "user", "Teine küsimus"),
        (3, "assistant", ""),
    ]
    placeholder = loaded.messages[1]
    assert placeholder.error == PLACEHOLDER_ERROR
    assert placeholder.stopped is False
    assert placeholder.sources == [] and placeholder.map_events == []
    assert placeholder.stands_scope is None
    assert loaded.updated_at > conv.updated_at


async def test_finish_turn_updates_the_placeholder(repos: Repos) -> None:
    user = await make_user(repos)
    convs = repos.conversations
    conv = await convs.create_conversation(user.id, "Vestlus")
    position = await convs.append_turn(user.id, conv.id, "Millised eraldised seal on?")
    assert position is not None
    map_event = {
        "layer": "stands",
        "cadastral_id": "21401:001:0123",
        "geojson": {"type": "FeatureCollection", "features": []},
        "highlight": None,
    }
    sources = [{"source": "Metsaregister", "details": ["21401:001:0123"]}]
    answer = Answer(
        content="Seal on 3 eraldist.",
        sources=sources,
        stands_scope="ky:21401:001:0123",
        map_events=[map_event],
    )
    assert await convs.finish_turn(user.id, conv.id, position, answer) is True
    # Only an existing assistant placeholder can be finished.
    assert await convs.finish_turn(user.id, conv.id, 0, answer) is False
    assert await convs.finish_turn(user.id, conv.id, 9, answer) is False

    loaded = await convs.get_conversation(user.id, conv.id)
    assert loaded is not None
    saved = loaded.messages[position]
    assert (saved.content, saved.error, saved.stopped) == ("Seal on 3 eraldist.", None, False)
    assert saved.sources == sources
    assert saved.stands_scope == "ky:21401:001:0123"
    assert saved.map_events == [map_event]

    # Without map events (for building the model history): everything but the geometry.
    light = await convs.get_conversation(user.id, conv.id, map_events=False)
    assert light is not None
    assert light.messages[position].map_events == []
    assert light.messages[position].sources == sources
    assert light.messages[position].content == "Seal on 3 eraldist."


async def test_delete_last_turn_rules(repos: Repos) -> None:
    user = await make_user(repos)
    convs = repos.conversations
    conv = await convs.create_conversation(user.id, "Vestlus")

    with pytest.raises(LastTurnNotRetryable):  # no messages
        await convs.delete_last_turn(user.id, conv.id)

    ok = await convs.append_turn(user.id, conv.id, "Esimene")
    assert ok is not None
    await convs.finish_turn(user.id, conv.id, ok, Answer(content="Vastus"))
    with pytest.raises(LastTurnNotRetryable):  # no error
        await convs.delete_last_turn(user.id, conv.id)

    stopped = await convs.append_turn(user.id, conv.id, "Teine")
    assert stopped is not None
    await convs.finish_turn(user.id, conv.id, stopped, Answer(content="Poo", stopped=True))
    with pytest.raises(LastTurnNotRetryable):  # stopped by the user
        await convs.delete_last_turn(user.id, conv.id)

    failed = await convs.append_turn(user.id, conv.id, "Kolmas")
    assert failed is not None
    await convs.finish_turn(user.id, conv.id, failed, Answer(content="", error="Viga"))
    assert await convs.delete_last_turn(user.id, conv.id) is True
    loaded = await convs.get_conversation(user.id, conv.id)
    assert loaded is not None
    assert [m.content for m in loaded.messages] == ["Esimene", "Vastus", "Teine", "Poo"]

    # The retried question takes the freed positions again.
    assert await convs.append_turn(user.id, conv.id, "Kolmas") == failed

    # An unfinished placeholder (the server died mid-answer) can be retried too.
    assert await convs.delete_last_turn(user.id, conv.id) is True


# --- Map notes (spec 15) --------------------------------------------------------------------

NOTE_EVENT = {
    "layer": "parcel",
    "scope": "kinnistu:5765750",
    "cadastral_id": None,
    "geojson": {"type": "FeatureCollection", "features": []},
    "highlight": None,
    "outline": None,
}
NOTE_SOURCES = [
    {"source": "Maa- ja Ruumiamet, katastriregister", "details": ["muudetud 17.10.2026"]}
]
NOTE_TEXT = "Kaardil: kinnistu 5765750 (Surju metskond 4 · 1 katastriüksus)"


async def test_map_note_starts_a_new_conversation(repos: Repos) -> None:
    user = await make_user(repos)
    convs = repos.conversations
    conv = await convs.append_map_note(
        user.id, None, "kinnistu 5765750", NOTE_TEXT, [NOTE_EVENT], NOTE_SOURCES
    )
    assert conv is not None
    assert conv.title == "kinnistu 5765750"
    loaded = await convs.get_conversation(user.id, conv.id)
    assert loaded is not None
    [note] = loaded.messages
    assert (note.position, note.role, note.content) == (0, "map", NOTE_TEXT)
    assert (note.error, note.stopped, note.stands_scope) == (None, False, None)
    assert note.sources == NOTE_SOURCES
    assert note.map_events == [NOTE_EVENT]
    assert [c.id for c in await convs.list_conversations(user.id, 10)] == [conv.id]
    # Without map events: the note's text and sources, not its geometry.
    light = await convs.get_conversation(user.id, conv.id, map_events=False)
    assert light is not None and light.messages[0].map_events == []
    assert light.messages[0].content == NOTE_TEXT


async def test_map_note_appends_to_a_conversation_and_moves_updated_at(repos: Repos) -> None:
    user = await make_user(repos)
    convs = repos.conversations
    conv = await convs.create_conversation(user.id, "Vestlus")
    position = await convs.append_turn(user.id, conv.id, "Küsimus")
    assert position is not None
    await convs.finish_turn(user.id, conv.id, position, Answer(content="Vastus"))
    before = await convs.get_conversation(user.id, conv.id)
    assert before is not None

    appended = await convs.append_map_note(user.id, conv.id, "ignored", NOTE_TEXT, [NOTE_EVENT])
    assert appended is not None
    assert (appended.id, appended.title) == (conv.id, "Vestlus")
    assert appended.updated_at > before.updated_at

    loaded = await convs.get_conversation(user.id, conv.id)
    assert loaded is not None
    assert [(m.position, m.role) for m in loaded.messages] == [
        (0, "user"),
        (1, "assistant"),
        (2, "map"),
    ]
    assert loaded.messages[2].sources == []
    assert loaded.updated_at == appended.updated_at
    # A turn after the note takes the next positions.
    assert await convs.append_turn(user.id, conv.id, "Mis siin kasvab?") == 4


async def test_map_note_of_another_user_or_a_missing_conversation(repos: Repos) -> None:
    owner = await make_user(repos)
    other = await make_user(repos, "teine@example.ee")
    convs = repos.conversations
    conv = await convs.create_conversation(owner.id, "Vestlus")
    assert await convs.append_map_note(other.id, conv.id, "t", NOTE_TEXT, [NOTE_EVENT]) is None
    assert await convs.append_map_note(owner.id, uuid.uuid4(), "t", NOTE_TEXT, []) is None
    loaded = await convs.get_conversation(owner.id, conv.id)
    assert loaded is not None and loaded.messages == []
    assert loaded.updated_at == conv.updated_at


async def test_one_messages_map_events(repos: Repos) -> None:
    owner = await make_user(repos)
    other = await make_user(repos, "teine@example.ee")
    convs = repos.conversations
    conv = await convs.create_conversation(owner.id, "Vestlus")
    await convs.append_turn(owner.id, conv.id, "Küsimus")
    await convs.append_map_note(owner.id, conv.id, "t", NOTE_TEXT, [NOTE_EVENT])
    assert await convs.get_message_map_events(owner.id, conv.id, 2) == [NOTE_EVENT]
    assert await convs.get_message_map_events(owner.id, conv.id, 0) == []
    assert await convs.get_message_map_events(owner.id, conv.id, 9) is None
    assert await convs.get_message_map_events(other.id, conv.id, 2) is None
    assert await convs.get_message_map_events(owner.id, uuid.uuid4(), 2) is None


async def test_map_note_text_is_searchable(repos: Repos) -> None:
    user = await make_user(repos)
    convs = repos.conversations
    conv = await convs.create_conversation(user.id, "Vestlus")
    await convs.append_map_note(user.id, conv.id, "t", NOTE_TEXT, [NOTE_EVENT])
    assert [c.id for c in await convs.list_conversations(user.id, 10, "surju metskond")] == [
        conv.id
    ]


async def test_delete_last_turn_never_deletes_a_map_note(repos: Repos) -> None:
    user = await make_user(repos)
    convs = repos.conversations
    conv = await convs.create_conversation(user.id, "Vestlus")
    failed = await convs.append_turn(user.id, conv.id, "Küsimus")
    assert failed is not None
    await convs.finish_turn(user.id, conv.id, failed, Answer(content="", error="Viga"))
    await convs.append_map_note(user.id, conv.id, "t", NOTE_TEXT, [NOTE_EVENT])
    with pytest.raises(LastTurnNotRetryable):  # the failed answer is no longer the last
        await convs.delete_last_turn(user.id, conv.id)
    loaded = await convs.get_conversation(user.id, conv.id)
    assert loaded is not None and [m.role for m in loaded.messages] == ["user", "assistant", "map"]


# --- Measurements (spec 11) -----------------------------------------------------------------


def measurements(scope: str = "ky:21401:001:0123") -> dict:
    """A stored set with many-digit coordinates, to check they come back exactly."""
    return {
        "version": 1,
        "scope": scope,
        "lines": [{"from": [24.123456789012345, 58.06], "to": [24.52, 58.987654321098765]}],
        "areas": [
            {"points": [[24.51, 58.06], [24.52, 58.06], [24.52, 58.07]]},
            {
                "drawn": [[24.51, 58.06], [24.515, 58.065]],
                "border": {
                    "name": "eraldis 14",
                    "ring": [
                        [2728551.2345678901, 7962913.4],
                        [2728600.1, 7962913.4],
                        [2728600.1, 7963000.25],
                        [2728551.2345678901, 7962913.4],
                    ],
                    "direction": "forward",
                    "start": {"key": "stand:21401:001:0123/14#0.0", "edge": 0, "fraction": 0.42},
                    "end": {"key": "stand:21401:001:0123/14#0.0", "edge": 2, "fraction": 0.07},
                },
            },
        ],
    }


async def test_measurements_set_overwrite_and_clear(repos: Repos) -> None:
    user = await make_user(repos)
    convs = repos.conversations
    conv = await convs.create_conversation(user.id, "Vestlus")
    loaded = await convs.get_conversation(user.id, conv.id)
    assert loaded is not None and loaded.measurements is None

    assert await convs.set_measurements(user.id, conv.id, measurements()) is True
    loaded = await convs.get_conversation(user.id, conv.id)
    assert loaded is not None
    # Equal, floats included: JSON and JSONB keep the shortest round-trip form.
    assert loaded.measurements == measurements()
    assert loaded.measurements["lines"][0]["from"][0] == 24.123456789012345
    ring = loaded.measurements["areas"][1]["border"]["ring"]
    assert ring[0][0] == 2728551.2345678901
    # Loaded without the map events too.
    light = await convs.get_conversation(user.id, conv.id, map_events=False)
    assert light is not None and light.measurements == measurements()

    assert await convs.set_measurements(user.id, conv.id, measurements("kinnistu:641740"))
    loaded = await convs.get_conversation(user.id, conv.id)
    assert loaded is not None and loaded.measurements == measurements("kinnistu:641740")

    assert await convs.set_measurements(user.id, conv.id, None) is True
    loaded = await convs.get_conversation(user.id, conv.id)
    assert loaded is not None and loaded.measurements is None


async def test_measurements_keep_updated_at_and_the_list_order(repos: Repos) -> None:
    user = await make_user(repos)
    convs = repos.conversations
    first = await convs.create_conversation(user.id, "Esimene")
    second = await convs.create_conversation(user.id, "Teine")

    assert await convs.set_measurements(user.id, first.id, measurements())
    loaded = await convs.get_conversation(user.id, first.id)
    assert loaded is not None and loaded.updated_at == first.updated_at
    listed = await convs.list_conversations(user.id, limit=10)
    assert [c.id for c in listed] == [second.id, first.id]
    # List and search results are summaries: they don't carry the measurements.
    found = await convs.list_conversations(user.id, limit=10, query="Esimene")
    assert [c.id for c in found] == [first.id]
    assert all(not hasattr(c, "measurements") for c in [*listed, *found])


async def test_measurements_of_other_users_or_missing_conversations(repos: Repos) -> None:
    owner = await make_user(repos)
    other = await make_user(repos, "teine@example.ee")
    convs = repos.conversations
    conv = await convs.create_conversation(owner.id, "Minu vestlus")
    assert await convs.set_measurements(owner.id, conv.id, measurements())

    assert await convs.set_measurements(other.id, conv.id, None) is False
    assert await convs.set_measurements(owner.id, uuid.uuid4(), measurements()) is False
    kept = await convs.get_conversation(owner.id, conv.id)
    assert kept is not None and kept.measurements == measurements()


# --- Migrations (Postgres only) -------------------------------------------------------------


@needs_postgres
def test_migrations_upgrade_downgrade_upgrade(postgres_schema: None) -> None:
    assert TEST_DATABASE_URL
    config = alembic_config(TEST_DATABASE_URL)
    command.upgrade(config, "head")
    command.downgrade(config, "base")
    command.upgrade(config, "head")


async def run_sql(statements: list[tuple[str, dict]]) -> list[tuple]:
    """Run raw SQL in one committed transaction; the rows of the last statement."""
    assert TEST_DATABASE_URL
    engine = create_async_engine(TEST_DATABASE_URL, poolclass=NullPool)
    rows: list[tuple] = []
    try:
        async with engine.begin() as connection:
            for sql, params in statements:
                result = await connection.execute(text(sql), params)
                rows = [tuple(r) for r in result] if result.returns_rows else []
    finally:
        await engine.dispose()
    return rows


@needs_postgres
def test_migration_turns_stands_parcel_into_a_unit_scope(postgres_schema: None) -> None:
    """Spec 07: ``stands_parcel`` X becomes ``stands_scope`` ky:X, and back on downgrade
    (a property scope has no cadastral number to go back to)."""
    assert TEST_DATABASE_URL
    config = alembic_config(TEST_DATABASE_URL)
    user_id, conv_id = uuid.uuid4(), uuid.uuid4()
    ids = {"user": user_id, "conv": conv_id}
    select = "SELECT {column} FROM messages WHERE conversation_id = :conv ORDER BY position"
    command.downgrade(config, "d84437fc722c")
    try:
        insert = (
            "INSERT INTO messages (conversation_id, position, role, content, stands_parcel) "
            "VALUES (:conv, 0, 'user', 'K', NULL), (:conv, 1, 'assistant', 'V', '21401:001:0123')"
        )
        asyncio.run(
            run_sql(
                [
                    (
                        "INSERT INTO users (id, email, password_hash) VALUES (:user, :email, 'h')",
                        {"user": user_id, "email": f"{user_id}@example.ee"},
                    ),
                    (
                        "INSERT INTO conversations (id, user_id, title) VALUES (:conv, :user, 'T')",
                        ids,
                    ),
                    (insert, ids),
                ]
            )
        )
        command.upgrade(config, "head")
        rows = asyncio.run(run_sql([(select.format(column="stands_scope"), ids)]))
        assert rows == [(None,), ("ky:21401:001:0123",)]

        asyncio.run(
            run_sql(
                [
                    (
                        "UPDATE messages SET stands_scope = 'kinnistu:641740' "
                        "WHERE conversation_id = :conv AND position = 1",
                        ids,
                    ),
                    (
                        "INSERT INTO messages (conversation_id, position, role, content, "
                        "stands_scope) VALUES (:conv, 3, 'assistant', 'V', 'ky:20301:002:0962')",
                        ids,
                    ),
                ]
            )
        )
        command.downgrade(config, "d84437fc722c")
        rows = asyncio.run(run_sql([(select.format(column="stands_parcel"), ids)]))
        assert rows == [(None,), (None,), ("20301:002:0962",)]
    finally:
        command.upgrade(config, "head")
        asyncio.run(run_sql([("DELETE FROM users WHERE id = :user", ids)]))


@needs_postgres
def test_migration_deletes_map_notes_on_downgrade(postgres_schema: None) -> None:
    """Spec 15: role 'map' is allowed after the upgrade; a downgrade deletes the map notes
    (the old check would refuse them) and keeps the rest."""
    assert TEST_DATABASE_URL
    config = alembic_config(TEST_DATABASE_URL)
    user_id, conv_id = uuid.uuid4(), uuid.uuid4()
    ids = {"user": user_id, "conv": conv_id}
    try:
        asyncio.run(
            run_sql(
                [
                    (
                        "INSERT INTO users (id, email, password_hash) VALUES (:user, :email, 'h')",
                        {"user": user_id, "email": f"{user_id}@example.ee"},
                    ),
                    (
                        "INSERT INTO conversations (id, user_id, title) VALUES (:conv, :user, 'T')",
                        ids,
                    ),
                    (
                        "INSERT INTO messages (conversation_id, position, role, content) VALUES "
                        "(:conv, 0, 'user', 'K'), (:conv, 1, 'assistant', 'V'), "
                        "(:conv, 2, 'map', 'Kaardil: …')",
                        ids,
                    ),
                ]
            )
        )
        command.downgrade(config, "-1")
        rows = asyncio.run(
            run_sql(
                [
                    (
                        "SELECT role FROM messages WHERE conversation_id = :conv ORDER BY position",
                        ids,
                    )
                ]
            )
        )
        assert rows == [("user",), ("assistant",)]
    finally:
        command.upgrade(config, "head")
        asyncio.run(run_sql([("DELETE FROM users WHERE id = :user", ids)]))
