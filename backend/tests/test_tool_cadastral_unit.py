import json
import re

import httpx
import pytest

from app.tools import cadastral_unit, units
from app.tools.base import Citation, ToolDeps
from app.tools.registry import ToolRegistry, default_registry
from tests.conftest import load_fixture, make_wfs

FOUND = load_fixture("kataster/ky_kehtiv_21401-001-0123.json")
NOT_FOUND = load_fixture("kataster/ky_kehtiv_not_found.json")
TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")


def serve(body: dict):
    return lambda request: httpx.Response(200, json=body)


def deps_for(handler, settings) -> tuple[ToolDeps, list[httpx.Request]]:
    wfs, requests = make_wfs(handler)
    return ToolDeps(wfs=wfs, settings=settings), requests


async def run(cadastral_id: object, handler, settings):
    """Run the tool against a mocked WFS; returns the output and the requests sent."""
    deps, requests = deps_for(handler, settings)
    output = await cadastral_unit.run({"cadastral_id": cadastral_id}, deps)
    return output, requests


async def test_found_maps_the_full_result(settings) -> None:
    output, requests = await run(
        "21401:001:0123", lambda r: httpx.Response(200, json=FOUND), settings
    )

    assert output.is_error is False
    result = dict(output.model_result)
    assert TIMESTAMP.match(result.pop("fetched_at"))
    assert result == {
        "found": True,
        "cadastral_id": "21401:001:0123",
        "county": "Pärnu maakond",
        "municipality": "Häädemeeste vald",
        "settlement": "Piirumi küla",
        "address": "Surju metskond 4",
        "area_ha": 634.88,
        "land_use_purposes": [{"name": "Kaitsealune maa", "share_pct": 100}],
        "land_cover_ha": {
            "forest": 510.41,
            "arable": None,
            "grassland": 2.05,
            "yard": None,
            "other": 122.42,
        },
        "ownership": "Riigiomand",
        "note": "Pindala on ebatäpne",
        "registered": "2019-04-16",
        "last_changed": "2026-10-17",
        "source": "Maa- ja Ruumiamet, katastriregister",
    }

    (request,) = requests
    assert request.url.params["CQL_FILTER"] == "tunnus='21401:001:0123'"
    assert request.url.params["typeNames"] == "kataster:ky_kehtiv"
    assert str(request.url).startswith(settings.cadastre_wfs_url)


async def test_taxable_value_admin_ids_and_geometry_stay_out_of_model_result(settings) -> None:
    output, _ = await run("21401:001:0123", serve(FOUND), settings)

    serialized = json.dumps(output.model_result, ensure_ascii=False)
    for leaked in ("maks_hind", "317439", "kinnistu", "5765750", "CU03725370", "hkood"):
        assert leaked not in serialized
    assert "coordinates" not in serialized
    # The boundary is kept separately, for the map.
    (update,) = output.map
    assert update.scope == f"ky:{update.cadastral_id}"
    assert (update.layer, update.cadastral_id, update.highlight) == (
        "parcel",
        "21401:001:0123",
        None,
    )
    assert update.geojson["type"] == "FeatureCollection"
    (feature,) = update.geojson["features"]
    assert feature == {
        "type": "Feature",
        "geometry": FOUND["features"][0]["geometry"],
        "properties": {"cadastral_id": "21401:001:0123"},  # nothing else
    }
    assert feature["geometry"]["type"] == "Polygon"


async def test_not_found(settings) -> None:
    output, _ = await run("00000:000:0000", serve(NOT_FOUND), settings)

    assert output.is_error is False
    assert output.map == ()
    assert output.model_result["found"] is False
    assert output.model_result["cadastral_id"] == "00000:000:0000"
    assert "No valid cadastral unit" in output.model_result["message"]
    assert output.model_result["source"] == cadastral_unit.SOURCE
    assert TIMESTAMP.match(output.model_result["fetched_at"])


async def test_surrounding_spaces_are_accepted(settings) -> None:
    output, requests = await run(
        "  21401:001:0123 ", lambda r: httpx.Response(200, json=FOUND), settings
    )
    assert output.model_result["found"] is True
    assert requests[0].url.params["CQL_FILTER"] == "tunnus='21401:001:0123'"


