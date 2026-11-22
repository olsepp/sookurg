"""The forest notification lookup (spec 13 §5): the row mapping, on the land or not on
hand-made shapes, and the samples against the saved ``teatis`` responses
(docs/data-notes.md §7)."""

import json
import math
from datetime import date

import httpx
import pytest
from shapely.geometry import box, mapping

from app.tools import forest_stands
from app.tools.base import ToolDeps
from app.tools.geometry import union_outline
from app.tools.notifications import (
    FIELDS,
    for_tool,
    lookup,
    map_features,
    notification,
    summary,
    unavailable,
)
from tests.conftest import collection, fixture_server, load_codes, load_fixture, make_wfs

TODAY = date(2026, 11, 22)  # the day the fixtures were saved
M_LON = 1 / (111_320 * math.cos(math.radians(58.0025)))  # one metre in degrees of longitude


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(forest_stands, "today_utc", lambda: TODAY)


def make_deps(settings, handler=fixture_server, **overrides) -> tuple[ToolDeps, list]:
    wfs, requests = make_wfs(handler)
    deps = ToolDeps(wfs=wfs, settings=settings.model_copy(update=overrides), codes=load_codes())
    return deps, requests


def unit(cadastral_id: str) -> dict:
    name = f"kataster/ky_kehtiv_{cadastral_id.replace(':', '-')}.json"
    return load_fixture(name)["features"][0]


def property_units(property_id: str) -> list[dict]:
    return load_fixture(f"kataster/kinnistu_{property_id}.json")["features"]


def boundary(units: list[dict]) -> dict:
    land = union_outline([u["geometry"] for u in units])
    assert land is not None
    return land


async def sample(units: list[dict], settings, **overrides) -> tuple[dict, dict]:
    """The model summary and the map features for a unit or a property."""
    deps, _ = make_deps(settings, **overrides)
    land = units[0]["geometry"] if len(units) == 1 else boundary(units)
    found = await lookup(land, units, deps)
    assert found is not None
    return summary(found, deps.settings), map_features(found)


# --- One row --------------------------------------------------------------------------------


def row(**props) -> dict:
    base = {
        "teatise_nr": "50001248681",
        "katastri_nr": "86301:004:0446",
        "kvartali_nr": None,
        "eraldise_nr": 7,
        "pindala": 0.58,
        "too_kood": "LR",
        "raiutav_maht": 398,
        "otsus_kinnitatud_kp": "2026-10-13T08:39:41.678Z",
        "kehtiv_kuni": "2028-10-12Z",
    }
    return {"type": "Feature", "geometry": None, "properties": base | props}


def test_a_row_becomes_a_notification() -> None:
    item = notification(row(), "86301:004:0446").entry()

    assert item == {
        "number": "50001248681",
        "cadastral_id": "86301:004:0446",
        "stand": "7",
        "work_type": "lageraie",
        "area_ha": 0.58,
        "volume_m3": 398,
        "decided": "2026-10-13",
        "valid_until": "2028-10-12",
    }


def test_a_stand_with_a_quarter_is_named_as_the_stand_tools_do() -> None:
    assert notification(row(kvartali_nr="HA160", eraldise_nr=15), None).stand == "HA160-15"


def test_stand_number_0_is_no_stand() -> None:
    item = notification(row(too_kood="TR", eraldise_nr=0), "50403:002:0730")

    assert item.stand is None
    assert item.work_type == "trassiraie"
    assert item.group == "other"


def test_stand_numbers_of_900_and_up_are_shown_as_given() -> None:
    item = notification(row(too_kood="RD", kvartali_nr="DH127", eraldise_nr=902), None)

    assert item.stand == "DH127-902"
    assert item.work_type == "raadamine"


