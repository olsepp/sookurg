import json
import re
from datetime import date

import httpx
import pytest

from app.tools import cadastral_unit, forest_stands, notifications, protection, units
from app.tools.base import Citation, ToolDeps
from app.tools.registry import ToolRegistry, default_registry
from tests.conftest import (
    fixture_server,
    is_eelis,
    is_land_lookup,
    is_teatis,
    load_fixture,
    make_wfs,
    with_land_lookups,
)

FOUND = load_fixture("kataster/ky_kehtiv_21401-001-0123.json")
NOT_FOUND = load_fixture("kataster/ky_kehtiv_not_found.json")
TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")


def serve(body: dict):
    return lambda request: httpx.Response(200, json=body)


def deps_for(handler, settings) -> tuple[ToolDeps, list[httpx.Request]]:
    """``handler`` answers the cadastre, the saved fixtures the land lookups (EELIS and the
    forest notifications)."""
    wfs, requests = make_wfs(with_land_lookups(handler))
    return ToolDeps(wfs=wfs, settings=settings), requests


async def run(cadastral_id: object, handler, settings):
    """Run the tool against a mocked WFS; returns the output and the cadastre requests sent."""
    deps, requests = deps_for(handler, settings)
    output = await cadastral_unit.run({"cadastral_id": cadastral_id}, deps)
    return output, [r for r in requests if not is_land_lookup(r)]


async def test_found_maps_the_full_result(settings) -> None:
    output, requests = await run(
        "21401:001:0123", lambda r: httpx.Response(200, json=FOUND), settings
    )

    assert output.is_error is False
    result = dict(output.model_result)
    assert TIMESTAMP.match(result.pop("fetched_at"))
    assert result.pop("protection")["areas"]  # in full below
    assert result.pop("notifications")["count"] == 0  # none on it (below)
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
        "property_id": "5765750",
        "property_unit_count": 1,
        "note": "Pindala on ebatäpne",
        "registered": "2019-04-16",
        "last_changed": "2026-10-17",
        "source": "Maa- ja Ruumiamet, katastriregister",
    }

    request, count_request = requests
    assert request.url.params["CQL_FILTER"] == "tunnus='21401:001:0123'"
    assert request.url.params["typeNames"] == "kataster:ky_kehtiv"
    assert str(request.url).startswith(settings.cadastre_wfs_url)
    # The property's units, without outlines.
    assert count_request.url.params["CQL_FILTER"] == "kinnistu='5765750'"
    assert count_request.url.params["propertyName"] == "tunnus"


async def test_taxable_value_admin_ids_and_geometry_stay_out_of_model_result(settings) -> None:
    output, _ = await run("21401:001:0123", serve(FOUND), settings)

    serialized = json.dumps(output.model_result, ensure_ascii=False)
    # kinnistu goes in as property_id (spec 07 §6.3); the other admin IDs stay out.
    for leaked in ("maks_hind", "317439", "kinnistu", "CU03725370", "hkood", "9759639"):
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
        "get_property",
        "list_property_stands",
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
    assert output.citations == (
        Citation("Maa- ja Ruumiamet, katastriregister", "muudetud 17.10.2026"),
        Citation("Keskkonnaagentuur, EELIS"),  # protection found near the unit
    )


async def test_no_citation_without_data(settings) -> None:
    not_found, _ = await run("00000:000:0000", serve(NOT_FOUND), settings)
    invalid, _ = await run("21401:1:123", serve(FOUND), settings)
    failed, _ = await run("21401:001:0123", lambda r: httpx.Response(503), settings)
    assert not_found.citations == ()
    assert invalid.citations == ()
    assert failed.citations == ()


# --- The property a unit belongs to (spec 07 §6.3) -------------------------------------------


async def test_a_unit_of_a_three_unit_property(deps, wfs_requests) -> None:
    output = await cadastral_unit.run({"cadastral_id": "20301:002:0962"}, deps)
    result = output.model_result
    assert (result["property_id"], result["property_unit_count"]) == ("641740", 3)
    assert [r.url.params["CQL_FILTER"] for r in wfs_requests if not is_land_lookup(r)] == [
        "tunnus='20301:002:0962'",
        "kinnistu='641740'",
    ]


async def test_a_unit_without_a_property(deps, wfs_requests) -> None:
    output = await cadastral_unit.run({"cadastral_id": "35402:003:0543"}, deps)
    result = output.model_result
    assert (result["property_id"], result["property_unit_count"]) == (None, None)
    assert len([r for r in wfs_requests if not is_land_lookup(r)]) == 1  # nothing to count


async def test_a_failed_count_leaves_it_null(settings) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["CQL_FILTER"].startswith("kinnistu="):
            return httpx.Response(503)
        return httpx.Response(200, json=FOUND)

    output, _ = await run("21401:001:0123", handler, settings)
    assert output.is_error is False
    assert output.model_result["property_id"] == "5765750"
    assert output.model_result["property_unit_count"] is None
    assert len(output.map) == 1


