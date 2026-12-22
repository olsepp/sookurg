"""POST /api/chat in saved mode, and the request shapes (spec 06 §7)."""

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from types import SimpleNamespace

import anyio
import pytest
from fastapi.testclient import TestClient

from app.agent.chat import MSG_NO_API_KEY
from app.agent.events import ConversationEvent, TextEvent
from app.api.deps import get_anthropic_client, get_tool_deps
from app.config import Settings
from app.db.repo import DatabaseUnavailable, StoredMessage
from app.history.turn import prepare_saved_turn, wait_for_pending_saves
from app.main import app
from tests.conftest import FakeClient, log_in, text, tool_call
from tests.fakes import FakeConversationRepo, FakeDb

QUESTION = "Räägi katastriüksusest 21401:001:0123"


def events_of(response) -> list[tuple[str, dict]]:
    """The SSE stream as (event, data) pairs."""
    pairs = []
    for block in response.text.strip().split("\n\n"):
        name, data = block.split("\n", 1)
        pairs.append((name.removeprefix("event: "), json.loads(data.removeprefix("data: "))))
    return pairs


def send(api: TestClient, message: str = QUESTION, conversation_id: object = None, **kwargs):
    body = {"conversation_id": conversation_id, "message": message}
    return api.post("/api/chat", json=body, **kwargs)


# --- Request shapes -------------------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"messages": [{"role": "user", "content": "Tere"}], "message": "Tere"},
        {"messages": [{"role": "user", "content": "Tere"}], "conversation_id": None},
        {"message": "Tere"},  # conversation_id must be given, even as null
        {"conversation_id": None},
        {"conversation_id": None, "message": "   "},
        {"conversation_id": None, "message": "x" * 4001},
        {"conversation_id": "not-a-uuid", "message": "Tere"},
        {"messages": []},
        {"messages": None},
    ],
)
def test_invalid_shapes_are_422(api: TestClient, fake_db: FakeDb, body: dict) -> None:
    log_in(api, fake_db)
    assert api.post("/api/chat", json=body).status_code == 422
    assert fake_db.conversations == {}


def test_logged_in_user_with_the_anonymous_shape_stores_nothing(
    api: TestClient, fake_db: FakeDb
) -> None:
    log_in(api, fake_db)
    response = api.post("/api/chat", json={"messages": [{"role": "user", "content": "Tere"}]})
    assert response.status_code == 200
    assert events_of(response)[0] == ("text", {"delta": "Tere"})
    assert fake_db.conversations == {}


def test_anonymous_shape_with_the_database_down_is_503(api: TestClient, fake_db: FakeDb) -> None:
    log_in(api, fake_db)  # the session must be checked, so it needs the database
    fake_db.down = True
    response = api.post("/api/chat", json={"messages": [{"role": "user", "content": "Tere"}]})
    assert response.status_code == 503


def test_anonymous_shape_without_a_session_is_401(
    api: TestClient, fake_db: FakeDb, fake_client: FakeClient
) -> None:
    response = api.post("/api/chat", json={"messages": [{"role": "user", "content": "Tere"}]})
    assert (response.status_code, response.json()) == (401, {"detail": "Palun logi sisse."})
    assert fake_client.messages.calls == []


def test_anonymous_shape_from_a_foreign_origin_is_403(api: TestClient, fake_db: FakeDb) -> None:
    log_in(api, fake_db)
    response = api.post(
        "/api/chat",
        json={"messages": [{"role": "user", "content": "Tere"}]},
        headers={"Origin": "https://evil.example"},
    )
    assert response.status_code == 403


# --- Errors before streaming ----------------------------------------------------------------


def test_saved_shape_without_a_session_is_401(api: TestClient, fake_db: FakeDb) -> None:
    response = send(api)
    assert (response.status_code, response.json()) == (401, {"detail": "Palun logi sisse."})
    assert fake_db.conversations == {}


def test_another_users_conversation_is_404(api: TestClient, fake_db: FakeDb) -> None:
    conv = fake_db.add_conversation(fake_db.add_user("teine@example.ee").id)
    log_in(api, fake_db)
    response = send(api, conversation_id=str(conv.id))
    assert (response.status_code, response.json()) == (404, {"detail": "Vestlust ei leitud."})
    assert fake_db.messages(conv.id) == []


