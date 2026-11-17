"""list_property_stands against the fake WFS (spec 07 §7). Property 149838 has 3 units;
stands 1 and 2 are in two of them (docs/data-notes.md §2, "Several units at once")."""

import json
from datetime import UTC, date, datetime

import httpx
import pytest

from app.tools import forest_stands, property_stands
from app.tools.base import ToolDeps
from app.tools.units import Property
from tests.conftest import fixture_server, load_codes, make_wfs

UNITS = ["28401:001:0640", "35402:002:0664", "35402:003:0542"]  # property 149838
STAND_KEYS = {
    "cadastral_id",
    "stand",
    "area_ha",
    "main_species",
    "site_type",
    "site_class",
    "development_class",
    "mean_age",
    "height_m",
    "stocking_pct",
    "growing_stock_m3_ha",
    "ownership",
    "inventory_date",
    "inventory_older_than_10_years",
}


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch) -> None:
    monkeypatch.setattr(forest_stands, "today_utc", lambda: date(2026, 11, 13))


async def run(cadastral_id: object, settings, handler=fixture_server, **overrides):
    wfs, requests = make_wfs(handler)
    deps = ToolDeps(wfs=wfs, settings=settings.model_copy(update=overrides), codes=load_codes())
    output = await property_stands.run({"cadastral_id": cadastral_id}, deps)
    return output, requests


def filters(requests: list[httpx.Request]) -> list[str]:
    return [r.url.params.get("CQL_FILTER", "") for r in requests]


async def test_stands_of_every_unit_in_one_result(settings) -> None:
    output, requests = await run("35402:002:0664", settings)
    result = output.model_result

    assert result["property_id"] == "149838"
    assert result["cadastral_ids"] == UNITS
    assert "cadastral_id" not in result
    assert result["stand_count"] == 28
    assert result["by_unit"] == [
        {"cadastral_id": "28401:001:0640", "stand_count": 21, "area_ha": 27.88},
        {"cadastral_id": "35402:002:0664", "stand_count": 5, "area_ha": 3.8},
        {"cadastral_id": "35402:003:0542", "stand_count": 2, "area_ha": 0.6},
    ]
    assert all(set(s) - {"duplicate_name"} == STAND_KEYS for s in result["stands"])
    assert result["source"] == "Keskkonnaagentuur, metsaregister"
    assert "coordinates" not in json.dumps(result)
    stand_filter = filters(requests)[-1]
    assert stand_filter == f"katastri_nr IN ('{UNITS[0]}','{UNITS[1]}','{UNITS[2]}')"


async def test_the_same_name_in_two_units_is_not_a_duplicate(settings) -> None:
    output, _ = await run("35402:002:0664", settings)
    named_1 = [s for s in output.model_result["stands"] if s["stand"] == "1"]
    assert sorted(s["cadastral_id"] for s in named_1) == ["28401:001:0640", "35402:003:0542"]
    assert not any(s.get("duplicate_name") for s in output.model_result["stands"])


def test_the_same_name_in_one_unit_is_a_duplicate(settings) -> None:
    rows = [
        {"katastri_nr": "A", "kvartali_nr": None, "eraldise_nr": 13, "pindala": 1.0},
        {"katastri_nr": "A", "kvartali_nr": "-", "eraldise_nr": 13, "pindala": 2.0},
        {"katastri_nr": "B", "kvartali_nr": None, "eraldise_nr": 13, "pindala": 3.0},
    ]
    deps = ToolDeps(wfs=None, settings=settings, codes=load_codes())  # type: ignore[arg-type]
    stands = forest_stands.summary(rows, deps, per_unit=True)["stands"]
    flags = {(s["cadastral_id"], s["area_ha"]): s.get("duplicate_name") for s in stands}
    assert flags == {("A", 1.0): True, ("A", 2.0): True, ("B", 3.0): None}


async def test_a_unit_without_stands_is_in_by_unit(settings) -> None:
    def no_stands_on_0664(request: httpx.Request) -> httpx.Response:
        response = fixture_server(request)
        if request.url.params["typeNames"] == "metsaregister:eraldis":
            data = response.json()
            data["features"] = [
                f for f in data["features"] if f["properties"]["katastri_nr"] != UNITS[1]
            ]
            return httpx.Response(200, json=data)
        return response

    output, _ = await run("35402:002:0664", settings, handler=no_stands_on_0664)
    by_unit = output.model_result["by_unit"]
    assert by_unit[1] == {"cadastral_id": UNITS[1], "stand_count": 0, "area_ha": 0}
    assert output.model_result["stand_count"] == 23


async def test_truncation_across_units_keeps_the_largest(settings) -> None:
    output, _ = await run("35402:002:0664", settings, max_stands_in_result=5)
    result = output.model_result
    assert (result["stands_shown"], result["truncated"]) == (5, True)
    areas = [s["area_ha"] for s in result["stands"]]
    assert areas == sorted(areas, reverse=True)
    full, _ = await run("35402:002:0664", settings)
    all_areas = sorted((s["area_ha"] for s in full.model_result["stands"]), reverse=True)
    assert areas == all_areas[:5]


async def test_too_many_units(settings) -> None:
    output, requests = await run("35402:002:0664", settings, max_property_units=2)
    result = output.model_result
    assert result["too_many_units"] is True
    assert (result["property_id"], result["unit_count"]) == ("149838", 3)
    assert result["cadastral_ids"] == UNITS
    assert output.is_error is False and output.map == ()
    assert not any(f.startswith("katastri_nr") for f in filters(requests))


