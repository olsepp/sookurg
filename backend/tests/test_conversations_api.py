"""The /api/conversations endpoints, over the in-memory repositories (spec 06 §6)."""

import uuid
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.db.repo import PLACEHOLDER_ERROR, StoredMessage
from tests.conftest import log_in
from tests.fakes import FakeDb

NOT_FOUND = {"detail": "Vestlust ei leitud."}


def stands_event(parcel: str = "21401:001:0123") -> dict:
    return {
        "layer": "stands",
        "cadastral_id": parcel,
        "geojson": {"type": "FeatureCollection", "features": []},
        "highlight": None,
    }


def parcel_event(parcel: str = "21401:001:0123") -> dict:
    return {**stands_event(parcel), "layer": "parcel"}


def saved_turns() -> list[StoredMessage]:
    sources = [{"source": "Keskkonnaagentuur, metsaregister", "details": ["2012–2022"]}]
    return [
        StoredMessage(0, "user", "Räägi katastriüksusest 21401:001:0123"),
        StoredMessage(1, "assistant", "Pindala on 634,88 ha.", map_events=[parcel_event()]),
        StoredMessage(2, "user", "Millised eraldised seal on?"),
        StoredMessage(
            3,
            "assistant",
            "| Eraldis | Boniteet |",
            sources=sources,
            stands_scope="ky:21401:001:0123",
            map_events=[stands_event()],
        ),
        StoredMessage(4, "user", "Ja veel?"),
        StoredMessage(5, "assistant", "Poo", stopped=True),
    ]


# --- List and search ------------------------------------------------------------------------


