"""The /api/conversations endpoints, over the in-memory repositories (spec 06 §6)."""

import copy
import json
import uuid
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.db.repo import PLACEHOLDER_ERROR, StoredMessage
from app.history.measurements import MAX_LINE_POINTS, MAX_NOTE_CHARS, MAX_NOTES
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
    assert body["measurements"] is None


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
        ("PUT", f"/api/conversations/{conversation_id}/measurements", measured()),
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


# --- Measurements (spec 11 §5.2) ------------------------------------------------------------


# The date in the form Pydantic writes it, so the stored object equals the body.
NOTE = {
    "point": [24.5132, 58.0641],
    "text": "tormimurd, ~20 puud\nkevadel koristada",
    "created": "2026-11-24T09:12:03.512000Z",
    "edited": None,
}


def measured(scope: str = "ky:21401:001:0123") -> dict:
    return {
        "version": 3,
        "scope": scope,
        "lines": [
            {"points": [[24.123456789012345, 58.06], [24.52, 58.07]]},
            {"points": [[24.51, 58.06], [24.515, 58.063], [24.52, 58.07]]},
        ],
        "areas": [{"points": [[24.51, 58.06], [24.52, 58.06], [24.52, 58.07]]}],
        "notes": [NOTE],
    }


def measurements_url(conversation_id: object) -> str:
    return f"/api/conversations/{conversation_id}/measurements"


INVALID_MEASUREMENTS = {"detail": "Mõõtmised on vigased."}
JSON_TYPE = {"Content-Type": "application/json"}


def test_put_measurements_then_open(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id, "Katastriüksus", saved_turns())
    response = api.put(measurements_url(conv.id), json=measured())
    assert (response.status_code, response.content) == (204, b"")
    body = api.get(f"/api/conversations/{conv.id}").json()
    assert body["measurements"] == measured()
    assert body["measurements"]["lines"][0]["points"][0][0] == 24.123456789012345

    # Overwritten by the next set; the empty set stores none.
    api.put(measurements_url(conv.id), json={**measured(), "lines": []})
    assert api.get(f"/api/conversations/{conv.id}").json()["measurements"]["lines"] == []
    only_notes = {**measured(), "lines": [], "areas": []}
    assert api.put(measurements_url(conv.id), json=only_notes).status_code == 204
    assert api.get(f"/api/conversations/{conv.id}").json()["measurements"] == only_notes
    empty = {**measured(), "lines": [], "areas": [], "notes": []}
    assert api.put(measurements_url(conv.id), json=empty).status_code == 204
    assert fake_db.conversations[conv.id].measurements is None
    assert api.get(f"/api/conversations/{conv.id}").json()["measurements"] is None


def test_put_measurements_keeps_updated_at_and_the_order(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    old = fake_db.add_conversation(user.id, "Vana", saved_turns())
    new = fake_db.add_conversation(user.id, "Uus")
    before = api.get(f"/api/conversations/{old.id}").json()["updated_at"]
    assert api.put(measurements_url(old.id), json=measured()).status_code == 204
    assert api.get(f"/api/conversations/{old.id}").json()["updated_at"] == before
    listed = api.get("/api/conversations").json()
    assert [c["id"] for c in listed] == [str(new.id), str(old.id)]
    assert set(listed[0]) == {"id", "title", "created_at", "updated_at"}


def test_put_measurements_missing_or_malformed_id_is_404(api: TestClient, fake_db: FakeDb) -> None:
    log_in(api, fake_db)
    for conversation_id in (uuid.uuid4(), "not-a-uuid"):
        response = api.put(measurements_url(conversation_id), json=measured())
        assert (response.status_code, response.json()) == (404, NOT_FOUND)


@pytest.mark.parametrize(
    "body",
    [
        b"",
        b"not json",
        b"[]",
        b'{"version": 1, "scope": "ky:A", "lines": [], "areas": []}',
        b'{"version": 1, "scope": "ky:A", "lines": [{"from": [24, 58], "to": [25, 58]}], '
        b'"areas": []}',
        b'{"version": 2, "scope": "ky:A", "lines": [], "areas": []}',
        b'{"version": 2, "scope": "ky:A", "lines": [], "areas": [], "notes": []}',
        b'{"version": 3, "scope": "ky:A", "lines": [], "areas": []}',
        b'{"version": 4, "scope": "ky:A", "lines": [], "areas": [], "notes": []}',
        b'{"version": 3, "scope": "ky:A", "lines": [{"points": [[NaN, 58], [24, 58]]}], '
        b'"areas": [], "notes": []}',
        b'{"version": 3, "scope": "ky:A", "lines": [{"points": [[24, 58]]}], "areas": [], '
        b'"notes": []}',
    ],
    ids=[
        "empty",
        "not json",
        "array",
        "version 1",
        "version 1 line",
        "version 2",
        "version 2 with notes",
        "version 3 without notes",
        "version 4",
        "NaN",
        "1 point",
    ],
)
def test_put_bad_measurements_is_422(api: TestClient, fake_db: FakeDb, body: bytes) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id)
    response = api.put(measurements_url(conv.id), content=body, headers=JSON_TYPE)
    assert (response.status_code, response.json()) == (422, INVALID_MEASUREMENTS)
    assert fake_db.conversations[conv.id].measurements is None