async def test_a_unit_without_a_property_is_list_forest_stands(settings) -> None:
    output, _ = await run("35402:003:0543", settings)
    wfs, _ = make_wfs(fixture_server)
    deps = ToolDeps(wfs=wfs, settings=settings, codes=load_codes())
    same = await forest_stands.run({"cadastral_id": "35402:003:0543"}, deps)
    result, expected = dict(output.model_result), dict(same.model_result)
    assert result.pop("fetched_at") and expected.pop("fetched_at")
    assert result == expected
    assert result["cadastral_id"] == "35402:003:0543"


async def test_a_property_without_any_stands(settings) -> None:
    output, _ = await run("20301:002:0962", settings)
    result = output.model_result
    assert result["stand_count"] == 0
    assert [u["stand_count"] for u in result["by_unit"]] == [0, 0, 0]
    assert output.map == () and output.citation is None


async def test_unit_not_found(settings) -> None:
    output, requests = await run("99999:999:9999", settings)
    assert output.model_result["found"] is False
    assert len(requests) == 1


@pytest.mark.parametrize(
    ("layer", "source"),
    [
        ("kataster:ky_kehtiv", "Maa- ja Ruumiamet, katastriregister"),
        ("metsaregister:eraldis", "Keskkonnaagentuur, metsaregister"),
    ],
)
async def test_service_failure(layer: str, source: str, settings) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["typeNames"] == layer:
            return httpx.Response(503)
        return fixture_server(request)

    output, _ = await run("35402:002:0664", settings, handler=handler)
    assert output.is_error is True
    assert output.model_result["error"] == "service_unavailable"
    assert output.model_result["source"] == source
    assert output.map == ()


async def test_invalid_id_is_rejected_without_a_request(settings) -> None:
    output, requests = await run("35402:002:0664' OR '1'='1", settings)
    assert output.model_result["error"] == "invalid_cadastral_id"
    assert requests == []


# --- Map ------------------------------------------------------------------------------------


async def test_the_units_are_drawn_with_their_stands(settings) -> None:
    output, _ = await run("35402:002:0664", settings)
    parcel, boundary, stands = output.map
    assert [u.layer for u in output.map] == ["parcel", "property", "stands"]
    assert {u.scope for u in output.map} == {"kinnistu:149838"}
    assert all(u.cadastral_id is None for u in output.map)
    assert [f["properties"]["cadastral_id"] for f in parcel.geojson["features"]] == UNITS
    assert boundary.geojson["features"][0]["geometry"]["type"] == "MultiPolygon"
    features = stands.geojson["features"]
    assert len(features) == 28
    assert {f["properties"]["cadastral_id"] for f in features} == set(UNITS)
    assert set(features[0]["properties"]) == {
        "stand",
        "main_species_code",
        "main_species",
        "area_ha",
        "cadastral_id",
    }


def test_no_stands_on_the_map_without_their_units() -> None:
    unit = {"properties": {"tunnus": UNITS[0]}, "geometry": None}  # no outline
    prop = Property("149838", [unit], datetime.now(UTC))
    polygons = {"type": "FeatureCollection", "features": [{"type": "Feature"}]}
    assert property_stands.stands_map(prop, polygons, draw_units=True) == ()
    # The map panel's checkbox: the units are drawn already.
    (stands,) = property_stands.stands_map(prop, polygons, draw_units=False)
    assert stands.layer == "stands"


async def test_citation_gives_the_inventory_years(settings) -> None:
    output, _ = await run("35402:002:0664", settings)
    assert output.citation is not None
    assert output.citation.detail and output.citation.detail.startswith("inventeeritud ")


def test_status_message() -> None:
    assert property_stands.status_message({}) == "Otsin kinnistu metsaeraldisi…"


async def test_by_property_number(settings) -> None:
    wfs, requests = make_wfs(fixture_server)
    deps = ToolDeps(wfs=wfs, settings=settings, codes=load_codes())
    output = await property_stands.run({"cadastral_id": "", "property_id": "149838"}, deps)
    by_unit, _ = await run("35402:002:0664", settings)

    assert filters(requests)[0] == "kinnistu='149838'"
    result, expected = dict(output.model_result), dict(by_unit.model_result)
    assert result.pop("fetched_at") and expected.pop("fetched_at")
    assert result == expected
    assert [u.layer for u in output.map] == ["parcel", "property", "stands"]


async def test_an_unknown_property_number_finds_no_stands(settings) -> None:
    wfs, requests = make_wfs(fixture_server)
    deps = ToolDeps(wfs=wfs, settings=settings, codes=load_codes())
    output = await property_stands.run({"cadastral_id": "", "property_id": "999999"}, deps)
    assert output.model_result["found"] is False
    assert output.model_result["property_id"] == "999999"
    assert len(requests) == 1


async def test_neither_number_is_rejected(settings) -> None:
    wfs, requests = make_wfs(fixture_server)
    deps = ToolDeps(wfs=wfs, settings=settings, codes=load_codes())
    output = await property_stands.run({"cadastral_id": "", "property_id": ""}, deps)
    assert output.model_result["error"] == "invalid_input"
    assert requests == []