async def test_a_malformed_property_number_counts_as_none(settings) -> None:
    feature = FOUND["features"][0]
    odd = {**FOUND, "features": [{**feature, "properties": {**feature["properties"]}}]}
    odd["features"][0]["properties"]["kinnistu"] = "57657' OR '1'='1"
    output, requests = await run("21401:001:0123", serve(odd), settings)
    assert output.model_result["property_id"] is None
    assert output.model_result["property_unit_count"] is None
    assert len(requests) == 1  # the value never went into a filter


# --- Nature protection (spec 08 §6.1) ---------------------------------------------------------

EELIS = Citation("Keskkonnaagentuur, EELIS")
CADASTRE = Citation("Maa- ja Ruumiamet, katastriregister", "muudetud 17.10.2026")


async def test_protection_follows_the_property_count(deps) -> None:
    output = await cadastral_unit.run({"cadastral_id": "21401:001:0123"}, deps)
    result = output.model_result
    keys = list(result)
    assert keys[keys.index("property_unit_count") + 1] == "protection"
    # The lookup's own summary of the unit's outline (the same requests, from the cache).
    found = await protection.lookup(FOUND["features"][0]["geometry"], deps)
    assert found is not None
    assert result["protection"] == protection.summary(found, deps.settings)
    areas = {a["name"]: a for a in result["protection"]["areas"]}
    lka = areas["Luitemaa looduskaitseala"]
    assert (lka["type"], lka["relation"], lka["overlap_pct"]) == (
        "looduskaitseala",
        "overlaps",
        99.7,
    )
    assert result["protection"]["key_habitats"]["overlaps"] == 39
    assert output.citations == (CADASTRE, EELIS)
    # The map is unchanged: protection reaches it through its endpoint, not as a map event.
    assert [u.layer for u in output.map] == ["parcel"]


async def test_one_key_habitat_nearby(deps) -> None:
    output = await cadastral_unit.run({"cadastral_id": "10501:001:0003"}, deps)
    result = output.model_result["protection"]
    assert result["areas"] == [] and result["objects"] == []  # Kullamäe männid: > 500 m
    assert result["key_habitats"] == {
        "overlaps": 0,
        "overlap_ha": 0.0,
        "nearby": 1,
        "with_contract": 0,
    }
    assert output.citations[1:] == (EELIS,)


async def test_nothing_near_gives_an_empty_summary_and_no_citation(deps) -> None:
    output = await cadastral_unit.run({"cadastral_id": "30101:001:0044"}, deps)
    result = output.model_result["protection"]
    assert (result["areas"], result["objects"]) == ([], [])
    assert result["key_habitats"] == {
        "overlaps": 0,
        "overlap_ha": 0.0,
        "nearby": 0,
        "with_contract": 0,
    }
    assert result["source"] == "Keskkonnaagentuur, EELIS"
    assert [c.source for c in output.citations] == ["Maa- ja Ruumiamet, katastriregister"]


async def test_eelis_down_leaves_the_cadastre_data(settings) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503) if is_eelis(request) else fixture_server(request)

    wfs, _ = make_wfs(handler)
    output = await cadastral_unit.run(
        {"cadastral_id": "21401:001:0123"}, ToolDeps(wfs=wfs, settings=settings)
    )
    assert output.is_error is False
    result = output.model_result
    assert (result["found"], result["area_ha"], result["property_unit_count"]) == (
        True,
        634.88,
        1,
    )
    assert result["protection"] == {
        "error": "service_unavailable",
        "message": "The nature information service (EELIS) did not respond.",
        "source": "Keskkonnaagentuur, EELIS",
    }
    assert output.citations == (CADASTRE,)
    assert [u.layer for u in output.map] == ["parcel"]


async def test_a_unit_without_geometry_has_no_protection(settings) -> None:
    feature = FOUND["features"][0]
    bare = {**FOUND, "features": [{**feature, "geometry": None}]}
    deps, requests = deps_for(serve(bare), settings)
    output = await cadastral_unit.run({"cadastral_id": "21401:001:0123"}, deps)
    assert output.model_result["protection"] is None
    assert not any(is_eelis(r) for r in requests)
    assert output.citations == (CADASTRE,)


# --- Species sites and compensation zones (spec 09 §6) ------------------------------------------


async def test_aneli_has_a_zone_not_on_the_public_layers_and_two_species(deps) -> None:
    output = await cadastral_unit.run({"cadastral_id": "81501:004:0038"}, deps)
    result = output.model_result["protection"]

    (zone,) = result["compensation_zones"]
    assert (zone["zone"], zone["area_type"], zone["in_listed_area"]) == (
        "sihtkaitsevöönd",
        "SKV väljaspool Natura",
        False,
    )
    assert zone["overlap_pct"] == pytest.approx(13.1, abs=0.2)
    assert result["compensation_zones_nearby"] == 6
    assert [(s["species"], s["group"]) for s in result["species"]] == [
        ("väike-kärbsenäpp", "loomad"),
        ("harilik kopsusamblik", "seened ja samblikud"),
    ]
    assert result["species_nearby"] == 2
    # Nothing from the public area layers on the land, but the lookup found something
    assert [a["relation"] for a in result["areas"]] == ["nearby"]
    assert output.citations[1:] == (EELIS,)


