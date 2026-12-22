"""Units near a point: the fake cadastre's ``BBOX``, the geometry helpers, ``units_near`` and
``GET /api/map/units-near`` (spec 15 T1, T2)."""

import math
import re

import httpx
import pytest

from app.api.deps import get_tool_deps
from app.main import app
from app.tools.base import ToolDeps
from app.tools.geometry import distance_to_outline_m, point_in_outline
from app.tools.protection import bbox_filter
from app.tools.units import NEAR_LIMIT, units_near
from app.tools.validation import normalize_position
from tests.conftest import fixture_server, load_codes, load_fixture, log_in, make_wfs

SAVED = load_fixture("kataster/ky_kehtiv_bbox_24.494205_58.209985.json")
OUTLINES = {f["properties"]["tunnus"]: f["geometry"] for f in SAVED["features"]}

# The corner of 21401:001:0123 the fixture was saved for: 7 units within ~46 m.
CORNER = (24.494205, 58.209985)
# Inside 84801:005:0090 (Riia mnt 8b): 84801:005:0226 is 12 m away, 21401:001:0387 27 m.
IN_0090 = (24.490653, 58.210169)
# Inside 21401:001:0124: the nearest other unit, 21401:001:0123, is 68 m away.
IN_0124 = (24.498824, 58.211106)
# Lake Peipus: the saved empty answer.
LAKE = (27.5, 58.75)


def cadastre_bbox(box: tuple[float, float, float, float], fields: str | None = None) -> dict:
    params = {"typeNames": "kataster:ky_kehtiv", "CQL_FILTER": bbox_filter(box, "geom")}
    if fields:
        params["propertyName"] = fields
    request = httpx.Request(
        "GET", "https://gsavalik.envir.ee/geoserver/kataster/wfs", params=params
    )
    response = fixture_server(request)
    assert response.status_code == 200
    return response.json()


def tunnused(data: dict) -> set[str]:
    return {f["properties"]["tunnus"] for f in data["features"]}


# --- The fake WFS (T1) ----------------------------------------------------------------------


def test_fake_cadastre_bbox_gives_the_units_around_the_saved_spot() -> None:
    lon, lat = CORNER
    found = cadastre_bbox((lon - 0.0009, lat - 0.0005, lon + 0.0009, lat + 0.0005))
    assert tunnused(found) >= set(OUTLINES)
    assert found["numberMatched"] == len(found["features"])


def test_fake_cadastre_bbox_far_away_gives_none() -> None:
    lon, lat = LAKE
    assert cadastre_bbox((lon - 0.001, lat - 0.001, lon + 0.001, lat + 0.001))["features"] == []


def test_fake_cadastre_bbox_keeps_whole_geometries_and_selects_fields() -> None:
    lon, lat = CORNER
    found = cadastre_bbox(
        (lon - 0.0001, lat - 0.0001, lon + 0.0001, lat + 0.0001), "tunnus,kinnistu,geom"
    )
    unit = next(f for f in found["features"] if f["properties"]["tunnus"] == "21401:001:0123")
    assert set(unit["properties"]) == {"tunnus", "kinnistu"}
    # The whole unit (634 ha), not clipped to the box, as the real service answers.
    full = load_fixture("kataster/ky_kehtiv_21401-001-0123.json")["features"][0]
    assert unit["geometry"] == full["geometry"]


def test_a_unit_saved_with_all_fields_still_answers_by_number() -> None:
    """The BBOX fixture's partial units don't replace the full saved ones."""
    request = httpx.Request(
        "GET",
        "https://gsavalik.envir.ee/geoserver/kataster/wfs",
        params={"typeNames": "kataster:ky_kehtiv", "CQL_FILTER": "tunnus='21401:001:0123'"},
    )
    props = fixture_server(request).json()["features"][0]["properties"]
    assert props["mets"] == 5104094


# --- Geometry -------------------------------------------------------------------------------