def test_list_is_newest_first(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    old = fake_db.add_conversation(user.id, "Vana")
    new = fake_db.add_conversation(user.id, "Uus")
    response = api.get("/api/conversations")
    assert response.status_code == 200
    body = response.json()
    assert [c["id"] for c in body] == [str(new.id), str(old.id)]
    assert set(body[0]) == {"id", "title", "created_at", "updated_at"}


def test_list_respects_the_limit(
    api: TestClient, fake_db: FakeDb, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = log_in(api, fake_db)
    for i in range(3):
        fake_db.add_conversation(user.id, f"Vestlus {i}")
    monkeypatch.setattr(get_settings(), "conversation_list_limit", 2)
    assert [c["title"] for c in api.get("/api/conversations").json()] == [
        "Vestlus 2",
        "Vestlus 1",
    ]


def test_search_title_and_content(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    by_content = fake_db.add_conversation(user.id, "Katastriüksus", saved_turns())
    by_title = fake_db.add_conversation(user.id, "Boniteedi küsimus")
    fake_db.add_conversation(user.id, "Midagi muud")

    found = api.get("/api/conversations", params={"q": "  BONITE "}).json()
    assert {c["id"] for c in found} == {str(by_content.id), str(by_title.id)}
    assert len(api.get("/api/conversations", params={"q": "   "}).json()) == 3


def test_search_query_is_at_most_200_chars(api: TestClient, fake_db: FakeDb) -> None:
    log_in(api, fake_db)
    assert api.get("/api/conversations", params={"q": "x" * 200}).status_code == 200
    response = api.get("/api/conversations", params={"q": "x" * 201})
    assert response.status_code == 422
    assert response.json() == {"detail": "Otsingusõna võib olla kuni 200 märki pikk."}


# --- Open -----------------------------------------------------------------------------------


def test_open_returns_messages_and_the_final_map(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id, "Katastriüksus", saved_turns())
    response = api.get(f"/api/conversations/{conv.id}")
    assert response.status_code == 200
    body = response.json()
    assert (body["id"], body["title"]) == (str(conv.id), "Katastriüksus")
    assert body["messages"][3] == {
        "role": "assistant",
        "content": "| Eraldis | Boniteet |",
        "error": None,
        "stopped": False,
        "sources": [{"source": "Keskkonnaagentuur, metsaregister", "details": ["2012–2022"]}],
        "stands_scope": "ky:21401:001:0123",
    }
    assert body["messages"][5]["stopped"] is True
    assert [m["role"] for m in body["messages"]] == ["user", "assistant"] * 3
    # No row IDs, no per-message map events; the final map state at the top level.
    assert all(set(m) == set(body["messages"][3]) for m in body["messages"])
    assert body["map_events"] == [parcel_event(), stands_event()]


def test_open_unknown_or_malformed_id_is_404(api: TestClient, fake_db: FakeDb) -> None:
    log_in(api, fake_db)
    assert api.get(f"/api/conversations/{uuid.uuid4()}").json() == NOT_FOUND
    response = api.get("/api/conversations/not-a-uuid")
    assert (response.status_code, response.json()) == (404, NOT_FOUND)


# --- Rename ---------------------------------------------------------------------------------


def test_rename_collapses_whitespace(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id, "Vana nimi")
    response = api.patch(f"/api/conversations/{conv.id}", json={"title": "  Uus \n  nimi "})
    assert response.status_code == 200
    body = response.json()
    assert body["title"] == "Uus nimi"
    assert datetime.fromisoformat(body["updated_at"]) > conv.updated_at
    assert fake_db.conversations[conv.id].summary.title == "Uus nimi"


@pytest.mark.parametrize("title", ["", "   ", "x" * 101])
def test_rename_validation_is_422(api: TestClient, fake_db: FakeDb, title: str) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id, "Vana nimi")
    response = api.patch(f"/api/conversations/{conv.id}", json={"title": title})
    assert response.status_code == 422
    assert response.json() == {"detail": "Pealkiri peab olema 1–100 märki pikk."}
    assert fake_db.conversations[conv.id].summary.title == "Vana nimi"


def test_rename_to_100_chars_is_fine(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id)
    assert api.patch(f"/api/conversations/{conv.id}", json={"title": "x" * 100}).status_code == 200


# --- Delete ---------------------------------------------------------------------------------


def test_delete_one(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    gone, kept = fake_db.add_conversation(user.id), fake_db.add_conversation(user.id)
    assert api.delete(f"/api/conversations/{gone.id}").status_code == 204
    assert list(fake_db.conversations) == [kept.id]
    assert api.delete(f"/api/conversations/{gone.id}").json() == NOT_FOUND


def test_delete_all_only_deletes_own(api: TestClient, fake_db: FakeDb) -> None:
    other = fake_db.add_user("teine@example.ee")
    others = fake_db.add_conversation(other.id)
    user = log_in(api, fake_db)
    fake_db.add_conversation(user.id)
    fake_db.add_conversation(user.id)
    assert api.delete("/api/conversations").status_code == 204
    assert list(fake_db.conversations) == [others.id]


def test_delete_last_turn_after_an_error(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    messages = saved_turns()[:4] + [
        StoredMessage(4, "user", "Ja veel?"),
        StoredMessage(5, "assistant", "", error="Keelemudeli teenus andis vea."),
    ]
    conv = fake_db.add_conversation(user.id, messages=messages)
    assert api.delete(f"/api/conversations/{conv.id}/last-turn").status_code == 204
    assert len(fake_db.messages(conv.id)) == 4


def test_delete_last_turn_of_an_unfinished_answer(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    messages = [StoredMessage(0, "user", "q"), StoredMessage(1, "assistant", "", PLACEHOLDER_ERROR)]
    conv = fake_db.add_conversation(user.id, messages=messages)
    assert api.delete(f"/api/conversations/{conv.id}/last-turn").status_code == 204
    assert fake_db.messages(conv.id) == []


@pytest.mark.parametrize(
    "messages",
    [
        [],
        saved_turns()[:4],  # the last answer has no error
        saved_turns(),  # the last answer was stopped
    ],
)
def test_delete_last_turn_without_a_failed_answer_is_409(
    api: TestClient, fake_db: FakeDb, messages: list[StoredMessage]
) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id, messages=messages)
    response = api.delete(f"/api/conversations/{conv.id}/last-turn")
    assert response.status_code == 409
    assert response.json() == {"detail": "Viimast vastust ei saa uuesti küsida."}
    assert len(fake_db.messages(conv.id)) == len(messages)


# --- Access ---------------------------------------------------------------------------------


def every_endpoint(conversation_id: object) -> list[tuple[str, str, dict | None]]:
    return [
        ("GET", f"/api/conversations/{conversation_id}", None),
        ("PATCH", f"/api/conversations/{conversation_id}", {"title": "Võõras"}),
        ("DELETE", f"/api/conversations/{conversation_id}", None),
        ("DELETE", f"/api/conversations/{conversation_id}/last-turn", None),
    ]


def test_another_users_conversation_is_404_everywhere(api: TestClient, fake_db: FakeDb) -> None:
    owner = fake_db.add_user("omanik@example.ee")
    messages = [StoredMessage(0, "user", "q"), StoredMessage(1, "assistant", "", "Viga")]
    conv = fake_db.add_conversation(owner.id, "Salajane", messages)
    log_in(api, fake_db)

    for method, url, body in every_endpoint(conv.id):
        response = api.request(method, url, json=body)
        assert (response.status_code, response.json()) == (404, NOT_FOUND), (method, url)
    assert api.get("/api/conversations").json() == []
    assert api.get("/api/conversations", params={"q": "Salajane"}).json() == []
    api.delete("/api/conversations")
    # Untouched.
    assert fake_db.conversations[conv.id].summary.title == "Salajane"
    assert len(fake_db.messages(conv.id)) == 2


def test_logged_out_is_401_everywhere(api: TestClient, fake_db: FakeDb) -> None:
    conv = fake_db.add_conversation(fake_db.add_user().id)
    requests = every_endpoint(conv.id) + [
        ("GET", "/api/conversations", None),
        ("DELETE", "/api/conversations", None),
    ]
    for method, url, body in requests:
        response = api.request(method, url, json=body)
        assert (response.status_code, response.json()) == (401, {"detail": "Palun logi sisse."})


def test_mutations_check_the_origin(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id, "Vestlus")
    evil = {"Origin": "http://evil.example"}
    for method, url, body in every_endpoint(conv.id)[1:] + [("DELETE", "/api/conversations", None)]:
        assert api.request(method, url, json=body, headers=evil).status_code == 403
    assert conv.id in fake_db.conversations


def test_database_down_is_503(api: TestClient, fake_db: FakeDb) -> None:
    log_in(api, fake_db)
    fake_db.down = True
    response = api.get("/api/conversations")
    assert (response.status_code, response.json()) == (
        503,
        {"detail": "Andmebaas pole kättesaadav."},
    )