def test_concurrent_send_is_409(api: TestClient, fake_db: FakeDb, fake_client) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id)
    fake_db.conflict_next_append = True
    response = send(api, conversation_id=str(conv.id))
    assert response.status_code == 409
    assert response.json() == {"detail": "Selles vestluses on vastus juba pooleli."}
    assert fake_client.messages.calls == []


def test_database_down_is_503(api: TestClient, fake_db: FakeDb) -> None:
    log_in(api, fake_db)
    fake_db.down = True
    response = send(api)
    assert (response.status_code, response.json()) == (
        503,
        {"detail": "Andmebaas pole kättesaadav."},
    )


def test_foreign_origin_is_403(api: TestClient, fake_db: FakeDb) -> None:
    log_in(api, fake_db)
    assert send(api, headers={"Origin": "http://evil.example"}).status_code == 403
    assert fake_db.conversations == {}


# --- A saved turn ---------------------------------------------------------------------------


def test_new_conversation_streams_its_id_first_and_stores_the_turn(
    api: TestClient, fake_db: FakeDb
) -> None:
    user = log_in(api, fake_db)
    response = send(api, message="  Räägi   katastriüksusest 21401:001:0123  ")
    assert response.status_code == 200
    events = events_of(response)

    [conv] = fake_db.conversations.values()
    assert conv.user_id == user.id
    assert conv.summary.title == QUESTION  # whitespace collapsed
    assert events[0] == ("conversation", {"id": str(conv.summary.id), "title": QUESTION})
    assert events[1:] == [
        ("text", {"delta": "Tere"}),
        ("text", {"delta": ", metsaomanik!"}),
        ("done", {}),
    ]
    [question, answer] = conv.messages
    assert (question.position, question.role) == (0, "user")
    assert question.content == "  Räägi   katastriüksusest 21401:001:0123  "
    assert answer == StoredMessage(1, "assistant", "Tere, metsaomanik!")


def test_existing_conversation_continues_with_the_stored_history(
    api: TestClient, fake_db: FakeDb, fake_client: FakeClient
) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(
        user.id,
        "Katastriüksus",
        [
            StoredMessage(0, "user", QUESTION),
            StoredMessage(1, "assistant", "Pindala on 634,88 ha."),
            StoredMessage(2, "user", "Millised eraldised?"),
            StoredMessage(3, "assistant", "", error="Keelemudeli teenus andis vea."),
            StoredMessage(4, "user", "Ja veel?"),
            StoredMessage(5, "assistant", "Osaline", stopped=True),
        ],
    )
    response = send(api, message="Mis on eraldise SJ286-14 koosseis?", conversation_id=str(conv.id))
    assert events_of(response)[0] == (
        "conversation",
        {"id": str(conv.id), "title": "Katastriüksus"},
    )
    # The model got the stored text history: the failed (empty) answer's pair is skipped.
    assert fake_client.messages.calls[0]["messages"] == [
        {"role": "user", "content": QUESTION},
        {"role": "assistant", "content": "Pindala on 634,88 ha."},
        {"role": "user", "content": "Ja veel?"},
        {"role": "assistant", "content": "Osaline"},
        {"role": "user", "content": "Mis on eraldise SJ286-14 koosseis?"},
    ]
    stored = fake_db.messages(conv.id)
    assert [(m.position, m.role) for m in stored[6:]] == [(6, "user"), (7, "assistant")]
    assert stored[7].content == "Tere, metsaomanik!"


