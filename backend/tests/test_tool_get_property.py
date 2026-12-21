"""get_property against the fake WFS (spec 07 §6.1). Fixtures: docs/data-notes.md §1.2."""

import json

import httpx
import pytest

from app.tools import geometry, get_property, notifications, protection, units
from app.tools.base import Citation, ToolDeps
from app.tools.geometry import union_outline
from tests.conftest import (
    fixture_server,
    is_eelis,
    is_land_lookup,
    is_teatis,
    load_codes,
    load_fixture,
    make_wfs,
    with_land_lookups,
)

SOURCE = "Maa- ja Ruumiamet, katastriregister"


async def run(cadastral_id: object, settings, handler=fixture_server, **overrides):
    """Run the tool; ``handler`` answers the cadastre, the saved fixtures EELIS and the forest
    notifications. Returns the
    output and the cadastre requests sent."""
    wfs, requests = make_wfs(with_land_lookups(handler))
    deps = ToolDeps(wfs=wfs, settings=settings.model_copy(update=overrides), codes=load_codes())
    output = await get_property.run({"cadastral_id": cadastral_id}, deps)
    return output, [r for r in requests if not is_land_lookup(r)]


def filters(requests: list[httpx.Request]) -> list[str]:
    """The cadastre requests' filters (the land lookups left out)."""
    return [r.url.params["CQL_FILTER"] for r in requests if not is_land_lookup(r)]


async def test_a_three_unit_property(settings) -> None:
    output, requests = await run("20301:002:0962", settings)
    result = dict(output.model_result)
    assert result.pop("fetched_at")
    assert result.pop("protection")["areas"]  # in full below
    assert result.pop("notifications")["count"] == 0  # none on it (below)
    assert result == {
        "found": True,
        "property_id": "641740",
        "names": ["Kõnnu"],
        "county": "Valga maakond",
        "municipalities": ["Tõrva vald"],
        "settlements": ["Pilpa küla", "Taagepera küla"],
        "unit_count": 3,
        "area_ha": 3.66,
        "land_cover_ha": {
            "forest": 0.22,
            "arable": 3.08,
            "grassland": None,  # no unit has any: stays null, not 0
            "yard": 0.18,
            "other": 0.17,
        },
        "ownership": ["Eraomand"],
        "units": [
            {
                "cadastral_id": "20301:002:0961",
                "settlement": "Taagepera küla",
                "area_ha": 0.22,
                "forest_ha": None,
                "land_use_purposes": [{"name": "Maatulundusmaa", "share_pct": 100}],
            },
            {
                "cadastral_id": "20301:002:0962",
                "settlement": "Pilpa küla",
                "area_ha": 1.41,
                "forest_ha": 0.22,
                "land_use_purposes": [{"name": "Maatulundusmaa", "share_pct": 100}],
            },
            {
                "cadastral_id": "20301:002:0963",
                "settlement": "Taagepera küla",
                "area_ha": 2.03,
                "forest_ha": None,
                "land_use_purposes": [{"name": "Maatulundusmaa", "share_pct": 100}],
            },
        ],
        "units_truncated": False,
        "last_changed": "2026-11-03",
        "source": SOURCE,
    }
    # The unit's property number, then the property's units with their outlines.
    assert filters(requests) == ["tunnus='20301:002:0962'", "kinnistu='641740'"]
    assert "propertyName" not in requests[1].url.params
    assert output.citations == (
        Citation(SOURCE, "muudetud 03.11.2026"),
        Citation("Keskkonnaagentuur, EELIS"),  # protection found near the property
    )


async def test_any_unit_gives_the_same_property(settings) -> None:
    first, _ = await run("20301:002:0961", settings)
    second, _ = await run("20301:002:0963", settings)
    assert first.model_result["units"] == second.model_result["units"]


async def test_distinct_names_and_the_latest_change(settings) -> None:
    output, _ = await run("35402:003:0127", settings)
    result = output.model_result
    assert result["property_id"] == "22627150"
    assert result["names"] == ["Ronnipõllu", "Ronnitare", "Ronnihüti"]
    assert result["last_changed"] == "2026-10-31"  # units changed 2026-10-27 and 10-31