BORDER_AREA = {
    "drawn": [[24.5, 58.0], [24.6, 58.1]],
    "border": {
        "name": "kinnistu",
        "ring": [[1, 1], [2, 1], [2, 2], [1, 1]],
        "direction": "forward",
        "start": {"key": "property#0.0", "edge": 0, "fraction": 0},
        "end": {"key": "property#0.0", "edge": 1, "fraction": 0.5},
    },
}


def border_with(**changes: object) -> dict:
    return {"areas": [{**BORDER_AREA, "border": {**BORDER_AREA["border"], **changes}}]}


@pytest.mark.parametrize(
    "change",
    [
        {"lines": [{"points": [[24.5, 58.0], [24.6, 58.1]]}] * 6},
        {"lines": [{"points": [[24.5 + i / 1000, 58.0] for i in range(MAX_LINE_POINTS + 1)]}]},
        {"areas": [{"points": [[24.5, 58.0], [24.6, 58.0], [24.6, 58.1]]}] * 4},
        {"areas": [{"points": [[24.5, 58.0], [24.6, 58.0]]}]},
        border_with(direction="around"),
        border_with(end={"key": "property#0.0", "edge": 3, "fraction": 0}),
        border_with(end={"key": "property#0.0", "edge": 1, "fraction": 1}),
        {"scope": "kuskil"},
        {"meters": 12},
        {"notes": [{**NOTE, "text": "x" * (MAX_NOTE_CHARS + 1)}]},
        {"notes": [{**NOTE, "text": " \n "}]},
        {"notes": [NOTE] * (MAX_NOTES + 1)},
        {"notes": [{**NOTE, "created": "2026-11-24T09:12:03"}]},
    ],
    ids=[
        "lines",
        "line points",
        "areas",
        "points",
        "direction",
        "edge",
        "fraction",
        "scope",
        "extra key",
        "note text",
        "blank note",
        "notes",
        "note date",
    ],
)
def test_put_measurements_outside_the_shape_is_422(
    api: TestClient, fake_db: FakeDb, change: dict
) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id)
    assert api.put(measurements_url(conv.id), json={**measured(), **border_with()}).is_success
    response = api.put(measurements_url(conv.id), json={**measured(), **change})
    assert (response.status_code, response.json()) == (422, INVALID_MEASUREMENTS)


def test_put_oversize_measurements_is_422(
    api: TestClient, fake_db: FakeDb, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id)
    body = json.dumps(measured()).encode()
    monkeypatch.setattr(get_settings(), "measurements_max_bytes", len(body))
    assert api.put(measurements_url(conv.id), content=body, headers=JSON_TYPE).status_code == 204
    padded = body[:-1] + b" " + body[-1:]  # one byte over, still valid JSON
    response = api.put(measurements_url(conv.id), content=padded, headers=JSON_TYPE)
    assert (response.status_code, response.json()) == (422, INVALID_MEASUREMENTS)


def test_put_measurements_default_size_limit_is_2_mb(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id)
    body = json.dumps(measured()).encode()
    padded = body[:-1] + b" " * (2 * 1024 * 1024) + body[-1:]
    response = api.put(measurements_url(conv.id), content=padded, headers=JSON_TYPE)
    assert (response.status_code, response.json()) == (422, INVALID_MEASUREMENTS)


def test_put_measurements_database_down_is_503(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id)
    fake_db.down = True
    response = api.put(measurements_url(conv.id), json=measured())
    assert (response.status_code, response.json()) == (
        503,
        {"detail": "Andmebaas pole kättesaadav."},
    )


