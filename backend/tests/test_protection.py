"""The protection lookup (spec 08 §5): the box, the measuring on hand-made shapes, and the four
samples against the EELIS fixtures (docs/data-notes.md §6). The sample values were measured on
the live data; the tolerances allow for the projection."""

import json
import math

import httpx
import pytest
from shapely.geometry import Point, box, mapping

from app.tools import protection
from app.tools.base import ToolDeps
from app.tools.geometry import union_outline
from app.tools.protection import (
    Land,
    Measure,
    bbox_filter,
    feature_shape,
    lookup,
    map_features,
    measure,
    search_box,
    summary,
    to_local,
)
from app.wfs.client import WfsError
from tests.conftest import fixture_server, load_codes, load_fixture, make_wfs

RADIUS, EDGE = 500, 5
LAND = Land.of(box(0, 0, 100, 100), EDGE)  # 1 ha, in local metres


def unit_land(cadastral_id: str) -> dict:
    name = f"kataster/ky_kehtiv_{cadastral_id.replace(':', '-')}.json"
    return load_fixture(name)["features"][0]["geometry"]


def property_land(property_id: str) -> dict:
    units = load_fixture(f"kataster/kinnistu_{property_id}.json")["features"]
    land = union_outline([u["geometry"] for u in units])
    assert land is not None
    return land


def make_deps(settings, handler=fixture_server, **overrides) -> tuple[ToolDeps, list]:
    wfs, requests = make_wfs(handler)
    deps = ToolDeps(wfs=wfs, settings=settings.model_copy(update=overrides), codes=load_codes())
    return deps, requests


async def sample(land: dict, settings, **overrides) -> tuple[dict, dict]:
    """The model summary and the map features for a land."""
    deps, _ = make_deps(settings, **overrides)
    found = await lookup(land, deps)
    assert found is not None
    return summary(found, deps.settings), map_features(found)


def by_name(entries: list[dict]) -> dict[str, dict]:
    return {e["name"]: e for e in entries}


# --- The box ------------------------------------------------------------------------------------


def test_the_box_grows_by_the_radius_in_degrees_and_rounds_outward() -> None:
    # 500 m is 0.0045219° of latitude, and 0.0084878° of longitude at 58.05°
    assert search_box((24.5, 58.0, 24.6, 58.1), 500) == (
        24.491512,
        57.995478,
        24.608488,
        58.104522,
    )


def test_the_box_never_rounds_inward() -> None:
    bounds = (24.4856991, 58.1519921, 24.5313531, 58.2123661)
    min_lon, min_lat, max_lon, max_lat = search_box(bounds, 0)
    assert (min_lon, min_lat, max_lon, max_lat) == (24.485699, 58.151992, 24.531354, 58.212367)


def test_the_cql_filter() -> None:
    assert (
        bbox_filter((24.491512, 57.995478, 24.608488, 58.104522))
        == "BBOX(shape,24.491512,57.995478,24.608488,58.104522,'EPSG:4326')"
    )
    assert bbox_filter((24.5, 58, 25, 59)) == (
        "BBOX(shape,24.500000,58.000000,25.000000,59.000000,'EPSG:4326')"
    )


@pytest.mark.parametrize("value", [math.nan, math.inf])
def test_the_cql_filter_takes_only_numbers(value: float) -> None:
    with pytest.raises(ValueError):
        bbox_filter((value, 58.0, 25.0, 59.0))


def test_the_local_projection() -> None:
    x, y = to_local(Point(25.0, 58.0), 58.0).coords[0]
    assert x == pytest.approx(25.0 * 111_320 * math.cos(math.radians(58.0)))
    assert y == pytest.approx(58.0 * 110_574)