async def test_units_are_cut_but_the_totals_cover_all(settings) -> None:
    output, _ = await run("20301:002:0962", settings, max_units_in_result=2)
    result = output.model_result
    assert [u["cadastral_id"] for u in result["units"]] == ["20301:002:0961", "20301:002:0962"]
    assert result["units_truncated"] is True
    assert (result["unit_count"], result["area_ha"]) == (3, 3.66)


async def test_a_unit_without_a_property(settings) -> None:
    output, requests = await run("35402:003:0543", settings)
    result = output.model_result
    assert result["property_id"] is None
    assert result["unit_count"] == 1
    assert [u["cadastral_id"] for u in result["units"]] == ["35402:003:0543"]
    assert len(requests) == 1
    # One unit: its own scope, no property boundary.
    (update,) = output.map
    assert (update.layer, update.scope, update.cadastral_id) == (
        "parcel",
        "ky:35402:003:0543",
        "35402:003:0543",
    )


async def test_unit_not_found(settings) -> None:
    output, requests = await run("99999:999:9999", settings)
    result = output.model_result
    assert result["found"] is False
    assert result["cadastral_id"] == "99999:999:9999"
    assert output.map == () and output.citations == ()
    assert len(requests) == 1


async def test_a_malformed_property_number_never_reaches_a_filter(settings) -> None:
    unit = load_fixture("kataster/ky_kehtiv_20301-002-0962.json")
    unit["features"][0]["properties"]["kinnistu"] = "641740' OR '1'='1"
    output, requests = await run(
        "20301:002:0962", settings, handler=lambda r: httpx.Response(200, json=unit)
    )
    assert output.model_result["property_id"] is None
    assert output.model_result["unit_count"] == 1
    assert len(requests) == 1


@pytest.mark.parametrize("bad", ["20301:002:096", "20301:002:0962' OR '1'='1", 20301002])
async def test_invalid_id_is_rejected_without_a_request(bad, settings) -> None:
    output, requests = await run(bad, settings)
    assert output.model_result["error"] == "invalid_cadastral_id"
    assert requests == []


async def test_service_failure(settings) -> None:
    output, _ = await run("20301:002:0962", settings, handler=lambda r: httpx.Response(503))
    assert output.is_error is True
    assert output.model_result["error"] == "service_unavailable"
    assert output.map == ()


async def test_geometry_and_admin_ids_stay_out_of_the_model_result(settings) -> None:
    output, _ = await run("20301:002:0962", settings)
    text = json.dumps(output.model_result)
    for leaked in ("coordinates", "maks_hind", "hkood", "ads_oid", "adob_id"):
        assert leaked not in text


# --- Map ------------------------------------------------------------------------------------


async def test_unit_outlines_and_the_property_boundary(settings) -> None:
    output, _ = await run("20301:002:0962", settings)
    parcel, boundary = output.map
    assert (parcel.layer, parcel.scope, parcel.cadastral_id) == ("parcel", "kinnistu:641740", None)
    assert [f["properties"] for f in parcel.geojson["features"]] == [
        {"cadastral_id": c, "name": "Kõnnu"}
        for c in ("20301:002:0961", "20301:002:0962", "20301:002:0963")
    ]
    assert (boundary.layer, boundary.scope) == ("property", "kinnistu:641740")
    (outline,) = boundary.geojson["features"]
    assert outline["properties"] == {"name": "Kõnnu", "unit_count": 3}
    # The three units don't touch (two villages).
    assert outline["geometry"]["type"] == "MultiPolygon"
    assert len(outline["geometry"]["coordinates"]) == 3


async def test_touching_units_make_one_polygon(settings) -> None:
    output, _ = await run("28401:001:0639", settings)
    _, boundary = output.map
    (outline,) = boundary.geojson["features"]
    assert outline["geometry"]["type"] == "Polygon"
    assert outline["properties"] == {"name": "Ronnipõllu / Ronnitare / Ronnihüti", "unit_count": 3}
    assert isinstance(outline["geometry"]["coordinates"][0][0], list)  # JSON lists, not tuples


async def test_a_failed_union_leaves_only_the_unit_outlines(
    settings, monkeypatch, app_logs
) -> None:
    def broken(parts):
        raise ValueError("TopologyException")

    monkeypatch.setattr(geometry, "unary_union", broken)
    output, _ = await run("20301:002:0962", settings)
    (parcel,) = output.map
    assert parcel.layer == "parcel" and len(parcel.geojson["features"]) == 3
    (record,) = app_logs("union_failed")
    assert "TopologyException" in record["error"]


