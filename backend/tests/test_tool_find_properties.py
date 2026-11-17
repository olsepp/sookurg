"""find_properties against the fake WFS (spec 07 §5). Fixtures: docs/data-notes.md §1.1."""

import json
import re

import httpx
import pytest

from app.tools import find_properties
from app.tools.base import Citation, ToolDeps
from tests.conftest import fixture_server, load_codes, make_wfs

TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
SOURCE = "Maa- ja Ruumiamet, katastriregister"


async def run(name: object, place: object, settings, handler=fixture_server, **overrides):
    wfs, requests = make_wfs(handler)
    deps = ToolDeps(wfs=wfs, settings=settings.model_copy(update=overrides), codes=load_codes())
    output = await find_properties.run({"name": name, "place": place}, deps)
    return output, requests


def filters(requests: list[httpx.Request]) -> list[str]:
    return [r.url.params["CQL_FILTER"] for r in requests]


def failing_after(n: int):
    """Serves the fixtures for the first ``n`` distinct requests, then fails."""
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) not in seen:
            seen.append(str(request.url))
        if len(seen) > n:
            return httpx.Response(503)
        return fixture_server(request)

    return handler


# --- Too many --------------------------------------------------------------------------------


async def test_too_many_names_the_most_common_municipalities(settings) -> None:
    output, requests = await run("kõnnu", "", settings)
    result = output.model_result

    assert result["found"] is True and result["too_many"] is True
    assert result["prefix_match"] is False
    assert result["unit_count"] == 55
    assert result["property_count"] == 45
    assert len(result["municipalities"]) == 15
    assert result["municipalities"][:2] == [
        {"name": "Rapla vald", "property_count": 5},
        {"name": "Saaremaa vald", "property_count": 4},
    ]
    counts = [m["property_count"] for m in result["municipalities"]]
    assert counts == sorted(counts, reverse=True)
    assert "matches" not in result and "area_ha" not in json.dumps(result)
    assert TIMESTAMP.match(result["fetched_at"]) and result["source"] == SOURCE
    # One request: the first step only, without geometry, at most SEARCH_FETCH_LIMIT rows.
    (request,) = requests
    assert request.url.params["count"] == "200"
    assert "geom" not in request.url.params["propertyName"].split(",")
    assert output.map == ()
    assert output.citations == (Citation(SOURCE),)


async def test_too_many_without_counts_when_not_every_row_was_read(settings) -> None:
    output, _ = await run("Kase", "", settings)
    result = output.model_result
    assert result["too_many"] is True
    assert result["unit_count"] == 1387
    assert result["property_count"] is None and result["municipalities"] is None


async def test_a_partial_read_is_too_many_even_with_few_properties_read(settings) -> None:
    output, requests = await run("Ronni", "Kanepi", settings, search_fetch_limit=2)
    result = output.model_result
    assert result["too_many"] is True
    assert (result["unit_count"], result["property_count"]) == (3, None)
    assert len(requests) == 1


async def test_more_properties_than_the_limit_is_too_many(settings) -> None:
    output, requests = await run("Ronni", "Kanepi", settings, search_max_properties=1)
    result = output.model_result
    assert result["too_many"] is True
    assert result["property_count"] == 2
    assert result["municipalities"] == [{"name": "Kanepi vald", "property_count": 2}]
    assert len(requests) == 1


# --- Matches ---------------------------------------------------------------------------------


async def test_one_property(settings) -> None:
    output, requests = await run("Kõnnu", "Tõrva", settings)
    assert output.model_result == {
        "found": True,
        "prefix_match": False,
        "match_count": 1,
        "matches": [
            {
                "n": 1,
                "property_id": "641740",
                "name": "Kõnnu",
                "county": "Valga maakond",
                "municipality": "Tõrva vald",
                "settlements": ["Pilpa küla", "Taagepera küla"],
                "unit_count": 3,
                "cadastral_ids": ["20301:002:0961", "20301:002:0962", "20301:002:0963"],
                "area_ha": 3.66,
                "forest_ha": 0.22,
                "ownership": "Eraomand",
            }
        ],
        "source": SOURCE,
        "fetched_at": output.model_result["fetched_at"],
    }
    assert filters(requests) == [
        "l_aadress IN ('Kõnnu','kõnnu') AND "
        "(ov_nimi LIKE 'Tõrva%' OR ay_nimi LIKE 'Tõrva%' OR mk_nimi LIKE 'Tõrva%')",
        "kinnistu IN ('641740')",
    ]
    assert "geom" in requests[1].url.params["propertyName"].split(",")
    assert "count" not in requests[1].url.params
    # One match: no map; the bot goes on with get_property, which draws it.
    assert output.map == ()
    assert output.citations == (Citation(SOURCE),)


async def test_two_matches_one_without_a_property(settings) -> None:
    output, requests = await run("Ronni", "Kanepi", settings)
    result = output.model_result
    assert result["match_count"] == 2

    first, second = result["matches"]
    # Step 2 found the property's third unit, which has another name.
    assert first["property_id"] == "149838"
    assert first["name"] == "Ronnipalo / Ronni"
    assert first["unit_count"] == 3
    assert first["cadastral_ids"] == ["28401:001:0640", "35402:002:0664", "35402:003:0542"]
    assert first["settlements"] == ["Häätaru küla", "Ihamaru küla"]
    assert (first["area_ha"], first["forest_ha"]) == (33.33, 31.7)
    assert second["property_id"] is None
    assert second["cadastral_ids"] == ["35402:003:0543"]
    assert second["n"] == 2

    assert filters(requests)[1] == "kinnistu IN ('149838') OR tunnus IN ('35402:003:0543')"