@pytest.mark.parametrize(
    ("code", "name", "group"),
    [
        ("LR", "lageraie", "clear_cut"),
        ("AR", "aegjärkne raie", "regeneration"),
        ("HL", "häilraie", "regeneration"),
        ("VE", "veeriraie", "regeneration"),
        ("VR", "valikraie", "regeneration"),
        ("HR", "harvendusraie", "tending"),
        ("SR", "sanitaarraie", "tending"),
        ("KR", "kujundusraie", "other"),
        ("TR", "trassiraie", "other"),
        ("RD", "raadamine", "other"),
        ("XX", "XX", "other"),  # unknown: the code itself
    ],
)
def test_work_types_and_their_groups(code: str, name: str, group: str) -> None:
    item = notification(row(too_kood=code), None)

    assert (item.work_code, item.work_type, item.group) == (code, name, group)


def test_a_missing_volume_is_null_not_0() -> None:
    assert notification(row(raiutav_maht=None), None).volume_m3 is None
    assert notification(row(raiutav_maht=398.4), None).volume_m3 == 398


@pytest.mark.parametrize(
    ("moment", "day"),
    [
        ("2026-11-17T22:30:00.000Z", "2026-11-18"),  # winter, UTC+2
        ("2026-11-17T21:59:59.000Z", "2026-11-17"),
        ("2026-06-30T21:30:00.000Z", "2026-07-01"),  # summer, UTC+3
        ("2026-06-30T20:59:00.000Z", "2026-06-30"),
        ("2026-10-13Z", "2026-10-13"),  # a date only: as given
        (None, None),
    ],
)
def test_the_decision_date_is_in_estonian_time(moment: str | None, day: str | None) -> None:
    assert notification(row(otsus_kinnitatud_kp=moment), None).decided == day


def test_filed_for_only_when_the_number_differs() -> None:
    same = notification(row(), "86301:004:0446")
    former = notification(row(katastri_nr="65402:002:0100"), "66801:001:2757")

    assert same.filed_for is None
    assert "filed_for" not in same.entry()
    assert former.filed_for == "65402:002:0100"
    assert former.entry()["filed_for"] == "65402:002:0100"


# --- On the land: hand-made shapes ------------------------------------------------------------

UNIT_A = box(24.000, 58.000, 24.005, 58.005)  # about 295 × 553 m
UNIT_B = box(24.005, 58.000, 24.010, 58.005)
LAND = UNIT_A.union(UNIT_B)


def cadastre_unit(cadastral_id: str, shape) -> dict:
    return {"type": "Feature", "geometry": mapping(shape), "properties": {"tunnus": cadastral_id}}


def rows_server(shapes: dict[str, object], **props) -> object:
    """A forest register that answers every teatis request with these rows (number: shape)."""

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.params["typeNames"] == "metsaregister:teatis"
        features = [
            row(teatise_nr=number, **props) | {"geometry": mapping(shape), "id": number}
            for number, shape in shapes.items()
        ]
        return httpx.Response(200, json=collection(features))

    return handler


async def numbers_on(land, units: list[dict], shapes: dict, settings, **props) -> list[str]:
    deps, _ = make_deps(settings, rows_server(shapes, **props))
    found = await lookup(mapping(land), units, deps)
    assert found is not None
    return [n.number for n in found.items]


async def test_rows_on_the_land_are_kept_and_neighbours_dropped(settings) -> None:
    shapes = {
        "inside": box(24.002, 58.001, 24.004, 58.002),
        "partly": box(24.008, 58.001, 24.015, 58.002),  # half on the land
        "neighbour": box(24.010, 58.000, 24.020, 58.005),  # shares the boundary
        "sliver": box(24.010 - 3 * M_LON, 58.000, 24.020, 58.005),  # 3 m into the land
        "deeper": box(24.010 - 8 * M_LON, 58.000, 24.020, 58.005),  # 8 m into the land
        "outside": box(24.030, 58.000, 24.040, 58.005),
    }
    units = [cadastre_unit("1:1:1", UNIT_A), cadastre_unit("1:1:2", UNIT_B)]

    kept = await numbers_on(LAND, units, shapes, settings)

    assert sorted(kept) == ["deeper", "inside", "partly"]