def test_union_of_nothing_is_none() -> None:
    assert union_outline([]) is None
    assert union_outline([{"type": "Polygon", "coordinates": "nonsense"}]) is None


def test_status_message() -> None:
    assert get_property.status_message({"cadastral_id": "x"}) == "Otsin kinnistu katastriüksusi…"


# --- By property number ---------------------------------------------------------------------


async def run_input(tool_input: dict, settings):
    wfs, requests = make_wfs(fixture_server)
    deps = ToolDeps(wfs=wfs, settings=settings, codes=load_codes())
    return await get_property.run(tool_input, deps), requests


async def test_by_property_number_is_the_same_property(settings) -> None:
    by_number, requests = await run_input({"cadastral_id": "", "property_id": "641740"}, settings)
    by_unit, _ = await run("20301:002:0962", settings)

    assert filters(requests) == ["kinnistu='641740'"]
    result, expected = dict(by_number.model_result), dict(by_unit.model_result)
    # The fetch times (also the protection's and notifications') may fall in two seconds.
    for found in (result, expected):
        assert found.pop("fetched_at")
        for key in ("protection", "notifications"):
            found[key] = {k: v for k, v in found[key].items() if k != "fetched_at"}
    assert result == expected
    assert [u.layer for u in by_number.map] == ["parcel", "property"]
    assert by_number.citations == by_unit.citations


async def test_by_property_number_with_spaces_around(settings) -> None:
    output, _ = await run_input({"cadastral_id": "", "property_id": " 641740 "}, settings)
    assert output.model_result["property_id"] == "641740"


async def test_an_unknown_property_number(settings) -> None:
    output, requests = await run_input({"cadastral_id": "", "property_id": "999999"}, settings)
    assert output.is_error is False
    assert output.model_result["found"] is False
    assert output.model_result["property_id"] == "999999"
    assert "cadastral_id" not in output.model_result
    assert output.map == () and output.citations == ()
    assert len(requests) == 1


@pytest.mark.parametrize(
    "tool_input",
    [
        {"cadastral_id": "", "property_id": ""},
        {"cadastral_id": "20301:002:0962", "property_id": "641740"},
        {},
    ],
)
async def test_exactly_one_of_the_two_is_given(tool_input: dict, settings) -> None:
    output, requests = await run_input(tool_input, settings)
    assert output.is_error is True
    assert output.model_result["error"] == "invalid_input"
    assert requests == []


@pytest.mark.parametrize(
    "number", ["641740' OR '1'='1", "64174O", "12345678901", "6417-40", "٦٤١٧٤٠", 641740]
)
async def test_an_invalid_property_number_is_rejected_without_a_request(
    number: object, settings
) -> None:
    output, requests = await run_input({"cadastral_id": "", "property_id": number}, settings)
    assert output.is_error is True
    assert output.model_result["error"] == "invalid_property_id"
    assert requests == []


def test_schema_takes_either_number() -> None:
    schema = get_property.INPUT_SCHEMA
    assert schema["required"] == ["cadastral_id", "property_id"]
    assert set(schema["properties"]) == {"cadastral_id", "property_id"}


# --- Nature protection (spec 08 §6.2) ---------------------------------------------------------

EELIS = Citation("Keskkonnaagentuur, EELIS")


async def expected_protection(land_units: list[dict], settings) -> dict:
    """The lookup's own summary of the union of these units, without ``fetched_at``."""
    wfs, _ = make_wfs(fixture_server)
    deps = ToolDeps(wfs=wfs, settings=settings)
    land = union_outline([u["geometry"] for u in land_units])
    assert land is not None
    found = await protection.lookup(land, deps)
    assert found is not None
    result = protection.summary(found, settings)
    result.pop("fetched_at")
    return result


def without_time(result: dict) -> dict:
    result = dict(result)
    assert result.pop("fetched_at")
    return result