SQUARE_WITH_HOLE = {
    "type": "Polygon",
    "coordinates": [
        [[25.0, 58.0], [25.01, 58.0], [25.01, 58.01], [25.0, 58.01], [25.0, 58.0]],
        [[25.004, 58.004], [25.006, 58.004], [25.006, 58.006], [25.004, 58.006], [25.004, 58.004]],
    ],
}
TWO_SQUARES = {
    "type": "MultiPolygon",
    "coordinates": [
        [[[25.0, 58.0], [25.001, 58.0], [25.001, 58.001], [25.0, 58.001], [25.0, 58.0]]],
        [[[25.01, 58.0], [25.011, 58.0], [25.011, 58.001], [25.01, 58.001], [25.01, 58.0]]],
    ],
}
M_PER_DEG_LAT = 110_574


def test_point_in_outline() -> None:
    assert point_in_outline((25.002, 58.002), SQUARE_WITH_HOLE)
    assert not point_in_outline((25.005, 58.005), SQUARE_WITH_HOLE)  # in the hole
    assert not point_in_outline((25.02, 58.005), SQUARE_WITH_HOLE)
    assert point_in_outline((25.0, 58.005), SQUARE_WITH_HOLE)  # on the edge
    assert point_in_outline((25.0105, 58.0005), TWO_SQUARES)
    assert not point_in_outline((25.005, 58.0005), TWO_SQUARES)


def test_distance_to_outline_in_metres() -> None:
    assert distance_to_outline_m((25.002, 58.002), SQUARE_WITH_HOLE) == 0
    # 0.001° of latitude south of the square: ~110.6 m.
    assert distance_to_outline_m((25.005, 57.999), SQUARE_WITH_HOLE) == pytest.approx(
        0.001 * M_PER_DEG_LAT, rel=1e-6
    )
    # The middle of the hole: 0.001° from each side; east-west is the shorter at 58° N.
    east_west = 0.001 * 111_320 * math.cos(math.radians(58.005))
    assert distance_to_outline_m((25.005, 58.005), SQUARE_WITH_HOLE) == pytest.approx(
        east_west, rel=1e-3
    )
    # Between the two squares: the nearer one counts.
    assert distance_to_outline_m((25.002, 58.0005), TWO_SQUARES) == pytest.approx(
        0.001 * 111_320 * math.cos(math.radians(58.0005)), rel=1e-3
    )


@pytest.mark.parametrize(
    ("lon", "lat", "expected"),
    [
        ("24.5", "58.2", (24.5, 58.2)),
        (" 24.5 ", "58.2", (24.5, 58.2)),
        (21.5, 57.3, (21.5, 57.3)),
        (28.5, 59.9, (28.5, 59.9)),
        ("21.49", "58.2", None),
        ("24.5", "59.91", None),
        ("2.35", "48.85", None),  # Paris
        ("nan", "58.2", None),
        ("24.5", "inf", None),
        ("abc", "58.2", None),
        ("", "58.2", None),
        (None, "58.2", None),
        (True, "58.2", None),
        ("24.5'", "58.2", None),
    ],
)
def test_normalize_position(lon, lat, expected) -> None:
    assert normalize_position(lon, lat) == expected


# --- units_near -----------------------------------------------------------------------------


async def test_a_point_inside_a_unit_gives_it_first(deps) -> None:
    nearby = await units_near(*IN_0090, deps)
    assert [u["cadastral_id"] for u in nearby.units] == [
        "84801:005:0090",
        "84801:005:0226",
        "21401:001:0387",
    ]
    first, second, third = nearby.units
    assert first == {
        "cadastral_id": "84801:005:0090",
        "address": "Riia mnt 8b",
        "place": "Võiste alevik, Häädemeeste vald",
        "property_id": "19996850",
        "area_ha": 1.02,
        "inside": True,
        "distance_m": 0,
    }
    assert (second["inside"], second["distance_m"]) == (False, 12)
    assert (third["inside"], third["distance_m"]) == (False, 27)


async def test_units_beyond_50_m_are_dropped(deps) -> None:
    nearby = await units_near(*IN_0124, deps)
    assert [u["cadastral_id"] for u in nearby.units] == ["21401:001:0124"]  # 0123 is 68 m off


async def test_nothing_within_50_m_is_an_empty_list(deps) -> None:
    assert (await units_near(*LAKE, deps)).units == []