@pytest.mark.parametrize(
    "bad",
    [
        "21401:1:123",  # missing digits are not guessed
        "21401001 0123",
        "21401:001:01234",
        "21401:001:0123' OR '1'='1",  # CQL injection attempt
        "21401:001:\n0123",  # only surrounding whitespace is trimmed
        "２１４０１:００１:０１２３",  # full-width digits match \d without re.ASCII
        "",
        None,
        21401001123,
    ],
)
async def test_invalid_ids_are_rejected_without_a_request(bad, settings) -> None:
    output, requests = await run(bad, serve(FOUND), settings)

    assert requests == []
    assert output.is_error is True
    assert output.model_result["error"] == "invalid_cadastral_id"
    assert "NNNNN:NNN:NNNN" in output.model_result["message"]


async def test_missing_argument_is_rejected(settings) -> None:
    deps, requests = deps_for(serve(FOUND), settings)
    output = await cadastral_unit.run({}, deps)
    assert requests == []
    assert output.model_result["error"] == "invalid_cadastral_id"


async def test_service_failure(settings) -> None:
    output, requests = await run("21401:001:0123", lambda r: httpx.Response(503), settings)

    assert len(requests) == 2  # one retry
    assert output.is_error is True
    assert output.map == ()
    assert output.model_result == {
        "error": "service_unavailable",
        "message": "The cadastre service did not respond. Try again later.",
        "source": cadastral_unit.SOURCE,
    }


@pytest.mark.parametrize(
    ("code", "name"),
    [
        ("KAITSEALUNE_MAA", "Kaitsealune maa"),
        ("MAATULUNDUSMAA", "Maatulundusmaa"),
        ("SIHTOTSTARBETA_MAA", "Sihtotstarbeta maa"),
        ("ARIMAA", "Ärimaa"),
        ("ULDKASUTATAV_MAA", "Üldkasutatav maa"),
        ("UHISKONDLIKE_EHITISTE_MAA", "Ühiskondlike ehitiste maa"),
        ("MAETOOSTUSMAA", "Mäetööstusmaa"),
    ],
)
def test_purpose_names(code, name) -> None:
    assert units.purpose_name(code) == name


def test_purposes_drop_empty_slots() -> None:
    props = {"siht1": "ELAMUMAA", "so_prts1": 60, "siht2": None, "siht3": "ARIMAA", "so_prts3": 40}
    assert cadastral_unit.purposes(props) == [
        {"name": "Elamumaa", "share_pct": 60},
        {"name": "Ärimaa", "share_pct": 40},
    ]


def test_status_message() -> None:
    assert (
        cadastral_unit.status_message({"cadastral_id": "21401:001:0123"})
        == "Otsin katastriüksust 21401:001:0123…"
    )
    assert cadastral_unit.status_message({"cadastral_id": "x' OR 1=1"}) == "Otsin katastriüksust…"


def test_registry_builds_definitions() -> None:
    definitions = default_registry.definitions()
    assert [d["name"] for d in definitions] == [
        "get_cadastral_unit",
        "list_forest_stands",
        "get_stand_composition",
        "find_properties",
    ]
    assert definitions[0] == {
        "name": "get_cadastral_unit",
        "description": cadastral_unit.DESCRIPTION,
        "input_schema": {
            "type": "object",
            "properties": {
                "cadastral_id": {
                    "type": "string",
                    "description": (
                        "Cadastral number in the format NNNNN:NNN:NNNN, e.g. 21401:001:0123."
                    ),
                }
            },
            "required": ["cadastral_id"],
            "additionalProperties": False,
        },
        "strict": True,
        "eager_input_streaming": True,
    }
    assert default_registry.get("get_cadastral_unit") is cadastral_unit.tool
    assert default_registry.get("nope") is None


def test_registry_rejects_duplicate_names() -> None:
    with pytest.raises(ValueError, match="duplicate"):
        ToolRegistry([cadastral_unit.tool, cadastral_unit.tool])


async def test_citation_names_the_cadastre_and_its_change_date(settings) -> None:
    output, _ = await run("21401:001:0123", serve(FOUND), settings)
    assert output.citation == Citation("Maa- ja Ruumiamet, katastriregister", "muudetud 17.10.2026")


async def test_no_citation_without_data(settings) -> None:
    not_found, _ = await run("00000:000:0000", serve(NOT_FOUND), settings)
    invalid, _ = await run("21401:1:123", serve(FOUND), settings)
    failed, _ = await run("21401:001:0123", lambda r: httpx.Response(503), settings)
    assert not_found.citation is None
    assert invalid.citation is None
    assert failed.citation is None