async def test_protection_of_the_whole_property(settings) -> None:
    output, _ = await run("20301:002:0962", settings)
    result = output.model_result["protection"]
    land = load_fixture("kataster/kinnistu_641740.json")["features"]
    assert without_time(result) == await expected_protection(land, settings)
    (park,) = [a for a in result["areas"] if a["relation"] == "overlaps"]
    assert (park["type"], park["name"], park["overlap_pct"]) == (
        "kaitsealune park",
        "Taagepera mõisa park",
        7.1,
    )
    assert output.citations[1:] == (EELIS,)


async def test_a_property_that_only_borders_protected_areas(settings) -> None:
    output, _ = await run("28401:001:0640", settings)
    relations = {a["name"]: a["relation"] for a in output.model_result["protection"]["areas"]}
    assert "overlaps" not in relations.values()
    assert relations["Ahja jõe hoiuala"] == relations["Hilba jõe hoiuala"] == "borders"
    assert output.citations[1:] == (EELIS,)


async def test_the_union_is_computed_once(settings, monkeypatch) -> None:
    calls = []

    def counting(geometries):
        calls.append(len(geometries))
        return union_outline(geometries)

    monkeypatch.setattr(units, "union_outline", counting)
    output, _ = await run("20301:002:0962", settings)
    assert calls == [3]  # for the map's boundary and the protection lookup
    assert [u.layer for u in output.map] == ["parcel", "property"]
    assert output.model_result["protection"]["areas"]


async def test_a_unit_without_a_property_gets_its_own_protection(settings) -> None:
    output, _ = await run("35402:003:0543", settings)
    unit = load_fixture("kataster/ky_kehtiv_35402-003-0543.json")["features"]
    result = output.model_result["protection"]
    assert without_time(result) == await expected_protection(unit, settings)


async def test_nothing_near_gives_an_empty_summary_and_no_citation(settings) -> None:
    output, _ = await run("35402:003:0780", settings)
    result = output.model_result["protection"]
    assert output.model_result["property_id"] == "268738"
    assert (result["areas"], result["objects"], result["key_habitats"]["nearby"]) == ([], [], 0)
    assert [c.source for c in output.citations] == [SOURCE]


async def test_too_many_units_skips_the_lookup(settings) -> None:
    wfs, requests = make_wfs(fixture_server)
    deps = ToolDeps(wfs=wfs, settings=settings.model_copy(update={"max_property_units": 2}))
    output = await get_property.run({"cadastral_id": "20301:002:0962", "property_id": ""}, deps)
    assert output.model_result["protection"] == {"skipped": "too_many_units"}
    assert not any(is_eelis(r) for r in requests)
    assert [c.source for c in output.citations] == [SOURCE]
    assert [u.layer for u in output.map] == ["parcel", "property"]


async def test_a_failed_union_leaves_protection_null(settings, monkeypatch) -> None:
    def broken(parts):
        raise ValueError("TopologyException")

    monkeypatch.setattr(geometry, "unary_union", broken)
    wfs, requests = make_wfs(fixture_server)
    output = await get_property.run(
        {"cadastral_id": "20301:002:0962", "property_id": ""}, ToolDeps(wfs=wfs, settings=settings)
    )
    assert output.model_result["protection"] is None
    assert not any(is_eelis(r) for r in requests)
    assert [c.source for c in output.citations] == [SOURCE]


async def test_eelis_down_leaves_the_cadastre_data(settings) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503) if is_eelis(request) else fixture_server(request)

    wfs, _ = make_wfs(handler)
    output = await get_property.run(
        {"cadastral_id": "20301:002:0962", "property_id": ""}, ToolDeps(wfs=wfs, settings=settings)
    )
    assert output.is_error is False
    assert (output.model_result["unit_count"], output.model_result["area_ha"]) == (3, 3.66)
    assert output.model_result["protection"] == protection.unavailable()
    assert [c.source for c in output.citations] == [SOURCE]
    assert [u.layer for u in output.map] == ["parcel", "property"]


async def test_aneli_by_property_number(settings) -> None:
    output, _ = await run_input({"cadastral_id": "", "property_id": "2333908"}, settings)
    result = output.model_result

    assert result["property_id"] == "2333908"
    assert result["unit_count"] == 1
    land = load_fixture("kataster/kinnistu_2333908.json")["features"]
    assert without_time(result["protection"]) == await expected_protection(land, settings)
    protection_ = result["protection"]
    (zone,) = protection_["compensation_zones"]
    assert zone["in_listed_area"] is False
    assert zone["overlap_pct"] == pytest.approx(13.1, abs=0.2)
    assert [s["species"] for s in protection_["species"]] == [
        "väike-kärbsenäpp",
        "harilik kopsusamblik",
    ]
    assert output.citations[1:] == (EELIS,)