# --- Measuring (local metres) -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("feature", "expected"),
    [
        (box(20, 20, 40, 40), Measure("overlaps", 0, 400)),  # inside
        (box(80, 20, 150, 40), Measure("overlaps", 0, 400)),  # partly over
        (box(94, 0, 150, 100), Measure("overlaps", 0, 600)),  # 6 m in
        (box(96, 0, 150, 100), Measure("borders", 0, 400)),  # 4 m in
        (box(98, 0, 150, 100), Measure("borders", 0, 200)),  # a 2 m sliver
        (box(100, 0, 150, 100), Measure("borders", 0, 0)),  # touching
        (box(103, 0, 150, 100), Measure("borders", 0, 0)),  # 3 m away
        (box(118, 0, 150, 100), Measure("nearby", 20, 0)),  # 18 m away
        (box(590, 0, 650, 100), Measure("nearby", 490, 0)),  # 490 m away
        (Point(50, 50), Measure("overlaps", 0, 0)),  # a point inside
        (Point(98, 50), Measure("borders", 0, 0)),  # a point inside, at the edge
        (Point(118, 50), Measure("nearby", 20, 0)),  # a point outside
    ],
)
def test_measure(feature, expected: Measure) -> None:
    m = measure(LAND, feature, RADIUS, EDGE)
    assert m is not None
    assert (m.relation, m.distance_m) == (expected.relation, expected.distance_m)
    assert m.overlap_m2 == pytest.approx(expected.overlap_m2)


@pytest.mark.parametrize("feature", [box(700, 0, 800, 100), Point(700, 50)])
def test_beyond_the_radius_is_dropped(feature) -> None:
    assert measure(LAND, feature, RADIUS, EDGE) is None


def test_land_narrower_than_twice_the_edge_only_borders() -> None:
    strip = Land.of(box(0, 0, 1000, 8), EDGE)  # a ditch or a road
    m = measure(strip, box(-10, -10, 1010, 20), RADIUS, EDGE)
    assert m is not None
    assert m.relation == "borders"
    assert m.overlap_m2 == pytest.approx(8000)


