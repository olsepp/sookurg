import json
import re
from datetime import date

import httpx
import pytest

from app.codes import CodeLists
from app.tools import forest_stands
from app.tools.base import Citation, ToolDeps
from tests.conftest import fixture_server, load_codes, load_fixture, make_wfs

TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
STATE = "21401:001:0123"  # state forest, 255 stands with quarters
PRIVATE = "10501:001:0003"  # private person, 7 stands without quarters, sparse fields
DUPLICATE = "30101:001:0044"  # stand number 13 twice
NO_STANDS = "20301:001:0027"
STAND_KEYS = {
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


async def run(cadastral_id: object, settings, handler=fixture_server, codes=None):
    wfs, requests = make_wfs(handler)
    deps = ToolDeps(wfs=wfs, settings=settings, codes=codes or load_codes())
    output = await forest_stands.run({"cadastral_id": cadastral_id}, deps)
    return output, requests


def by_name(result: dict) -> dict[str, list[dict]]:
    names: dict[str, list[dict]] = {}
    for stand in result["stands"]:
        names.setdefault(stand["stand"], []).append(stand)
    return names


async def test_state_parcel_summary_covers_all_stands(settings) -> None:
    output, requests = await run(STATE, settings)

    assert output.is_error is False
    result = output.model_result
    assert result["cadastral_id"] == STATE
    assert result["stand_count"] == 255
    assert result["total_area_ha"] == 509.55
    assert result["area_by_main_species_ha"] == {"mänd": 505.55, "kask": 4.0}
    assert list(result["area_by_main_species_ha"]) == ["mänd", "kask"]  # largest first
    assert result["oldest_inventory"] == "2012-01-01"
    assert result["newest_inventory"] == "2022-12-01"
    assert result["source"] == "Keskkonnaagentuur, metsaregister"
    assert TIMESTAMP.match(result["fetched_at"])

    request, unit_request = requests  # codes were already loaded
    # The unit's outline, drawn with its stands, after the stands.
    assert unit_request.url.params["CQL_FILTER"] == "tunnus='21401:001:0123'"
    assert str(request.url).startswith(settings.forest_wfs_url)
    assert request.url.params["typeNames"] == "metsaregister:eraldis"
    assert request.url.params["CQL_FILTER"] == "katastri_nr='21401:001:0123'"
    assert request.url.params["srsName"] == "EPSG:4326"


async def test_size_cap_keeps_the_largest_stands(settings) -> None:
    output, _ = await run(STATE, settings)
    result = output.model_result

    assert settings.max_stands_in_result == 60
    assert result["stands_shown"] == 60
    assert len(result["stands"]) == 60
    assert result["truncated"] is True
    areas = [s["area_ha"] for s in result["stands"]]
    assert areas == sorted(areas, reverse=True)
    assert result["stands"][0]["stand"] == "SJ289-3"
    assert result["stands"][0]["area_ha"] == 17.17
    # Nothing left out is larger than what is shown.
    all_areas = sorted((f["properties"]["pindala"] for f in fixture_stands(STATE)), reverse=True)
    assert areas == [round(a, 2) for a in all_areas[:60]]


async def test_no_truncation_when_under_the_cap(settings) -> None:
    settings.max_stands_in_result = 300
    output, _ = await run(STATE, settings)
    assert output.model_result["stands_shown"] == 255
    assert output.model_result["truncated"] is False


async def test_stand_mapping(settings) -> None:
    settings.max_stands_in_result = 300
    output, _ = await run(STATE, settings)

    (stand,) = by_name(output.model_result)["SJ286-14"]
    assert stand == {
        "stand": "SJ286-14",
        "area_ha": 1.1,
        "main_species": "mänd",
        "site_type": "sambliku",
        "site_class": "4",
        "development_class": "keskealine mets",
        "mean_age": 98,
        "height_m": 17.5,
        "stocking_pct": {"storey_1": 48, "storey_2": 0},
        "growing_stock_m3_ha": {"storey_1": 125, "storey_2": 0},
        "ownership": "Riigiomand",
        "inventory_date": "2012-01-01",
        "inventory_older_than_10_years": True,
    }


async def test_every_stand_has_every_field_and_nothing_else(settings) -> None:
    for cadastral_id in (STATE, PRIVATE):
        output, _ = await run(cadastral_id, settings)
        for stand in output.model_result["stands"]:
            assert set(stand) == STAND_KEYS


async def test_geometry_stays_out_of_the_model_result(settings) -> None:
    output, _ = await run(STATE, settings)

    serialized = json.dumps(output.model_result, ensure_ascii=False)
    for leaked in ("coordinates", "1688553", "sys_id", "tagavara_y", "tuleohu", "puude_arv"):
        assert leaked not in serialized
    # The polygons are kept separately, for the map: with the stand name, main species and area.
    # Stands never show without their unit: its outline comes first.
    parcel, update = output.map
    assert (parcel.layer, parcel.scope) == ("parcel", update.scope)
    assert parcel.geojson["features"][0]["properties"] == {"cadastral_id": STATE}
    assert update.scope == f"ky:{update.cadastral_id}"
    assert (update.layer, update.cadastral_id, update.highlight) == ("stands", STATE, None)
    assert update.geojson["type"] == "FeatureCollection"
    features = update.geojson["features"]
    assert len(features) == 255
    assert all(set(f) == {"type", "geometry", "properties"} for f in features)
    assert all(
        set(f["properties"]) == {"stand", "main_species_code", "main_species", "area_ha"}
        for f in features
    )
    by_stand = {f["properties"]["stand"]: f["properties"] for f in features}
    assert by_stand["SJ286-14"] == {
        "stand": "SJ286-14",
        "main_species_code": "MA",
        "main_species": "mänd",
        "area_ha": 1.1,
    }
    assert all(f["geometry"]["type"] == "MultiPolygon" for f in features)


async def test_stands_without_geometry_are_left_off_the_map(settings) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        data = json.loads(fixture_server(request).content)
        if request.url.params["typeNames"] == "metsaregister:eraldis":
            data["features"][0]["geometry"] = None
        return httpx.Response(200, json=data)

    output, _ = await run(PRIVATE, settings, handler=handler)
    assert output.model_result["stand_count"] == 7  # still counted for the model
    parcel, stands = output.map
    assert len(stands.geojson["features"]) == 6


async def test_no_stands_on_the_map_without_their_unit(settings) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["typeNames"] == "kataster:ky_kehtiv":
            return httpx.Response(503)
        return fixture_server(request)

    output, _ = await run(PRIVATE, settings, handler=handler)
    assert output.is_error is False
    assert output.model_result["stand_count"] == 7  # the model still gets the stands
    assert output.map == ()


async def test_private_stands_are_named_by_number_and_keep_nulls(settings) -> None:
    output, _ = await run(PRIVATE, settings)
    result = output.model_result

    assert result["stand_count"] == 7
    assert result["truncated"] is False
    assert sorted(s["stand"] for s in result["stands"]) == ["1", "2", "3", "4", "5", "6", "7"]
    (stand,) = by_name(result)["4"]
    assert stand["area_ha"] == 3.2
    assert stand["main_species"] == "kask"
    assert stand["ownership"] == "Eraomand, füüsiline isik"
    assert stand["stocking_pct"] is None  # not public: null, not 0
    assert stand["growing_stock_m3_ha"] is None
    assert stand["inventory_date"] == "2005-08-01"
    assert stand["inventory_older_than_10_years"] is True


async def test_duplicate_stand_names_are_both_listed_and_flagged(settings) -> None:
    output, _ = await run(DUPLICATE, settings)
    result = output.model_result
    names = by_name(result)

    assert result["stand_count"] == 28
    thirteens = names["13"]
    assert len(thirteens) == 2
    assert all(s["duplicate_name"] is True for s in thirteens)
    assert sorted(s["inventory_date"] for s in thirteens) == ["2002-06-20", "2021-02-26"]
    assert all("duplicate_name" not in s for n, ss in names.items() if n != "13" for s in ss)
    # The old row has no main species: its area is counted under "unknown".
    assert result["area_by_main_species_ha"]["unknown"] == 0.8
    assert result["oldest_inventory"] == "2002-06-20"
    assert result["newest_inventory"] == "2021-02-26"


async def test_no_stands(settings) -> None:
    output, _ = await run(NO_STANDS, settings)

    assert output.is_error is False
    assert output.map == ()
    result = dict(output.model_result)
    assert TIMESTAMP.match(result.pop("fetched_at"))
    assert result == {
        "cadastral_id": NO_STANDS,
        "stand_count": 0,
        "message": "The forest register has no forest stands for this cadastral unit.",
        "source": "Keskkonnaagentuur, metsaregister",
    }


@pytest.mark.parametrize(
    "bad",
    ["21401:1:123", "21401:001:0123' OR '1'='1", "２１４０１:００１:０１２３", "", None, 123],
)
async def test_invalid_ids_are_rejected_without_a_request(bad, settings) -> None:
    output, requests = await run(bad, settings)
    assert requests == []
    assert output.is_error is True
    assert output.model_result["error"] == "invalid_cadastral_id"
    assert "NNNNN:NNN:NNNN" in output.model_result["message"]


async def test_service_failure(settings) -> None:
    output, _ = await run(STATE, settings, handler=lambda r: httpx.Response(503))
    assert output.is_error is True
    assert output.map == ()
    assert output.model_result == {
        "error": "service_unavailable",
        "message": "The forest register service did not respond. Try again later.",
        "source": "Keskkonnaagentuur, metsaregister",
    }


async def test_code_lists_load_lazily_when_missing(settings) -> None:
    output, requests = await run(STATE, settings, codes=CodeLists())
    layers = sorted(r.url.params["typeNames"] for r in requests)
    assert "metsaregister:kl_puuliik" in layers
    assert output.model_result["area_by_main_species_ha"] == {"mänd": 505.55, "kask": 4.0}


async def test_codes_unavailable_falls_back_to_raw_codes(settings) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["typeNames"].startswith("metsaregister:kl_"):
            return httpx.Response(503)
        return fixture_server(request)

    output, _ = await run(STATE, settings, handler=handler, codes=CodeLists())
    assert output.is_error is False
    assert output.model_result["area_by_main_species_ha"] == {"MA": 505.55, "KS": 4.0}


@pytest.mark.parametrize(
    ("inventory", "older"),
    [("2016-11-12", True), ("2016-11-13", False), ("2020-01-01", False)],
)
def test_ten_year_flag(inventory, older, settings) -> None:
    deps = ToolDeps(wfs=None, settings=settings, codes=load_codes())  # type: ignore[arg-type]
    row = {"invent_kp": f"{inventory}Z"}
    stand = forest_stands.stand(row, deps, date(2026, 11, 13))
    assert stand["inventory_older_than_10_years"] is older


def test_ten_years_before_leap_day() -> None:
    assert forest_stands.ten_years_before(date(2024, 2, 29)) == date(2014, 2, 28)
    assert forest_stands.ten_years_before(date(2026, 11, 13)) == date(2016, 11, 13)


@pytest.mark.parametrize(
    ("quarter", "number", "name"),
    [("SJ286", 14, "SJ286-14"), (None, 4, "4"), ("-", 13, "13"), ("", 2, "2")],
)
def test_stand_name(quarter, number, name) -> None:
    assert forest_stands.stand_name(quarter, number) == name


def test_status_message() -> None:
    assert (
        forest_stands.status_message({"cadastral_id": STATE})
        == "Otsin metsaeraldisi katastriüksusel 21401:001:0123…"
    )
    assert forest_stands.status_message({"cadastral_id": "x' OR 1=1"}) == "Otsin metsaeraldisi…"


def fixture_stands(cadastral_id: str) -> list[dict]:
    return load_fixture(f"metsaregister/eraldis_{cadastral_id.replace(':', '-')}.json")["features"]


async def test_citation_gives_the_inventory_years(settings) -> None:
    output, _ = await run(STATE, settings)
    assert output.citations == (
        Citation("Keskkonnaagentuur, metsaregister", "inventeeritud 2012–2022"),
    )


@pytest.mark.parametrize(
    ("first", "last", "detail"),
    [
        ("2012", "2022", "inventeeritud 2012–2022"),
        ("2019", "2019", "inventeeritud 2019"),
        (None, None, None),
    ],
)
def test_inventory_citation(first, last, detail) -> None:
    assert forest_stands.inventory_citation(first, last) == Citation(
        "Keskkonnaagentuur, metsaregister", detail
    )


async def test_no_citation_without_data(settings) -> None:
    no_stands, _ = await run(NO_STANDS, settings)
    invalid, _ = await run("21401:1:123", settings)
    failed, _ = await run(STATE, settings, handler=lambda r: httpx.Response(503))
    assert no_stands.citations == ()
    assert invalid.citations == ()
    assert failed.citations == ()
