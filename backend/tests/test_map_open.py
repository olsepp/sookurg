"""Opening a unit or a property on the map without the model: ``GET /api/map/open/unit/{id}``
and ``GET /api/map/open/property/{id}`` (spec 15 T3)."""

from datetime import UTC, datetime

import httpx
import pytest

from app.agent.chat import map_event
from app.api.deps import get_tool_deps
from app.main import app
from app.tools import cadastral_unit, get_property
from app.tools.base import Citation, ToolDeps
from app.tools.units import Property, load_property, property_opening, unit_opening
from tests.conftest import is_land_lookup, load_codes, load_fixture, make_wfs

STATE = "21401:001:0123"  # Surju metskond 4, property 5765750
KONNU = "20301:002:0962"  # one of property 641740's 3 "Kõnnu" units
NO_PROPERTY = "35402:003:0543"  # "Ronni", no kinnistu
UNKNOWN = "21401:001:9999"


def payloads(output) -> list[dict]:
    return [map_event(update).model_dump(exclude={"type"}) for update in output.map]


@pytest.fixture
def served(api, deps):
    app.dependency_overrides[get_tool_deps] = lambda: deps
    return api


async def test_open_unit_gives_the_tools_events(served, deps, app_logs) -> None:
    response = served.get(f"/api/map/open/unit/{STATE}")
    assert response.status_code == 200
    body = response.json()

    output = await cadastral_unit.run({"cadastral_id": STATE}, deps)
    assert body["events"] == payloads(output)
    [event] = body["events"]
    assert (event["layer"], event["scope"], event["cadastral_id"]) == (
        "parcel",
        f"ky:{STATE}",
        STATE,
    )
    assert body["title"] == "Kaardil: katastriüksus 21401:001:0123 (Surju metskond 4)"
    # Only the cadastre's citation: protection and notifications are the map's own layers.
    assert body["citations"] == [
        {"source": output.citations[0].source, "detail": "muudetud 17.10.2026"}
    ]
    (record,) = app_logs("map_open")
    assert (record["kind"], record["cadastral_id"], record["status"]) == ("unit", STATE, 200)


async def test_open_property_gives_the_tools_events(served, deps) -> None:
    response = served.get(f"/api/map/open/property/{KONNU}")
    assert response.status_code == 200
    body = response.json()

    output = await get_property.run({"cadastral_id": KONNU, "property_id": ""}, deps)
    assert body["events"] == payloads(output)
    assert [(e["layer"], e["scope"]) for e in body["events"]] == [
        ("parcel", "kinnistu:641740"),
        ("property", "kinnistu:641740"),
    ]
    assert len(body["events"][0]["geojson"]["features"]) == 3
    assert body["title"] == "Kaardil: kinnistu 641740 (Kõnnu · 3 katastriüksust)"
    assert body["citations"] == [
        {"source": "Maa- ja Ruumiamet, katastriregister", "detail": "muudetud 03.11.2026"}
    ]


def test_open_requests_only_the_cadastre(served, wfs_requests) -> None:
    """Nature protection and notifications are not looked up: the map loads them itself."""
    assert served.get(f"/api/map/open/unit/{STATE}").status_code == 200
    assert served.get(f"/api/map/open/property/{KONNU}").status_code == 200
    assert wfs_requests
    assert not any(is_land_lookup(r) for r in wfs_requests)
    assert {r.url.params["typeNames"] for r in wfs_requests} == {"kataster:ky_kehtiv"}


def test_open_property_of_a_unit_without_a_property_is_404(served, app_logs) -> None:
    response = served.get(f"/api/map/open/property/{NO_PROPERTY}")
    assert response.status_code == 404
    assert response.json() == {"detail": "Katastriüksusel pole kinnistut."}
    (record,) = app_logs("map_open")
    assert record["status"] == 404


def test_open_unit_without_a_property_works(served) -> None:
    response = served.get(f"/api/map/open/unit/{NO_PROPERTY}")
    assert response.status_code == 200
    assert response.json()["title"] == "Kaardil: katastriüksus 35402:003:0543 (Ronni)"


@pytest.mark.parametrize("kind", ["unit", "property"])
def test_open_unknown_unit_is_404(served, kind) -> None:
    response = served.get(f"/api/map/open/{kind}/{UNKNOWN}")
    assert response.status_code == 404
    assert response.json() == {"detail": "Katastriüksust ei leitud."}


@pytest.mark.parametrize("kind", ["unit", "property"])
@pytest.mark.parametrize("bad", ["21401-001-0123", "21401:001:0123'", "x", "2140100010123"])
def test_open_bad_number_is_422_without_a_request(served, wfs_requests, kind, bad) -> None:
    response = served.get(f"/api/map/open/{kind}/{bad}")
    assert response.status_code == 422
    assert response.json() == {"detail": "Vigane katastritunnus."}
    assert wfs_requests == []


@pytest.mark.parametrize("kind", ["unit", "property"])
def test_open_with_the_cadastre_down_is_503(api, settings, kind) -> None:
    wfs, _ = make_wfs(lambda request: httpx.Response(503))
    failing = ToolDeps(wfs=wfs, settings=settings, codes=load_codes())
    app.dependency_overrides[get_tool_deps] = lambda: failing
    response = api.get(f"/api/map/open/{kind}/{STATE}")
    assert response.status_code == 503
    assert response.json() == {"detail": "Katastri teenus ei vastanud. Proovi hiljem uuesti."}


# --- The note texts -------------------------------------------------------------------------


def feature(cadastral_id: str, name: str | None, kinnistu: str | None = None) -> dict:
    return {
        "type": "Feature",
        "geometry": {
            "type": "Polygon",
            "coordinates": [[[25.0, 58.0], [25.001, 58.0], [25.001, 58.001], [25.0, 58.0]]],
        },
        "properties": {
            "tunnus": cadastral_id,
            "l_aadress": name,
            "kinnistu": kinnistu,
            "muudet": None,
        },
    }


def test_unit_note_without_a_name() -> None:
    opening = unit_opening(feature("10000:001:0001", None), "10000:001:0001")
    assert opening.title == "Kaardil: katastriüksus 10000:001:0001"
    assert opening.citation == Citation("Maa- ja Ruumiamet, katastriregister", None)


@pytest.mark.parametrize(
    ("names", "title"),
    [
        (["Kase"], "Kaardil: kinnistu 123 (Kase · 1 katastriüksus)"),
        (["Kase", "Kase"], "Kaardil: kinnistu 123 (Kase · 2 katastriüksust)"),
        (["Kase", "Ronni"], "Kaardil: kinnistu 123 (Kase / Ronni · 2 katastriüksust)"),
        ([None, None], "Kaardil: kinnistu 123 (2 katastriüksust)"),
    ],
)
def test_property_note(names, title) -> None:
    units = [feature(f"10000:001:000{i}", n, "123") for i, n in enumerate(names)]
    prop = Property("123", units, datetime.now(UTC))
    assert property_opening(prop, None).title == title


async def test_property_note_of_a_saved_property(deps) -> None:
    prop = await load_property(STATE, deps)
    expected = load_fixture("kataster/ky_kehtiv_21401-001-0123.json")["features"][0]
    assert prop.units[0]["properties"]["tunnus"] == expected["properties"]["tunnus"]
    assert property_opening(prop, None).title.startswith("Kaardil: kinnistu 5765750 (Surju")