def test_measurements_of_another_scope_are_not_returned(api: TestClient, fake_db: FakeDb) -> None:
    """Measured in ky:A; the last answer switched the map to ky:B (spec 11 §4.3)."""
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id, "Vestlus", saved_turns())
    api.put(measurements_url(conv.id), json=measured("ky:21401:001:0123"))
    assert api.get(f"/api/conversations/{conv.id}").json()["measurements"] is not None
    fake_db.messages(conv.id).extend(
        [
            StoredMessage(6, "user", "Aga 21401:001:0999?"),
            StoredMessage(7, "assistant", "Seal…", map_events=[parcel_event("21401:001:0999")]),
        ]
    )
    assert api.get(f"/api/conversations/{conv.id}").json()["measurements"] is None
    # Still stored: only the answer leaves them out.
    assert fake_db.conversations[conv.id].measurements == measured("ky:21401:001:0123")


def test_measurements_without_a_map_are_not_returned(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id)
    api.put(measurements_url(conv.id), json=measured())
    assert api.get(f"/api/conversations/{conv.id}").json()["measurements"] is None


def test_measurements_stay_while_a_stand_highlight_keeps_the_property(
    api: TestClient, fake_db: FakeDb
) -> None:
    user = log_in(api, fake_db)
    unit = {"type": "Feature", "properties": {"cadastral_id": "20301:002:0962"}}
    parcel = {
        "layer": "parcel",
        "scope": "kinnistu:641740",
        "cadastral_id": None,
        "geojson": {"type": "FeatureCollection", "features": [unit]},
        "highlight": None,
    }
    stand = {
        "layer": "stand",
        "scope": "ky:20301:002:0962",
        "cadastral_id": "20301:002:0962",
        "geojson": {"type": "FeatureCollection", "features": []},
        "highlight": "4",
    }
    messages = [
        StoredMessage(0, "user", "Kinnistu 641740"),
        StoredMessage(1, "assistant", "Kinnistul on 1 üksus.", map_events=[parcel]),
        StoredMessage(2, "user", "Näita eraldist 4"),
        StoredMessage(3, "assistant", "Eraldis 4.", map_events=[stand]),
    ]
    conv = fake_db.add_conversation(user.id, "Kinnistu", messages)
    api.put(measurements_url(conv.id), json=measured("kinnistu:641740"))
    body = api.get(f"/api/conversations/{conv.id}").json()
    assert body["measurements"] == measured("kinnistu:641740")


def test_a_line_of_max_points_is_stored(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id, "Katastriüksus", saved_turns())
    points = [[24.5 + i / 1000, 58.0 + (i % 2) / 1000] for i in range(MAX_LINE_POINTS)]
    body = {**measured(), "lines": [{"points": points}]}
    assert api.put(measurements_url(conv.id), json=body).status_code == 204
    assert api.get(f"/api/conversations/{conv.id}").json()["measurements"] == body


def test_a_stored_version_1_object_is_returned_unchanged(api: TestClient, fake_db: FakeDb) -> None:
    """Chats saved before spec 12 keep their version 1 object; the frontend reads it."""
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id, "Katastriüksus", saved_turns())
    old = {
        "version": 1,
        "scope": "ky:21401:001:0123",
        "lines": [{"from": [24.123456789012345, 58.06], "to": [24.52, 58.07]}],
        "areas": [{"points": [[24.51, 58.06], [24.52, 58.06], [24.52, 58.07]]}],
    }
    fake_db.conversations[conv.id].measurements = copy.deepcopy(old)
    assert api.get(f"/api/conversations/{conv.id}").json()["measurements"] == old


def test_a_stored_version_2_object_is_returned_unchanged(api: TestClient, fake_db: FakeDb) -> None:
    """Chats saved before spec 14 keep their version 2 object (no notes)."""
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id, "Katastriüksus", saved_turns())
    old = {
        "version": 2,
        "scope": "ky:21401:001:0123",
        "lines": [{"points": [[24.123456789012345, 58.06], [24.52, 58.07]]}],
        "areas": [],
    }
    fake_db.conversations[conv.id].measurements = copy.deepcopy(old)
    assert api.get(f"/api/conversations/{conv.id}").json()["measurements"] == old


def test_notes_of_max_count_and_length_are_stored(api: TestClient, fake_db: FakeDb) -> None:
    user = log_in(api, fake_db)
    conv = fake_db.add_conversation(user.id, "Katastriüksus", saved_turns())
    notes = [{**NOTE, "text": "õ" * MAX_NOTE_CHARS}] * MAX_NOTES
    body = {**measured(), "notes": notes}
    assert api.put(measurements_url(conv.id), json=body).status_code == 204
    assert api.get(f"/api/conversations/{conv.id}").json()["measurements"] == body