def test_stored_answer_holds_sources_stands_scope_and_map_events(
    api: TestClient, fake_db: FakeDb, fake_client: FakeClient, deps
) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    log_in(api, fake_db)
    fake_client.script(
        tool_call(
            ("tu_1", "get_cadastral_unit", {"cadastral_id": "21401:001:0123"}),
            ("tu_2", "list_forest_stands", {"cadastral_id": "21401:001:0123"}),
        ),
        text("Seal on ", "eraldised."),
    )
    events = events_of(send(api, message="Millised eraldised seal on?"))
    [conv] = fake_db.conversations.values()
    answer = conv.messages[1]

    assert answer.content == "Seal on eraldised."
    assert answer.error is None and answer.stopped is False
    assert answer.stands_scope == "ky:21401:001:0123"
    # The map events exactly as streamed, in order.
    streamed_maps = [data for name, data in events if name == "map"]
    assert [e["layer"] for e in streamed_maps] == ["parcel", "parcel", "stands"]
    assert answer.map_events == streamed_maps
    # The sources grouped by register, like the frontend's addSource.
    streamed_sources = [data for name, data in events if name == "source"]
    expected: list[dict] = []
    for s in streamed_sources:
        group = next((g for g in expected if g["source"] == s["source"]), None)
        if group is None:
            expected.append(
                {"source": s["source"], "details": [s["detail"]] if s["detail"] else []}
            )
        elif s["detail"] and s["detail"] not in group["details"]:
            group["details"].append(s["detail"])
    # Cadastre, EELIS (the unit's protection, no detail) and the forest register.
    assert answer.sources == expected and len(expected) == 3


def test_error_answer_is_stored_with_its_error(api: TestClient, fake_db: FakeDb) -> None:
    app.dependency_overrides[get_anthropic_client] = lambda: None
    log_in(api, fake_db)
    events = events_of(send(api))
    assert events[1] == ("error", {"message": MSG_NO_API_KEY})
    [conv] = fake_db.conversations.values()
    assert conv.messages[1] == StoredMessage(1, "assistant", "", error=MSG_NO_API_KEY)


def test_save_failure_is_reported_in_the_stream(
    api: TestClient, fake_db: FakeDb, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def broken(*args: object) -> bool:
        raise DatabaseUnavailable()

    monkeypatch.setattr(FakeConversationRepo, "finish_turn", broken)
    log_in(api, fake_db)
    events = events_of(send(api))
    assert events[-2:] == [
        ("error", {"message": "Vastust ei õnnestunud salvestada."}),
        ("done", {}),
    ]


def test_chat_request_log_has_saved_and_conversation_id(
    api: TestClient, fake_db: FakeDb, app_logs: Callable[[str], list[dict]]
) -> None:
    log_in(api, fake_db)
    send(api)
    api.post("/api/chat", json={"messages": [{"role": "user", "content": "Tere"}]})
    [conv] = fake_db.conversations.values()
    assert app_logs("chat_request") == [
        {"saved": True, "conversation_id": str(conv.summary.id), "message_count": 1},
        {"saved": False, "conversation_id": None, "message_count": 1},
    ]


# --- Stop / disconnect ----------------------------------------------------------------------


class HangingClient:
    """Streams two chunks, then waits forever, like a long answer the user stops."""

    def __init__(self) -> None:
        self.messages = SimpleNamespace(stream=self._stream)

    def _stream(self, **kwargs: object) -> HangingClient:
        return self

    async def __aenter__(self) -> HangingClient:
        self.text_stream = self._text()
        return self

    async def __aexit__(self, *exc: object) -> None:
        return None

    async def _text(self) -> AsyncIterator[str]:
        yield "Osaline "
        yield "vastus"
        await asyncio.Event().wait()


async def test_cancelled_stream_is_stored_as_stopped_with_the_partial_text(
    settings: Settings, deps
) -> None:
    db = FakeDb()
    conversations = FakeConversationRepo(db)
    user = db.add_user()
    turn = await prepare_saved_turn(user, None, "Pikk küsimus", conversations, settings)
    received: list = []
    two_chunks = asyncio.Event()

    async def consume() -> None:
        async for event in turn.events(HangingClient(), settings, deps):  # type: ignore[arg-type]
            received.append(event)
            if sum(isinstance(e, TextEvent) for e in received) == 2:
                two_chunks.set()

    # Starlette cancels the response like this when the client disconnects: a cancel scope,
    # in which every later await is cancelled again.
    async with anyio.create_task_group() as group:
        group.start_soon(consume)
        await two_chunks.wait()
        group.cancel_scope.cancel()
    await wait_for_pending_saves()

    assert isinstance(received[0], ConversationEvent)
    [_, answer] = db.messages(turn.conversation.id)
    assert answer == StoredMessage(1, "assistant", "Osaline vastus", stopped=True)