async def test_matches_go_on_the_map_numbered(settings) -> None:
    output, _ = await run("Ronni", "Kanepi", settings)
    (update,) = output.map
    assert (update.layer, update.scope, update.cadastral_id) == (
        "matches",
        "otsing:Ronni|Kanepi",
        None,
    )
    features = update.geojson["features"]
    assert [f["properties"] for f in features] == [
        {"n": 1, "name": "Ronnipalo / Ronni", "municipality": "Kanepi vald", "cadastral_id": c}
        for c in ("28401:001:0640", "35402:002:0664", "35402:003:0542")
    ] + [{"n": 2, "name": "Ronni", "municipality": "Kanepi vald", "cadastral_id": "35402:003:0543"}]
    assert all(f["geometry"]["type"] == "Polygon" for f in features)


async def test_the_search_scope_has_the_normalised_values(settings) -> None:
    output, _ = await run(" Ronni  ", " Kanepi ", settings)
    assert output.map[0].scope == "otsing:Ronni|Kanepi"


async def test_matches_are_ordered_by_municipality_settlement_and_number(settings) -> None:
    output, _ = await run("Ronn", "Kanepi", settings)
    result = output.model_result
    assert [(m["n"], m["settlements"], m["cadastral_ids"][0]) for m in result["matches"]] == [
        (1, ["Häätaru küla", "Ihamaru küla"], "28401:001:0640"),
        (2, ["Ihamaru küla"], "28401:001:0639"),
        (3, ["Ihamaru küla"], "35402:003:0392"),
        (4, ["Ihamaru küla"], "35402:003:0543"),
        (5, ["Ihamaru küla"], "35402:003:0780"),
    ]


async def test_geometry_stays_out_of_the_model_result(settings) -> None:
    output, _ = await run("Ronni", "Kanepi", settings)
    text = json.dumps(output.model_result)
    assert "coordinates" not in text and "geometry" not in text
    assert "maks_hind" not in text


def test_cadastral_ids_are_cut_at_ten() -> None:
    rows = [
        {"tunnus": f"21401:001:{i:04}", "kinnistu": "5765750", "pindala": 10_000} for i in range(12)
    ]
    match = find_properties.summarize(1, rows)
    assert match["unit_count"] == 12
    assert len(match["cadastral_ids"]) == 10
    assert match["cadastral_ids_truncated"] is True
    assert match["area_ha"] == 12.0
    assert match["forest_ha"] is None  # no unit has forest land
    assert "cadastral_ids_truncated" not in find_properties.summarize(1, rows[:10])


# --- Prefix fallback and nothing found -------------------------------------------------------


async def test_prefix_fallback_with_a_place(settings) -> None:
    output, requests = await run("Ronn", "Kanepi", settings)
    result = output.model_result
    assert result["prefix_match"] is True
    assert result["match_count"] == 5
    first, prefix, _ = filters(requests)
    assert first.startswith("l_aadress IN ('Ronn','ronn')")
    assert prefix.startswith("(l_aadress LIKE 'Ronn%' OR l_aadress LIKE 'ronn%') AND ")


async def test_no_prefix_fallback_without_a_place(settings) -> None:
    output, requests = await run("Ronn", "", settings)
    assert output.model_result["found"] is False
    assert len(requests) == 1


async def test_nothing_found(settings) -> None:
    output, requests = await run("Kõnnu", "Pilpa", settings)
    assert output.model_result == {
        "found": False,
        "name": "Kõnnu",
        "place": "Pilpa",
        "message": (
            "No cadastral unit has this name in this place. Suggest checking the spelling and "
            "the place, or giving the cadastral number."
        ),
        "source": SOURCE,
        "fetched_at": output.model_result["fetched_at"],
    }
    assert len(requests) == 2  # exact, then prefix
    assert output.map == () and output.citations == ()


# --- Input and failures ----------------------------------------------------------------------


@pytest.mark.parametrize("bad", ["", "   ", "Kõnnu'", "Kõnnu%", "a" * 61, None, 5])
async def test_invalid_name_is_rejected_without_a_request(bad, settings) -> None:
    output, requests = await run(bad, "Tõrva", settings)
    assert output.is_error is True
    assert output.model_result["error"] == "invalid_name"
    assert requests == []


@pytest.mark.parametrize("bad", ["Tõrva'", "Tõrva%", "Tõ_rva", "(Tõrva)", None, 5])
async def test_invalid_place_is_rejected_without_a_request(bad, settings) -> None:
    output, requests = await run("Kõnnu", bad, settings)
    assert output.is_error is True
    assert output.model_result["error"] == "invalid_place"
    assert requests == []


async def test_blank_place_means_no_place(settings) -> None:
    output, requests = await run("Kõnnu", "  ", settings)
    assert output.model_result["too_many"] is True
    assert filters(requests) == ["l_aadress IN ('Kõnnu','kõnnu')"]


@pytest.mark.parametrize("fail_after", [0, 1], ids=["search", "units"])
async def test_service_failure(fail_after: int, settings) -> None:
    output, _ = await run("Ronni", "Kanepi", settings, handler=failing_after(fail_after))
    assert output.is_error is True
    assert output.model_result["error"] == "service_unavailable"
    assert output.map == () and output.citations == ()


def test_status_message() -> None:
    status = find_properties.status_message
    assert status({"name": "Kõnnu", "place": ""}) == "Otsin kinnistut „Kõnnu“…"
    assert status({"name": "Kõnnu", "place": "Tõrva"}) == "Otsin kinnistut „Kõnnu“ (Tõrva)…"
    assert status({"name": "Kõnnu'", "place": "Tõrva"}) == "Otsin kinnistut…"