async def test_a_row_goes_to_the_unit_it_overlaps_most(settings) -> None:
    shapes = {"mostly_b": box(24.003, 58.001, 24.009, 58.002)}  # 2/6 in A, 4/6 in B
    units = [cadastre_unit("1:1:1", UNIT_A), cadastre_unit("1:1:2", UNIT_B)]
    deps, _ = make_deps(settings, rows_server(shapes, katastri_nr="1:1:1"))

    found = await lookup(mapping(LAND), units, deps)

    assert found is not None
    (item,) = found.items
    assert item.cadastral_id == "1:1:2"
    assert item.filed_for == "1:1:1"


async def test_a_unit_takes_every_row_on_it(settings) -> None:
    shapes = {"a": box(24.001, 58.001, 24.002, 58.002)}
    deps, _ = make_deps(settings, rows_server(shapes, katastri_nr="9:9:9"))

    found = await lookup(mapping(UNIT_A), [cadastre_unit("1:1:1", UNIT_A)], deps)

    assert found is not None
    assert [(n.cadastral_id, n.filed_for) for n in found.items] == [("1:1:1", "9:9:9")]


@pytest.mark.parametrize(
    ("valid_until", "kept"),
    [("2026-11-21Z", False), ("2026-11-22Z", True), ("2026-11-23Z", True)],
)
async def test_a_row_valid_until_yesterday_is_dropped(settings, valid_until, kept) -> None:
    shapes = {"a": box(24.001, 58.001, 24.002, 58.002)}

    numbers = await numbers_on(
        UNIT_A, [cadastre_unit("1:1:1", UNIT_A)], shapes, settings, kehtiv_kuni=valid_until
    )

    assert numbers == (["a"] if kept else [])