async def test_at_most_five_units(deps) -> None:
    """7 units lie within 50 m of the corner; the 5 nearest are kept, inside first. A unit
    a few centimetres away is not inside and shows at least 1 m."""
    nearby = await units_near(*CORNER, deps)
    assert len(nearby.units) == NEAR_LIMIT
    assert [(u["cadastral_id"], u["inside"], u["distance_m"]) for u in nearby.units] == [
        ("84801:005:0090", True, 0),
        ("21401:001:0123", False, 1),
        ("84801:005:0226", False, 1),
        ("21401:001:0124", False, 26),
        ("21401:001:0387", False, 30),
    ]


async def test_one_request_with_only_the_needed_fields(deps, wfs_requests) -> None:
    await units_near(*IN_0090, deps)
    assert len(wfs_requests) == 1
    params = wfs_requests[0].url.params
    assert params["typeNames"] == "kataster:ky_kehtiv"
    assert params["propertyName"] == "tunnus,l_aadress,ay_nimi,ov_nimi,kinnistu,pindala,geom"
    # The point ± 50 m, rounded outward to 6 decimals; nothing but formatted numbers.
    match = re.fullmatch(
        r"BBOX\(geom,(\d+\.\d{6}),(\d+\.\d{6}),(\d+\.\d{6}),(\d+\.\d{6}),'EPSG:4326'\)",
        params["CQL_FILTER"],
    )
    assert match
    min_lon, min_lat, max_lon, max_lat = map(float, match.groups())
    lon, lat = IN_0090
    assert (lat - min_lat) * M_PER_DEG_LAT == pytest.approx(50, abs=0.2)
    assert (max_lon - lon) * 111_320 * math.cos(math.radians(lat)) == pytest.approx(50, abs=0.2)


# --- GET /api/map/units-near ----------------------------------------------------------------


@pytest.fixture
def api(api, fake_db):
    """The map endpoints need a session: every test here is logged in."""
    log_in(api, fake_db)
    return api


def test_units_near_endpoint(api, deps, app_logs) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    lon, lat = IN_0090
    response = api.get("/api/map/units-near", params={"lon": lon, "lat": lat})
    assert response.status_code == 200
    body = response.json()
    assert [u["cadastral_id"] for u in body["units"]] == [
        "84801:005:0090",
        "84801:005:0226",
        "21401:001:0387",
    ]
    assert body["units"][0]["place"] == "Võiste alevik, Häädemeeste vald"
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", body["fetched_at"])
    (record,) = app_logs("map_units_near")
    assert (record["status"], record["unit_count"]) == (200, 3)
    # The position is never logged.
    assert set(record) == {"status", "unit_count", "duration_ms"}


def test_units_near_endpoint_with_nothing_near(api, deps) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get("/api/map/units-near", params={"lon": LAKE[0], "lat": LAKE[1]})
    assert response.status_code == 200
    assert response.json()["units"] == []


@pytest.mark.parametrize(
    "query",
    [
        "lon=2.35&lat=48.85",
        "lon=NaN&lat=58.2",
        "lon=abc&lat=58.2",
        "lon=24.5",
        "lat=58.2",
        "",
        "lon=24.5)&lat=58.2",
        "lon=24.5&lat=58.2',1)",
    ],
)
def test_units_near_endpoint_refuses_a_bad_position(
    api, deps, wfs_requests, app_logs, query
) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get(f"/api/map/units-near?{query}")
    assert response.status_code == 422
    assert response.json() == {"detail": "Asukoht ei ole Eestis."}
    assert wfs_requests == []
    (record,) = app_logs("map_units_near")
    assert record["status"] == 422


def test_units_near_endpoint_with_the_cadastre_down(api, settings, app_logs) -> None:
    wfs, _ = make_wfs(lambda request: httpx.Response(503))
    failing = ToolDeps(wfs=wfs, settings=settings, codes=load_codes())
    app.dependency_overrides[get_tool_deps] = lambda: failing
    lon, lat = IN_0090
    response = api.get("/api/map/units-near", params={"lon": lon, "lat": lat})
    assert response.status_code == 503
    assert response.json() == {"detail": "Katastri teenus ei vastanud. Proovi hiljem uuesti."}
    (record,) = app_logs("map_units_near")
    assert record["status"] == 503
