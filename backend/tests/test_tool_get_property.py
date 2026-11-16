"""get_property against the fake WFS (spec 07 §6.1). Fixtures: docs/data-notes.md §1.2."""

import json

import httpx
import pytest

from app.tools import geometry, get_property
from app.tools.base import Citation, ToolDeps
from app.tools.geometry import union_outline
from tests.conftest import fixture_server, load_codes, load_fixture, make_wfs

SOURCE = "Maa- ja Ruumiamet, katastriregister"


async def run(cadastral_id: object, settings, handler=fixture_server, **overrides):
    wfs, requests = make_wfs(handler)
    deps = ToolDeps(wfs=wfs, settings=settings.model_copy(update=overrides), codes=load_codes())
    output = await get_property.run({"cadastral_id": cadastral_id}, deps)
    return output, requests


def filters(requests: list[httpx.Request]) -> list[str]:
    return [r.url.params["CQL_FILTER"] for r in requests]


async def test_a_three_unit_property(settings) -> None:
    output, requests = await run("20301:002:0962", settings)
    result = dict(output.model_result)
    assert result.pop("fetched_at")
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
    assert output.citation == Citation(SOURCE, "muudetud 03.11.2026")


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
    assert output.map == () and output.citation is None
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


@pytest.mark.parametrize("bad", ["20301:002:096", "20301:002:0962' OR '1'='1", None])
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