async def test_the_order_is_by_unit_then_stand_then_number(settings) -> None:
    rows = [
        ("n5", UNIT_B, None, 1),
        ("n4", UNIT_A, None, 0),  # no stand: last in its unit
        ("n3", UNIT_A, "HA2", 1),
        ("n2", UNIT_A, "HA1", 10),
        ("n1", UNIT_A, "HA1", 9),
        ("n0", UNIT_A, "HA1", 9),
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        features = [
            row(teatise_nr=nr, kvartali_nr=quarter, eraldise_nr=stand)
            | {"geometry": mapping(shape.buffer(-0.0005))}
            for nr, shape, quarter, stand in rows
        ]
        return httpx.Response(200, json=collection(features))

    units = [cadastre_unit("1:1:1", UNIT_A), cadastre_unit("1:1:2", UNIT_B)]
    deps, _ = make_deps(settings, handler)
    found = await lookup(mapping(LAND), units, deps)

    assert found is not None
    assert [n.number for n in found.items] == ["n0", "n1", "n2", "n3", "n4", "n5"]


async def test_land_without_an_area_is_none(settings) -> None:
    deps, requests = make_deps(settings)
    line = {"type": "LineString", "coordinates": [[24.0, 58.0], [24.1, 58.1]]}

    assert await lookup(line, [], deps) is None
    assert await for_tool(None, [], deps) == (None, False)
    assert requests == []


# --- The request ------------------------------------------------------------------------------


async def test_the_request_asks_for_the_land_box_and_the_fields(settings) -> None:
    deps, requests = make_deps(settings)
    units = property_units("855106")

    await lookup(boundary(units), units, deps)

    (request,) = requests
    params = request.url.params
    assert params["typeNames"] == "metsaregister:teatis"
    assert params["CQL_FILTER"] == "BBOX(shape,23.732249,58.423332,23.810633,58.462846,'EPSG:4326')"
    assert params["propertyName"] == ",".join(FIELDS)
    assert "otsuse_pohjendus" not in params["propertyName"]
    assert str(request.url).startswith(settings.forest_wfs_url)


async def test_the_same_land_hits_the_cache(settings) -> None:
    deps, requests = make_deps(settings)
    units = property_units("855106")

    await lookup(boundary(units), units, deps)
    await lookup(boundary(units), units, deps)

    assert len(requests) == 1


# --- The samples ------------------------------------------------------------------------------


async def test_property_855106(settings) -> None:
    result, features = await sample(property_units("855106"), settings)

    assert result["count"] == 6
    assert result["area_ha"] == 6.53
    assert result["volume_m3"] == 0
    assert result["volume_missing"] == 6
    assert result["by_work_type"] == [
        {"work_type": "harvendusraie", "count": 1, "area_ha": 2.77},
        {"work_type": "sanitaarraie", "count": 2, "area_ha": 2.05},
        {"work_type": "lageraie", "count": 2, "area_ha": 1.42},
        {"work_type": "aegjärkne raie", "count": 1, "area_ha": 0.29},
    ]
    assert result["valid_until"] == {"first": "2028-10-12", "last": "2028-10-13"}
    assert result["items_truncated"] is False
    assert result["source"] == "Keskkonnaagentuur, metsaregister"
    items = result["items"]
    assert {i["cadastral_id"] for i in items} == {"86301:004:0446"}
    assert not any("filed_for" in i for i in items)
    assert [i["stand"] for i in items] == ["2", "3", "4", "7", "8", "10"]
    assert items[0] == {
        "number": "50001248941",
        "cadastral_id": "86301:004:0446",
        "stand": "2",
        "work_type": "harvendusraie",
        "area_ha": 2.77,
        "volume_m3": None,
        "decided": "2026-10-14",
        "valid_until": "2028-10-13",
    }
    # None of the 60-odd neighbours' rows in the box
    assert len(features["features"]) == 6


async def test_unit_86301_004_0446_on_its_own(settings) -> None:
    result, _ = await sample([unit("86301:004:0446")], settings)

    assert result["count"] == 6


@pytest.mark.parametrize("cadastral_id", ["86301:004:0445", "86301:004:0447"])
async def test_the_other_units_of_855106_have_none(settings, cadastral_id: str) -> None:
    units = [u for u in property_units("855106") if u["properties"]["tunnus"] == cadastral_id]

    result, _ = await sample(units, settings)

    assert result["count"] == 0


async def test_property_26056050_finds_rows_filed_for_the_former_unit(settings) -> None:
    result, _ = await sample(property_units("26056050"), settings)

    assert result["count"] == 5
    assert {(i["cadastral_id"], i["filed_for"]) for i in result["items"]} == {
        ("66801:001:2757", "65402:002:0100")
    }
    assert sorted(i["work_type"] for i in result["items"]) == ["lageraie"] * 4 + ["sanitaarraie"]


async def test_unit_18803_003_0119_has_13_clear_cuts_with_volumes(settings) -> None:
    result, _ = await sample([unit("18803:003:0119")], settings)

    assert result["count"] == 13
    assert result["by_work_type"] == [{"work_type": "lageraie", "count": 13, "area_ha": 23.29}]
    assert result["volume_missing"] == 0
    assert result["volume_m3"] == 4148
    assert all(i["stand"].startswith(("HA160-", "HA162-")) for i in result["items"])
    assert result["items"][0]["stand"] == "HA160-1"
    assert result["valid_until"] == {"first": "2026-11-25", "last": "2028-09-09"}


async def test_trassiraie_strips_have_no_stand(settings) -> None:
    result, _ = await sample([unit("50403:002:0730")], settings)

    strips = [i for i in result["items"] if i["work_type"] == "trassiraie"]
    assert len(strips) == 3
    assert all(i["stand"] is None for i in strips)
    assert [i["work_type"] for i in result["items"]][-3:] == ["trassiraie"] * 3  # last


async def test_clearing_rows_keep_their_stand_numbers(settings) -> None:
    result, features = await sample([unit("32101:001:0120")], settings)

    assert [(i["work_type"], i["stand"]) for i in result["items"]] == [
        ("raadamine", "DH127-901"),
        ("raadamine", "DH127-902"),
    ]
    assert {f["properties"]["group"] for f in features["features"]} == {"other"}


@pytest.mark.parametrize(
    "units",
    [
        lambda: [unit("21401:001:0123")],
        lambda: [unit("10501:001:0003")],
        lambda: property_units("149838"),
        lambda: property_units("641740"),
    ],
)
async def test_the_earlier_samples_have_none(settings, units) -> None:
    result, features = await sample(units(), settings)

    assert result == result | {
        "count": 0,
        "area_ha": 0,
        "volume_m3": 0,
        "volume_missing": 0,
        "by_work_type": [],
        "valid_until": None,
        "items": [],
        "items_truncated": False,
    }
    assert features == {"type": "FeatureCollection", "features": []}


async def test_the_cap_lists_fewer_items_but_counts_them_all(settings) -> None:
    result, _ = await sample(property_units("855106"), settings, max_notifications=2)

    assert len(result["items"]) == 2
    assert result["items_truncated"] is True
    assert result["count"] == 6
    assert result["area_ha"] == 6.53
    assert sum(e["count"] for e in result["by_work_type"]) == 6


async def test_a_large_state_unit_is_capped_at_30(settings) -> None:
    result, features = await sample([unit("27701:005:0680")], settings)

    assert result["count"] == 87
    assert len(result["items"]) == 30
    assert result["items_truncated"] is True
    assert {e["work_type"]: e["count"] for e in result["by_work_type"]} == {
        "kujundusraie": 70,
        "harvendusraie": 15,
        "lageraie": 2,
    }
    assert len(features["features"]) == 87


async def test_the_summary_has_no_geometry_codes_or_decision(settings) -> None:
    result, _ = await sample(property_units("855106"), settings)

    text = json.dumps(result)
    for key in ("coordinates", "work_code", "sys_id", "otsus", "too_kood", "geometry"):
        assert key not in text


async def test_map_features_carry_the_keys_and_the_group(settings) -> None:
    _, features = await sample(property_units("855106"), settings)

    stand_7 = next(f for f in features["features"] if f["properties"]["stand"] == "7")
    assert stand_7["geometry"]["type"] == "MultiPolygon"
    assert stand_7["properties"] == {
        "number": "50001248681",
        "cadastral_id": "86301:004:0446",
        "stand": "7",
        "work_type": "lageraie",
        "area_ha": 0.58,
        "volume_m3": None,
        "decided": "2026-10-13",
        "valid_until": "2028-10-12",
        "work_code": "LR",
        "group": "clear_cut",
    }
    groups = {f["properties"]["work_code"]: f["properties"]["group"] for f in features["features"]}
    assert groups == {"LR": "clear_cut", "AR": "regeneration", "HR": "tending", "SR": "tending"}


# --- A failed service -------------------------------------------------------------------------


def down(request: httpx.Request) -> httpx.Response:
    return httpx.Response(503)


async def test_a_failed_request_fails_the_lookup(settings) -> None:
    from app.wfs.client import WfsError

    deps, _ = make_deps(settings, down)
    units = property_units("855106")

    with pytest.raises(WfsError):
        await lookup(boundary(units), units, deps)


async def test_for_tool_gives_unavailable_when_the_service_fails(settings) -> None:
    deps, _ = make_deps(settings, down)
    units = property_units("855106")

    assert await for_tool(boundary(units), units, deps) == (unavailable(), False)
    assert unavailable() == {
        "error": "service_unavailable",
        "message": "The forest register service did not respond.",
        "source": "Keskkonnaagentuur, metsaregister",
    }


async def test_for_tool_flags_found_notifications(settings) -> None:
    deps, _ = make_deps(settings)
    found_units = property_units("855106")
    none_units = [unit("21401:001:0123")]

    found, flag = await for_tool(boundary(found_units), found_units, deps)
    empty, no_flag = await for_tool(none_units[0]["geometry"], none_units, deps)

    assert (found["count"], flag) == (6, True)
    assert (empty["count"], no_flag) == (0, False)