def test_an_invalid_polygon_is_repaired() -> None:
    bow_tie = {"type": "Polygon", "coordinates": [[[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]]}
    local = feature_shape(bow_tie, 0.0)
    assert local is not None and local.is_valid and local.area > 0


def test_a_broken_geometry_is_dropped_and_logged(app_logs) -> None:
    assert feature_shape({"type": "Polygon", "coordinates": [[[0, 0]]]}, 58.0) is None
    assert feature_shape(None, 58.0) is None
    assert len(app_logs("protection_geometry_failed")) == 1


# --- The samples --------------------------------------------------------------------------------


async def test_21401_001_0123_in_luitemaa(settings) -> None:
    result, _ = await sample(unit_land("21401:001:0123"), settings)
    areas = by_name(result["areas"])

    for name, kind in [
        ("Luitemaa looduskaitseala", "looduskaitseala"),
        ("Luitemaa loodusala", "Natura 2000 loodusala"),
        ("Luitemaa linnuala", "Natura 2000 linnuala"),
    ]:
        assert areas[name]["type"] == kind
        assert areas[name]["relation"] == "overlaps"
        assert areas[name]["overlap_pct"] == pytest.approx(99.7, abs=0.2)
    assert areas["Luitemaa looduskaitseala"]["code"] == "KLO1000282"
    assert areas["Luitemaa loodusala"]["code"] == "EE0040351"
    for name, zone, pct in [
        ("Luitemaa LKA, Vanamänniku skv.", "looduslik", 48.6),
        ("Luitemaa LKA, Luidete skv.", "hooldatav", 36.4),
        ("Luitemaa LKA, Tolkuse skv.", "looduslik", 11.1),
        ("Luitemaa LKA, Kükametsa skv.", "hooldatav", 3.6),
    ]:
        assert areas[name]["type"] == "sihtkaitsevöönd"
        assert areas[name]["zone"] == zone
        assert areas[name]["protected_area"] == "Luitemaa looduskaitseala"
        assert areas[name]["relation"] == "overlaps"
        assert areas[name]["overlap_pct"] == pytest.approx(pct, abs=0.2)
    maasikaraba = areas["Luitemaa LKA, Maasikaraba skv."]
    assert maasikaraba["relation"] == "borders"
    assert maasikaraba["overlap_ha"] == 0.0  # a 34 m² sliver
    for name, distance in [
        ("Luitemaa LKA, Luitemaa pv.", 20),
        ("Luitemaa hoiuala", 20),
        ("Uulu-Võiste maastikukaitseala", 140),
    ]:
        assert areas[name]["relation"] == "nearby"
        assert areas[name]["distance_m"] == pytest.approx(distance, abs=10)
    assert areas["Luitemaa LKA, Luitemaa pv."]["type"] == "piiranguvöönd"
    assert "zone" not in areas["Luitemaa LKA, Luitemaa pv."]
    assert areas["Luitemaa LKA, Luitemaa pv."]["protected_area"] == "Luitemaa looduskaitseala"
    assert areas["Uulu-Võiste maastikukaitseala"]["type"] == "maastikukaitseala"
    assert "protected_area" not in areas["Luitemaa hoiuala"]

    assert result["key_habitats"]["overlaps"] == 39
    assert result["key_habitats"]["nearby"] == 7
    assert 0 < result["key_habitats"]["overlap_ha"] < 628.7
    assert result["key_habitats"]["with_contract"] <= 39
    assert result["objects"] == []
    assert result["radius_m"] == 500
    assert result["source"] == "Keskkonnaagentuur, EELIS"
    assert result["fetched_at"].endswith("Z")


async def test_areas_come_overlapping_first_largest_share_first_then_closest(settings) -> None:
    result, _ = await sample(unit_land("21401:001:0123"), settings)
    areas = result["areas"]

    relations = [a["relation"] for a in areas]
    assert relations == sorted(relations, key=["overlaps", "borders", "nearby"].index)
    overlapping = [a["overlap_pct"] for a in areas if a["relation"] == "overlaps"]
    assert overlapping == sorted(overlapping, reverse=True)
    nearby = [a["distance_m"] for a in areas if a["relation"] == "nearby"]
    assert nearby == sorted(nearby)
    assert len(areas) == 14 and result["areas_truncated"] is False


async def test_property_149838_only_borders(settings) -> None:
    result, _ = await sample(property_land("149838"), settings)
    areas = by_name(result["areas"])

    assert not [a for a in result["areas"] if a["relation"] == "overlaps"]
    for name in [
        "Ahja jõe hoiuala",
        "Hilba jõe hoiuala",
        "Ihamaru-Tilleoru loodusala",
        "Ihamaru looduskaitseala",
    ]:
        assert areas[name]["relation"] == "borders"
    assert areas["Ahja jõe hoiuala"]["overlap_ha"] == pytest.approx(0.08, abs=0.01)  # 784 m²
    assert areas["Palojärve hoiuala"]["relation"] == "nearby"
    assert areas["Palojärve hoiuala"]["distance_m"] == pytest.approx(430, abs=10)
    assert result["key_habitats"] == {
        "overlaps": 0,
        "overlap_ha": 0.0,
        "nearby": 3,
        "with_contract": 0,
    }
    assert result["objects"] == []  # the boulder is over 500 m away


async def test_property_641740_overlaps_a_manor_park(settings) -> None:
    result, _ = await sample(property_land("641740"), settings)
    areas = by_name(result["areas"])

    park = areas["Taagepera mõisa park"]
    assert park["type"] == "kaitsealune park"
    assert park["relation"] == "overlaps"
    assert park["overlap_pct"] == pytest.approx(7.1, abs=0.2)
    assert areas["Pilpa looduskaitseala"]["relation"] == "nearby"
    assert areas["Pilpa looduskaitseala"]["distance_m"] == pytest.approx(100, abs=10)
    assert result["areas"][0]["name"] == "Taagepera mõisa park"


async def test_10501_001_0003_has_one_key_habitat_nearby(settings) -> None:
    result, features = await sample(unit_land("10501:001:0003"), settings)

    assert result["areas"] == []
    assert result["key_habitats"] == {
        "overlaps": 0,
        "overlap_ha": 0.0,
        "nearby": 1,
        "with_contract": 0,
    }
    assert result["objects"] == []
    habitat, *others = features["features"]
    assert habitat["properties"]["kind"] == "key_habitat"
    # and a species site and three compensation zones (spec 09)
    assert {f["properties"]["kind"] for f in others} == {"species_site", "compensation_zone"}
    assert habitat["properties"]["distance_m"] == pytest.approx(70, abs=10)


async def test_one_request_per_layer_with_the_same_box(settings) -> None:
    deps, requests = make_deps(settings)
    await lookup(unit_land("21401:001:0123"), deps)

    assert sorted(r.url.params["typeNames"] for r in requests) == sorted(
        f"eelis:{layer.name}" for layer in protection.LAYERS
    )
    assert {r.url.params["CQL_FILTER"] for r in requests} == {
        "BBOX(shape,24.477179,58.147469,24.539872,58.216888,'EPSG:4326')"
    }
    assert {r.url.host for r in requests} == {"gsavalik.envir.ee"}
    assert all("propertyName" not in r.url.params for r in requests)


async def test_a_failed_layer_fails_the_lookup(settings) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params.get("typeNames") == "eelis:kr_vep":
            return httpx.Response(500)
        return fixture_server(request)

    deps, _ = make_deps(settings, handler)
    with pytest.raises(WfsError):
        await lookup(unit_land("21401:001:0123"), deps)


def test_the_error_for_the_model() -> None:
    assert protection.unavailable() == {
        "error": "service_unavailable",
        "message": "The nature information service (EELIS) did not respond.",
        "source": "Keskkonnaagentuur, EELIS",
    }


async def test_land_without_area_gives_none(settings) -> None:
    deps, requests = make_deps(settings)
    line = {"type": "LineString", "coordinates": [[25.0, 58.0], [25.1, 58.1]]}
    assert await lookup(line, deps) is None
    assert requests == []


async def test_the_caps(settings) -> None:
    result, _ = await sample(unit_land("21401:001:0123"), settings, max_protection_areas=5)

    assert len(result["areas"]) == 5
    assert result["areas_truncated"] is True
    assert {a["relation"] for a in result["areas"]} == {"overlaps"}


async def test_no_geometry_or_admin_ids_reach_the_model(settings) -> None:
    for land in (unit_land("21401:001:0123"), property_land("149838")):
        result, _ = await sample(land, settings)
        sent = json.dumps(result)
        for key in ("coordinates", "sys_id", "versioon", "aluskaart", '"id"', "ala_id"):
            assert key not in sent


# --- Protected objects and the map features (hand-made features) ------------------------------

LAT0, LON0 = 58.0, 25.0


def lon_lat(x: float, y: float) -> tuple[float, float]:
    """Local metres from (LON0, LAT0) -> lon/lat."""
    return (
        LON0 + x / (111_320 * math.cos(math.radians(LAT0))),
        LAT0 + y / 110_574,
    )


def square(x0: float, y0: float, x1: float, y1: float) -> dict:
    corners = [(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]
    return {"type": "Polygon", "coordinates": [[list(lon_lat(x, y)) for x, y in corners]]}


def point(x: float, y: float) -> dict:
    return {"type": "Point", "coordinates": list(lon_lat(x, y))}


def feature(layer: str, n: int, geometry: dict, **properties) -> dict:
    return {
        "type": "Feature",
        "id": f"{layer}.{n}",
        "geometry": geometry,
        "geometry_name": "shape",
        "properties": {"sys_id": n, "versioon": 1.0, **properties},
    }


HAND_MADE = {
    "kr_yksikobjektid": [
        # A boulder on the land, its 10 m zone reaching into it
        feature(
            "kr_yksikobjektid",
            1,
            point(50, 50),
            id=101,
            nimi="Suur kivi",
            tyyp="rändrahn (rändrahn)",
            kr_kood="KLO4000001",
            valitseja="Keskkonnaamet",
        ),
        # A tree 120 m away, its zone not reaching the land
        feature(
            "kr_yksikobjektid",
            2,
            point(320, 50),
            id=102,
            nimi="Vana tamm",
            tyyp="üksikpuu (puu)",
            kr_kood="KLO4000002",
            valitseja="Keskkonnaamet",
        ),
        # An object 600 m away: dropped, but its zone reaches nearer
        feature(
            "kr_yksikobjektid",
            3,
            point(-600, 50),
            id=103,
            nimi="Kauge allikas",
            tyyp="allikas (pinnavorm)",
            kr_kood="KLO4000003",
            valitseja="Keskkonnaamet",
        ),
    ],
    "kr_yksikobjekti_kaitsetsoon": [
        feature(
            "kr_yksikobjekti_kaitsetsoon",
            1,
            square(40, 40, 60, 60),
            id=201,
            ala_id=101,
            nimi="Suure kivi piiranguvöönd",
            voond_ulat=10,
        ),
        feature(
            "kr_yksikobjekti_kaitsetsoon",
            2,
            square(310, 40, 330, 60),
            id=202,
            ala_id=102,
            nimi="Vana tamme piiranguvöönd",
            voond_ulat=None,
        ),
        feature(
            "kr_yksikobjekti_kaitsetsoon",
            3,
            square(-650, 0, -150, 100),
            id=203,
            ala_id=103,
            nimi="Kauge allika piiranguvöönd",
            voond_ulat=50,
        ),
    ],
    "kr_vep": [
        feature(
            "kr_vep",
            1,
            square(10, 10, 30, 30),
            id=301,
            nimi="VEP nr.1",
            staatus="On kehtiv leping",
            veptyyp="Männikud",
        ),
        feature(
            "kr_vep",
            2,
            square(60, 10, 90, 30),
            id=302,
            nimi="VEP nr.2",
            staatus="Ei ole kehtivat lepingut",
            veptyyp="Kuusikud",
        ),
        feature(
            "kr_vep",
            3,
            square(250, 0, 260, 10),
            id=303,
            nimi="VEP nr.3",
            staatus="On kehtiv leping",
            veptyyp="Lehtmetsad",
        ),
    ],
}
HAND_MADE_LAND = square(0, 0, 200, 100)


def hand_made_server(request: httpx.Request) -> httpx.Response:
    layer = request.url.params["typeNames"].removeprefix("eelis:")
    features = HAND_MADE.get(layer, [])
    return httpx.Response(200, json={"type": "FeatureCollection", "features": features})


async def hand_made(settings, **overrides) -> tuple[dict, dict]:
    deps, _ = make_deps(settings, hand_made_server, **overrides)
    found = await lookup(HAND_MADE_LAND, deps)
    assert found is not None
    return summary(found, deps.settings), map_features(found)


async def test_objects_with_their_zones(settings) -> None:
    result, _ = await hand_made(settings)

    assert result["objects"] == [
        {
            "type": "rändrahn",
            "name": "Suur kivi",
            "relation": "overlaps",
            "distance_m": 0,
            "land_in_zone": True,
        },
        {
            "type": "üksikpuu",
            "name": "Vana tamm",
            "relation": "nearby",
            "distance_m": 120,
            "land_in_zone": False,
        },
        {  # its object is beyond the radius, so the zone is listed on its own
            "type": "üksikobjekti kaitsetsoon",
            "name": "Kauge allika piiranguvöönd",
            "relation": "nearby",
            "distance_m": 150,
            "land_in_zone": False,
        },
    ]
    assert result["objects_truncated"] is False


async def test_the_object_cap(settings) -> None:
    result, _ = await hand_made(settings, max_protection_objects=1)

    assert [o["name"] for o in result["objects"]] == ["Suur kivi"]
    assert result["objects_truncated"] is True


async def test_key_habitat_counts(settings) -> None:
    result, _ = await hand_made(settings)

    assert result["key_habitats"] == {
        "overlaps": 2,
        "overlap_ha": 0.1,  # 400 + 600 m²
        "nearby": 1,
        "with_contract": 1,
    }


async def test_the_map_features(settings) -> None:
    _, features = await hand_made(settings)
    props = {f["properties"]["name"]: f["properties"] for f in features["features"]}

    # In the layer order, and the object 600 m away is left out
    assert [f["properties"]["kind"] for f in features["features"]] == [
        "object",
        "object",
        "object_zone",
        "object_zone",
        "object_zone",
        "key_habitat",
        "key_habitat",
        "key_habitat",
    ]
    assert props["Suur kivi"] == {
        "kind": "object",
        "label": "rändrahn",
        "name": "Suur kivi",
        "code": "KLO4000001",
        "manager": "Keskkonnaamet",
        "relation": "overlaps",
        "distance_m": 0,
        "overlap_pct": 0.0,
    }
    assert props["Suure kivi piiranguvöönd"] == {
        "kind": "object_zone",
        "label": "üksikobjekti kaitsetsoon",
        "name": "Suure kivi piiranguvöönd",
        "protected_area": "Suur kivi",
        "zone_width_m": 10,
        "relation": "overlaps",
        "distance_m": 0,
        "overlap_pct": 2.0,
    }
    assert "zone_width_m" not in props["Vana tamme piiranguvöönd"]  # null in the data
    assert props["Kauge allika piiranguvöönd"]["protected_area"] == "Kauge allikas"
    assert props["VEP nr.1"] == {
        "kind": "key_habitat",
        "label": "vääriselupaik",
        "name": "VEP nr.1",
        "contract": True,
        "habitat_type": "Männikud",
        "relation": "overlaps",
        "distance_m": 0,
        "overlap_pct": 2.0,
    }
    assert props["VEP nr.2"]["contract"] is False
    # The geometry as the service sent it
    sent = {f["id"]: f["geometry"] for fs in HAND_MADE.values() for f in fs}
    assert features["features"][0]["geometry"] == sent["kr_yksikobjektid.1"]


async def test_map_features_of_zones_name_their_protected_area(settings) -> None:
    _, features = await sample(unit_land("21401:001:0123"), settings)
    props = [f["properties"] for f in features["features"]]

    zone = next(p for p in props if p["name"] == "Luitemaa LKA, Vanamänniku skv.")
    assert zone["zone"] == "looduslik"
    assert zone["protected_area"] == "Luitemaa looduskaitseala"
    assert zone["code"] == "KLO1100999"
    assert zone["manager"] == "Keskkonnaamet"
    natura = next(p for p in props if p["name"] == "Luitemaa linnuala")
    assert natura["code"] == "EE0040351"
    assert "manager" not in natura
    allowed = {
        "kind",
        "label",
        "name",
        "code",
        "manager",
        "zone",
        "protected_area",
        "contract",
        "habitat_type",
        "zone_width_m",
        "species_latin",
        "taxon",
        "observed",
        "area_type",
        "in_listed_area",
        "relation",
        "distance_m",
        "overlap_pct",
    }
    assert all(set(p) <= allowed for p in props)
    assert len(props) == 14 + 39 + 7 + 18 + 36  # + species sites and compensation zones


async def test_nothing_near_gives_an_empty_collection(settings) -> None:
    deps, _ = make_deps(settings)
    far_away = mapping(box(24.70, 59.40, 24.71, 59.41))  # Tallinn: no fixtures there
    found = await lookup(far_away, deps)
    assert found is not None
    assert map_features(found) == {"type": "FeatureCollection", "features": []}
    result = summary(found, deps.settings)
    assert result["areas"] == [] and result["objects"] == []
    assert result["key_habitats"]["overlaps"] == result["key_habitats"]["nearby"] == 0