# --- Forest notifications (spec 13 §6.2) ------------------------------------------------------

METSAREGISTER = Citation("Keskkonnaagentuur, metsaregister")


async def expected_notifications(land_units: list[dict], settings) -> dict:
    """The lookup's own summary of the union of these units, without ``fetched_at``."""
    wfs, _ = make_wfs(fixture_server)
    land = union_outline([u["geometry"] for u in land_units])
    assert land is not None
    found = await notifications.lookup(land, land_units, ToolDeps(wfs=wfs, settings=settings))
    assert found is not None
    result = notifications.summary(found, settings)
    result.pop("fetched_at")
    return result


async def test_notifications_of_the_whole_property(settings) -> None:
    # From a unit without notifications of its own: the property's are on 86301:004:0446.
    output, _ = await run("86301:004:0445", settings)
    result = output.model_result
    keys = list(result)
    assert keys[keys.index("protection") + 1] == "notifications"
    land = load_fixture("kataster/kinnistu_855106.json")["features"]
    assert without_time(result["notifications"]) == await expected_notifications(land, settings)
    found = result["notifications"]
    assert (found["count"], found["area_ha"], found["volume_missing"]) == (6, 6.53, 6)
    assert {i["cadastral_id"] for i in found["items"]} == {"86301:004:0446"}
    assert not any("filed_for" in i for i in found["items"])
    assert output.citations[1:] == (METSAREGISTER,)
    assert [u.layer for u in output.map] == ["parcel", "property"]


async def test_notifications_filed_for_a_former_unit(settings) -> None:
    output, _ = await run_input({"cadastral_id": "", "property_id": "26056050"}, settings)
    items = output.model_result["notifications"]["items"]
    assert len(items) == 5
    assert {(i["cadastral_id"], i["filed_for"]) for i in items} == {
        ("66801:001:2757", "65402:002:0100")
    }


async def test_a_property_without_notifications(settings) -> None:
    output, _ = await run("20301:002:0962", settings)
    result = output.model_result["notifications"]
    assert (result["count"], result["by_work_type"], result["valid_until"]) == (0, [], None)
    assert METSAREGISTER not in output.citations


async def test_too_many_units_skips_the_notifications(settings) -> None:
    wfs, requests = make_wfs(fixture_server)
    deps = ToolDeps(wfs=wfs, settings=settings.model_copy(update={"max_property_units": 2}))
    output = await get_property.run({"cadastral_id": "86301:004:0446", "property_id": ""}, deps)
    assert output.model_result["notifications"] == {"skipped": "too_many_units"}
    assert not any(is_teatis(r) for r in requests)
    assert [c.source for c in output.citations] == [SOURCE]


async def test_a_failed_union_leaves_notifications_null(settings, monkeypatch) -> None:
    def broken(parts):
        raise ValueError("TopologyException")

    monkeypatch.setattr(geometry, "unary_union", broken)
    wfs, requests = make_wfs(fixture_server)
    output = await get_property.run(
        {"cadastral_id": "86301:004:0446", "property_id": ""}, ToolDeps(wfs=wfs, settings=settings)
    )
    assert output.model_result["notifications"] is None
    assert not any(is_teatis(r) for r in requests)
    assert [c.source for c in output.citations] == [SOURCE]


async def test_the_forest_register_down_leaves_the_rest(settings) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503) if is_teatis(request) else fixture_server(request)

    wfs, _ = make_wfs(handler)
    output = await get_property.run(
        {"cadastral_id": "86301:004:0446", "property_id": ""}, ToolDeps(wfs=wfs, settings=settings)
    )
    assert output.is_error is False
    assert output.model_result["unit_count"] == 3
    assert output.model_result["notifications"] == notifications.unavailable()
    assert "error" not in output.model_result["protection"]
    assert [c.source for c in output.citations] == [SOURCE]
    assert [u.layer for u in output.map] == ["parcel", "property"]