# --- Forest notifications (spec 13 §6.1) ------------------------------------------------------

METSAREGISTER = Citation("Keskkonnaagentuur, metsaregister")
ABRAMI = "86301:004:0446"  # the unit of property 855106 with its 6 notifications


@pytest.fixture
def fixed_today(monkeypatch: pytest.MonkeyPatch) -> None:
    """The day the fixtures were saved: 18803:003:0119 has rows valid until 2026-11-25."""
    monkeypatch.setattr(forest_stands, "today_utc", lambda: date(2026, 11, 22))


async def test_notifications_follow_protection(deps, fixed_today) -> None:
    output = await cadastral_unit.run({"cadastral_id": ABRAMI}, deps)
    result = output.model_result
    keys = list(result)
    assert keys[keys.index("protection") + 1] == "notifications"
    # The lookup's own summary of the unit's outline (the same request, from the cache).
    unit = load_fixture("kataster/ky_kehtiv_86301-004-0446.json")["features"][0]
    found = await notifications.lookup(unit["geometry"], [unit], deps)
    assert found is not None
    assert result["notifications"] == notifications.summary(found, deps.settings)
    assert result["notifications"]["count"] == 6
    assert {i["cadastral_id"] for i in result["notifications"]["items"]} == {ABRAMI}
    # The forest register right after the cadastre (no protection near this unit).
    assert output.citations == (
        Citation("Maa- ja Ruumiamet, katastriregister", "muudetud 01.11.2026"),
        METSAREGISTER,
    )
    # The map is unchanged: notifications reach it through their endpoint.
    assert [u.layer for u in output.map] == ["parcel"]


async def test_notifications_filed_for_a_former_unit(deps, fixed_today) -> None:
    output = await cadastral_unit.run({"cadastral_id": "66801:001:2757"}, deps)
    items = output.model_result["notifications"]["items"]
    assert len(items) == 5
    assert {(i["cadastral_id"], i["filed_for"]) for i in items} == {
        ("66801:001:2757", "65402:002:0100")
    }
    assert output.citations[1:] == (METSAREGISTER,)


async def test_a_state_unit_with_clear_cuts(deps, fixed_today) -> None:
    output = await cadastral_unit.run({"cadastral_id": "18803:003:0119"}, deps)
    result = output.model_result["notifications"]
    assert (result["count"], result["area_ha"]) == (13, 23.29)
    assert result["by_work_type"] == [{"work_type": "lageraie", "count": 13, "area_ha": 23.29}]
    assert all(i["stand"].startswith(("HA160-", "HA162-")) for i in result["items"])
    assert all(i["volume_m3"] for i in result["items"])


@pytest.mark.parametrize("cadastral_id", ["21401:001:0123", "10501:001:0003"])
async def test_no_notifications_gives_count_0_and_no_citation(deps, cadastral_id) -> None:
    output = await cadastral_unit.run({"cadastral_id": cadastral_id}, deps)
    result = output.model_result["notifications"]
    assert (result["count"], result["items"], result["valid_until"]) == (0, [], None)
    assert METSAREGISTER not in output.citations


async def test_the_forest_register_down_leaves_the_rest(settings) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503) if is_teatis(request) else fixture_server(request)

    wfs, _ = make_wfs(handler)
    output = await cadastral_unit.run(
        {"cadastral_id": ABRAMI}, ToolDeps(wfs=wfs, settings=settings)
    )
    assert output.is_error is False
    result = output.model_result
    assert result["found"] is True
    assert result["notifications"] == notifications.unavailable()
    assert "error" not in (result["protection"] or {})
    assert METSAREGISTER not in output.citations
    assert [u.layer for u in output.map] == ["parcel"]


async def test_a_unit_without_geometry_has_no_notifications(settings) -> None:
    feature = FOUND["features"][0]
    bare = {**FOUND, "features": [{**feature, "geometry": None}]}
    deps, requests = deps_for(serve(bare), settings)
    output = await cadastral_unit.run({"cadastral_id": "21401:001:0123"}, deps)
    assert output.model_result["notifications"] is None
    assert not any(is_teatis(r) for r in requests)


@pytest.mark.parametrize(
    ("notified", "protected", "sources"),
    [
        (True, True, ["cadastre", "metsaregister", "EELIS"]),
        (True, False, ["cadastre", "metsaregister"]),
        (False, True, ["cadastre", "EELIS"]),
        (False, False, ["cadastre"]),
    ],
)
def test_citations_order(notified, protected, sources) -> None:
    own = Citation("cadastre")
    cited = notifications.citations(own, notified, protected)
    assert [c.source.removeprefix("Keskkonnaagentuur, ") for c in cited] == sources
