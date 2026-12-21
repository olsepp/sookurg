"""``POST /api/conversations/open-map``: an opening on the map kept in a saved chat as a map
note (spec 15 T4), and how the note shows when the chat is opened again (T5)."""

import uuid

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api.deps import get_tool_deps
from app.db.repo import StoredMessage
from app.main import app
from app.tools.base import ToolDeps
from tests.conftest import load_codes, log_in, make_wfs
from tests.fakes import FakeDb

URL = "/api/conversations/open-map"
STATE = "21401:001:0123"  # Surju metskond 4, property 5765750 (one saved unit)
KONNU = "20301:002:0962"  # property 641740, 3 units
NO_PROPERTY = "35402:003:0543"
CADASTRE = {"source": "Maa- ja Ruumiamet, katastriregister", "detail": "muudetud 17.10.2026"}


def open_map(api: TestClient, conversation_id: object, kind: str, cadastral_id: str, **kw):
    body = {
        "conversation_id": None if conversation_id is None else str(conversation_id),
        "kind": kind,
        "cadastral_id": cadastral_id,
    }
    return api.post(URL, json=body, **kw)


def test_a_new_chat_from_an_opening(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    response = open_map(api, None, "property", KONNU)
    assert response.status_code == 200
    body = response.json()
    assert body["conversation"]["title"] == "kinnistu 641740 (Kõnnu · 3 katastriüksust)"
    assert body["title"] == "Kaardil: kinnistu 641740 (Kõnnu · 3 katastriüksust)"
    assert [(e["layer"], e["scope"]) for e in body["events"]] == [
        ("parcel", "kinnistu:641740"),
        ("property", "kinnistu:641740"),
    ]
    assert body["citations"] == [{**CADASTRE, "detail": "muudetud 03.11.2026"}]

    conversation_id = uuid.UUID(body["conversation"]["id"])
    stored = fake_db.conversations[conversation_id]
    assert stored.user_id == user.id
    [note] = stored.messages
    assert (note.role, note.content) == (
        "map",
        "Kaardil: kinnistu 641740 (Kõnnu · 3 katastriüksust)",
    )
    assert note.map_events == body["events"]
    assert note.sources == [
        {"source": "Maa- ja Ruumiamet, katastriregister", "details": ["muudetud 03.11.2026"]}
    ]


def test_an_opening_in_an_existing_chat(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(
        user.id,
        "Vestlus",
        [StoredMessage(0, "user", "Tere"), StoredMessage(1, "assistant", "Tere!")],
    )
    response = open_map(api, conv.id, "unit", STATE)
    assert response.status_code == 200
    body = response.json()
    assert body["conversation"] == {"id": str(conv.id), "title": "Vestlus"}
    assert body["title"] == "Kaardil: katastriüksus 21401:001:0123 (Surju metskond 4)"
    assert body["citations"] == [CADASTRE]
    assert [m.role for m in fake_db.messages(conv.id)] == ["user", "assistant", "map"]
    assert fake_db.conversations[conv.id].summary.updated_at > conv.updated_at


def test_reopened_chat_shows_the_note_and_its_map(api: TestClient, fake_db: FakeDb) -> None:
    log_in(api, fake_db)
    created = open_map(api, None, "unit", STATE).json()
    conversation_id = created["conversation"]["id"]

    body = api.get(f"/api/conversations/{conversation_id}").json()
    assert body["title"] == "katastriüksus 21401:001:0123 (Surju metskond 4)"
    assert body["messages"] == [
        {
            "role": "map",
            "content": "Kaardil: katastriüksus 21401:001:0123 (Surju metskond 4)",
            "error": None,
            "stopped": False,
            "sources": [
                {
                    "source": "Maa- ja Ruumiamet, katastriregister",
                    "details": ["muudetud 17.10.2026"],
                }
            ],
            "stands_scope": None,
        }
    ]
    assert body["map_events"] == created["events"]


def test_measurements_are_kept_for_a_notes_scope(api: TestClient, fake_db: FakeDb) -> None:
    log_in(api, fake_db)
    conversation_id = open_map(api, None, "property", KONNU).json()["conversation"]["id"]
    measured = {
        "version": 3,
        "scope": "kinnistu:641740",
        "lines": [{"points": [[25.66, 57.99], [25.661, 57.995]]}],
        "areas": [],
        "notes": [],
    }
    assert (
        api.put(f"/api/conversations/{conversation_id}/measurements", json=measured).status_code
        == 204
    )
    assert api.get(f"/api/conversations/{conversation_id}").json()["measurements"]["scope"] == (
        "kinnistu:641740"
    )


def test_open_map_is_searchable(api: TestClient, fake_db: FakeDb) -> None:
    log_in(api, fake_db)
    open_map(api, None, "unit", STATE)
    found = api.get("/api/conversations", params={"q": "surju"}).json()
    assert len(found) == 1


def test_logged_out_is_401(api: TestClient) -> None:
    response = open_map(api, None, "unit", STATE)
    assert (response.status_code, response.json()) == (401, {"detail": "Palun logi sisse."})


def test_foreign_origin_is_403(api: TestClient, fake_db: FakeDb) -> None:
    log_in(api, fake_db)
    response = open_map(api, None, "unit", STATE, headers={"Origin": "http://evil.example"})
    assert response.status_code == 403
    assert fake_db.conversations == {}


def test_another_users_chat_is_404(api: TestClient, fake_db: FakeDb) -> None:
    log_in(api, fake_db)
    other = fake_db.add_user("teine@example.ee")
    theirs = fake_db.add_conversation(other.id)
    for conversation_id in (theirs.id, uuid.uuid4()):
        response = open_map(api, conversation_id, "unit", STATE)
        assert (response.status_code, response.json()) == (404, {"detail": "Vestlust ei leitud."})
    assert fake_db.messages(theirs.id) == []


@pytest.mark.parametrize(
    "body",
    [
        {"kind": "unit", "cadastral_id": STATE},  # conversation_id missing
        {"conversation_id": None, "cadastral_id": STATE},  # kind missing
        {"conversation_id": None, "kind": "unit"},
        {"conversation_id": None, "kind": "stand", "cadastral_id": STATE},
        {"conversation_id": "not-a-uuid", "kind": "unit", "cadastral_id": STATE},
        {"conversation_id": None, "kind": "unit", "cadastral_id": STATE, "extra": 1},
        {"conversation_id": None, "kind": "unit", "cadastral_id": 21401},
    ],
)
def test_bad_body_is_422(api: TestClient, fake_db: FakeDb, body: dict) -> None:
    log_in(api, fake_db)
    assert api.post(URL, json=body).status_code == 422
    assert fake_db.conversations == {}


@pytest.mark.parametrize(
    ("kind", "cadastral_id", "status", "detail"),
    [
        ("unit", "21401-001-0123", 422, "Vigane katastritunnus."),
        ("unit", "21401:001:9999", 404, "Katastriüksust ei leitud."),
        ("property", NO_PROPERTY, 404, "Katastriüksusel pole kinnistut."),
    ],
)
def test_opening_errors_pass_through_and_store_nothing(
    api: TestClient, fake_db: FakeDb, kind: str, cadastral_id: str, status: int, detail: str
) -> None:
    log_in(api, fake_db)
    response = open_map(api, None, kind, cadastral_id)
    assert (response.status_code, response.json()) == (status, {"detail": detail})
    assert fake_db.conversations == {}


def test_cadastre_down_is_503_and_stores_nothing(
    api: TestClient, fake_db: FakeDb, settings
) -> None:
    log_in(api, fake_db)
    wfs, _ = make_wfs(lambda request: httpx.Response(503))
    app.dependency_overrides[get_tool_deps] = lambda: ToolDeps(
        wfs=wfs, settings=settings, codes=load_codes()
    )
    response = open_map(api, None, "unit", STATE)
    assert response.status_code == 503
    assert fake_db.conversations == {}


def test_database_down_is_503(api: TestClient, fake_db: FakeDb) -> None:
    log_in(api, fake_db)
    fake_db.down = True
    response = open_map(api, None, "unit", STATE)
    assert (response.status_code, response.json()) == (
        503,
        {"detail": "Andmebaas pole kättesaadav."},
    )


def test_a_turn_after_a_note_sends_the_context_and_stores_the_plain_message(
    api: TestClient, fake_db: FakeDb, fake_client
) -> None:
    log_in(api, fake_db)
    conversation_id = open_map(api, None, "unit", STATE).json()["conversation"]["id"]
    body = {"conversation_id": conversation_id, "message": "Mis puuliigid siin kasvavad?"}
    response = api.post("/api/chat", json=body)
    assert response.status_code == 200
    assert fake_client.messages.calls[0]["messages"] == [
        {
            "role": "user",
            "content": "(Kasutaja avas kaardil katastriüksuse 21401:001:0123.)\n"
            "Mis puuliigid siin kasvavad?",
        }
    ]
    stored = fake_db.messages(uuid.UUID(conversation_id))
    assert [(m.position, m.role) for m in stored] == [(0, "map"), (1, "user"), (2, "assistant")]
    assert stored[1].content == "Mis puuliigid siin kasvavad?"
    # Reopened: the note's map is still the chat's map (the answer had no map events).
    reopened = api.get(f"/api/conversations/{conversation_id}").json()
    assert [m["role"] for m in reopened["messages"]] == ["map", "user", "assistant"]
    assert [e["scope"] for e in reopened["map_events"]] == [f"ky:{STATE}"]
