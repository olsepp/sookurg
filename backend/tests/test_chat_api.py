import json

import pytest

from app.agent.events import MapEvent, SourceEvent
from app.api.chat import to_sse
from app.api.deps import get_anthropic_client, get_tool_deps
from app.main import app
from tests.conftest import load_fixture, log_in, text, tool_call

ONE_MESSAGE = {"conversation_id": None, "message": "Tere"}


@pytest.fixture(autouse=True)
def logged_in(api, fake_db) -> None:
    log_in(api, fake_db)


def after_conversation(text: str) -> str:
    """The stream without its first event, the saved chat's ``conversation``."""
    first, rest = text.split("\n\n", 1)
    assert first.startswith("event: conversation\n")
    return rest


def test_chat_streams_sse(api) -> None:
    response = api.post("/api/chat", json=ONE_MESSAGE)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert after_conversation(response.text) == (
        'event: text\ndata: {"delta": "Tere"}\n\n'
        'event: text\ndata: {"delta": ", metsaomanik!"}\n\n'
        "event: done\ndata: {}\n\n"
    )


def test_chat_without_api_key_streams_error(api) -> None:
    app.dependency_overrides[get_anthropic_client] = lambda: None
    response = api.post("/api/chat", json=ONE_MESSAGE)
    assert response.status_code == 200
    assert after_conversation(response.text).startswith(
        'event: error\ndata: {"message": "API võti puudub'
    )
    assert response.text.endswith("event: done\ndata: {}\n\n")


def test_invalid_request_is_422(api) -> None:
    response = api.post("/api/chat", json={"conversation_id": None, "message": ""})
    assert response.status_code == 422


def test_chat_streams_status_while_a_tool_runs(api, fake_client, deps) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    fake_client.script(
        tool_call(("tu_1", "get_cadastral_unit", {"cadastral_id": "21401:001:0123"})),
        text("Pindala on 634,88 ha."),
    )
    response = api.post(
        "/api/chat",
        json={"conversation_id": None, "message": "Räägi katastriüksusest 21401:001:0123"},
    )
    geometry = load_fixture("kataster/ky_kehtiv_21401-001-0123.json")["features"][0]["geometry"]
    map_data = {
        "layer": "parcel",
        "scope": "ky:21401:001:0123",
        "cadastral_id": "21401:001:0123",
        "geojson": {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "geometry": geometry,
                    "properties": {"cadastral_id": "21401:001:0123"},
                }
            ],
        },
        "highlight": None,
        "outline": None,
    }
    assert after_conversation(response.text) == (
        'event: status\ndata: {"message": "Otsin katastriüksust 21401:001:0123…"}\n\n'
        f"event: map\ndata: {json.dumps(map_data)}\n\n"
        'event: source\ndata: {"source": "Maa- ja Ruumiamet, katastriregister", '
        '"detail": "muudetud 17.10.2026"}\n\n'
        'event: source\ndata: {"source": "Keskkonnaagentuur, EELIS", "detail": null}\n\n'
        'event: text\ndata: {"delta": "Pindala on 634,88 ha."}\n\n'
        "event: done\ndata: {}\n\n"
    )


def test_to_sse_for_a_map_event() -> None:
    event = MapEvent(
        layer="stand",
        scope="ky:21401:001:0123",
        cadastral_id="21401:001:0123",
        geojson={"type": "FeatureCollection", "features": []},
        highlight="SJ286-14",
    )
    assert to_sse(event) == (
        'event: map\ndata: {"layer": "stand", "scope": "ky:21401:001:0123", '
        '"cadastral_id": "21401:001:0123", '
        '"geojson": {"type": "FeatureCollection", "features": []}, "highlight": "SJ286-14", '
        '"outline": null}\n\n'
    )


def test_to_sse_for_a_source_event() -> None:
    event = SourceEvent(source="Keskkonnaagentuur, metsaregister", detail="inventeeritud 2012–2022")
    assert to_sse(event) == (
        'event: source\ndata: {"source": "Keskkonnaagentuur, metsaregister", '
        '"detail": "inventeeritud 2012–2022"}\n\n'
    )
