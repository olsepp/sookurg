import json
import re
from types import SimpleNamespace

import httpx
import pytest

from app.tools import stand_composition
from app.tools.base import Citation, ToolDeps
from app.tools.stand_composition import composition, parse_stand, storeys
from tests.conftest import fixture_server, load_codes, load_fixture, make_wfs

TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
STATE = "21401:001:0123"
PRIVATE = "10501:001:0003"
DUPLICATE = "30101:001:0044"


async def run(tool_input: dict, settings, handler=fixture_server):
    wfs, requests = make_wfs(handler)
    deps = ToolDeps(wfs=wfs, settings=settings, codes=load_codes())
    output = await stand_composition.run(tool_input, deps)
    return output, requests


async def test_sj286_14(settings) -> None:
    output, requests = await run({"cadastral_id": STATE, "stand": "SJ286-14"}, settings)

    assert output.is_error is False
    result = dict(output.model_result)
    assert TIMESTAMP.match(result.pop("fetched_at"))
    assert result == {
        "found": True,
        "cadastral_id": STATE,
        "stand": "SJ286-14",
        "area_ha": 1.1,
        "mean_age": 98,  # the stand's mean age ...
        "inventory_date": "2012-01-01",
        "storeys": [
            {
                "storey": "esimene",
                "composition": "10MA",
                "species": [
                    {
                        "species": "mänd",
                        "share_pct": 100,
                        "age": 87,  # ... differs from the species age: passed through as is
                        "height_m": 16,
                        "diameter_cm": 24,
                        "basal_area_m2_ha": 0,
                        "growing_stock_m3_ha": 125,
                        "dominant": True,
                    }
                ],
            }
        ],
        "source": "Keskkonnaagentuur, metsaregister",
    }

    lookup, elements, unit = requests
    assert unit.url.params["CQL_FILTER"] == "tunnus='21401:001:0123'"  # the unit's outline
    assert lookup.url.params["typeNames"] == "metsaregister:eraldis"
    assert lookup.url.params["CQL_FILTER"] == (
        "katastri_nr='21401:001:0123' AND eraldise_nr=14 AND kvartali_nr='SJ286'"
    )
    # "shape" is the forest register's geometry field: the stand comes back with its polygon.
    assert lookup.url.params["propertyName"] == (
        "id,kvartali_nr,eraldise_nr,pindala,keskm_vanus,invent_kp,peapuuliik_kood,shape"
    )
    assert elements.url.params["typeNames"] == "metsaregister:eraldis_element"
    assert elements.url.params["CQL_FILTER"] == "eraldis_id=1688553"
    # Neither the internal stand id nor the polygon reaches the model.
    serialized = json.dumps(output.model_result)
    assert "1688553" not in serialized
    assert "coordinates" not in serialized and "shape" not in serialized


async def test_stand_polygon_goes_to_the_map(settings) -> None:
    output, _ = await run({"cadastral_id": STATE, "stand": "sj286-14"}, settings)

    (update,) = output.map
    # Never a stand without its unit: the highlight carries the unit's outline.
    assert update.outline is not None
    assert update.outline["features"][0]["properties"] == {"cadastral_id": STATE}
    assert update.scope == f"ky:{update.cadastral_id}"
    assert (update.layer, update.cadastral_id, update.highlight) == ("stand", STATE, "SJ286-14")
    assert update.geojson["type"] == "FeatureCollection"
    (feature,) = update.geojson["features"]
    # The saved response of this exact request (propertyName with "shape").
    saved = load_fixture("metsaregister/eraldis_21401-001-0123_SJ286-14.json")["features"][0]
    assert saved["geometry"]["type"] == "MultiPolygon"
    assert feature == {
        "type": "Feature",
        "geometry": saved["geometry"],
        "properties": {  # these four, nothing else
            "stand": "SJ286-14",
            "main_species_code": "MA",
            "main_species": "mänd",
            "area_ha": 1.1,
        },
    }


async def test_stand_without_a_quarter_goes_to_the_map(settings) -> None:
    output, _ = await run({"cadastral_id": PRIVATE, "stand": "4"}, settings)
    (update,) = output.map
    assert update.scope == f"ky:{update.cadastral_id}"
    assert (update.layer, update.cadastral_id, update.highlight) == ("stand", PRIVATE, "4")
    (feature,) = update.geojson["features"]
    assert feature["properties"] == {
        "stand": "4",
        "main_species_code": "KS",
        "main_species": "kask",
        "area_ha": 3.2,
    }
    assert feature["geometry"]["coordinates"]


async def test_lower_case_and_spaces_are_accepted(settings) -> None:
    output, requests = await run({"cadastral_id": STATE, "stand": " sj286-14 "}, settings)
    assert output.model_result["stand"] == "SJ286-14"
    assert "kvartali_nr='SJ286'" in requests[0].url.params["CQL_FILTER"]


async def test_private_stand_keeps_nulls(settings) -> None:
    output, requests = await run({"cadastral_id": PRIVATE, "stand": "4"}, settings)
    result = output.model_result

    assert requests[0].url.params["CQL_FILTER"] == "katastri_nr='10501:001:0003' AND eraldise_nr=4"
    assert result["found"] is True
    assert result["stand"] == "4"
    (storey,) = result["storeys"]
    assert storey["composition"] == "8KS1KU1MA"  # 90/5/5: 9+1+1 = 11, one off the largest
    assert [s["species"] for s in storey["species"]] == ["kask", "kuusk", "mänd"]
    for species in storey["species"]:
        assert species["diameter_cm"] is None
        assert species["basal_area_m2_ha"] is None
        assert species["growing_stock_m3_ha"] is None
    assert storey["species"][0]["age"] == 45 and result["mean_age"] == 65


async def test_two_storeys_in_register_order(settings) -> None:
    output, _ = await run({"cadastral_id": DUPLICATE, "stand": "24"}, settings)
    storeys = output.model_result["storeys"]

    assert [s["storey"] for s in storeys] == ["esimene", "teine"]
    first, second = storeys
    shares = [s["share_pct"] for s in first["species"]]
    assert shares == sorted(shares, reverse=True)
    # Two pine generations (75 % and 5 %) stay separate rows but count as one in the formula.
    assert [s["species"] for s in first["species"]].count("mänd") == 2
    assert first["composition"] == "8MA1KS1KU"
    assert second["composition"] == "10KU"


async def test_many_species(settings) -> None:
    output, _ = await run({"cadastral_id": DUPLICATE, "stand": "15"}, settings)
    first, second = output.model_result["storeys"]
    assert [s["share_pct"] for s in first["species"]] == [40, 15, 15, 15, 10, 5]
    # The spec's rule: 4+2+2+2+1+1 = 12 tenths, the 2 extra come off the largest share.
    assert first["composition"] == "2HB2KS2KU2SA1TA1MA"
    assert second["composition"] == "10KU"


async def test_not_found(settings) -> None:
    output, requests = await run({"cadastral_id": STATE, "stand": "SJ286-999"}, settings)

    assert len(requests) == 1  # no composition request
    assert output.is_error is False
    assert output.map == ()
    result = dict(output.model_result)
    assert TIMESTAMP.match(result.pop("fetched_at"))
    assert result == {
        "found": False,
        "cadastral_id": STATE,
        "stand": "SJ286-999",
        "message": "No stand with this name on this cadastral unit.",
        "source": "Keskkonnaagentuur, metsaregister",
    }


async def test_number_without_quarter_is_ambiguous_on_state_land(settings) -> None:
    output, requests = await run({"cadastral_id": STATE, "stand": "14"}, settings)

    assert len(requests) == 1
    assert output.map == ()
    result = output.model_result
    assert result["error"] == "ambiguous_stand"
    assert "coordinates" not in json.dumps(result)
    assert sorted(c["stand"] for c in result["candidates"]) == [
        "SJ263-14",
        "SJ264-14",
        "SJ269-14",
        "SJ278-14",
        "SJ286-14",
        "SJ287-14",
    ]
    assert {"stand": "SJ286-14", "area_ha": 1.1, "inventory_date": "2012-01-01"} in result[
        "candidates"
    ]
    assert "1688553" not in json.dumps(result)


async def test_duplicate_name_is_ambiguous(settings) -> None:
    output, _ = await run({"cadastral_id": DUPLICATE, "stand": "13"}, settings)
    candidates = output.model_result["candidates"]
    assert output.model_result["error"] == "ambiguous_stand"
    assert sorted(candidates, key=lambda c: c["inventory_date"]) == [
        {"stand": "13", "area_ha": 0.8, "inventory_date": "2002-06-20"},
        {"stand": "13", "area_ha": 0.2, "inventory_date": "2021-02-26"},
    ]


@pytest.mark.parametrize(
    "bad",
    [
        "SJ286 14",
        "SJ286-",
        "-14",
        "SJ286-14' OR '1'='1",
        "14 OR 1=1",
        "SJ286-123456",
        "ABCDE1-14",
        "Õ12-1",
        "１４",
        "",
        None,
        14,
    ],
)
async def test_invalid_stand_is_rejected_without_a_request(bad, settings) -> None:
    output, requests = await run({"cadastral_id": STATE, "stand": bad}, settings)
    assert requests == []
    assert output.is_error is True
    assert output.model_result["error"] == "invalid_stand"
    assert "SJ286-14" in output.model_result["message"]


async def test_invalid_cadastral_id_is_rejected_without_a_request(settings) -> None:
    output, requests = await run({"cadastral_id": "21401:001:0123'", "stand": "1"}, settings)
    assert requests == []
    assert output.model_result["error"] == "invalid_cadastral_id"


@pytest.mark.parametrize("failing", ["metsaregister:eraldis", "metsaregister:eraldis_element"])
async def test_service_failure(failing, settings) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["typeNames"] == failing:
            return httpx.Response(503)
        return fixture_server(request)

    output, _ = await run({"cadastral_id": STATE, "stand": "SJ286-14"}, settings, handler)
    assert output.is_error is True
    assert output.map == ()
    assert output.model_result["error"] == "service_unavailable"


@pytest.mark.parametrize(
    ("value", "parsed"),
    [("SJ286-14", ("SJ286", 14)), ("T12-3", ("T12", 3)), ("14", (None, 14)), ("007", (None, 7))],
)
def test_parse_stand(value, parsed) -> None:
    assert parse_stand(value) == parsed


@pytest.mark.parametrize(
    ("rows", "formula"),
    [
        ([("MA", 100)], "10MA"),
        ([("KU", 60), ("KS", 35), ("LM", 5)], "5KU4KS1LM"),  # 6+4+1 = 11: one off KU
        ([("KU", 70), ("KS", 27), ("LM", 3)], "7KU3KS+LM"),
        ([("KS", 27), ("KU", 70), ("LM", 3)], "7KU3KS+LM"),  # ordered by share
        ([("MA", 50), ("KU", 50)], "5MA5KU"),  # tie: register order
        ([("MA", 75), ("KS", 10), ("KU", 10), ("MA", 5)], "8MA1KS1KU"),  # same species added
        ([("MA", 96), ("KU", 2), ("KS", 2)], "10MA+KU+KS"),
        ([("MA", 90), ("KU", 5)], None),  # doesn't add up to 100
        ([("MA", 100), ("KU", None)], None),
        ([("MA", None)], None),
        ([(None, 100)], None),
        ([], None),
    ],
)
def test_composition(rows, formula) -> None:
    assert composition(rows) == formula


def test_status_message() -> None:
    status = stand_composition.status_message
    assert (
        status({"cadastral_id": STATE, "stand": "SJ286-14"}) == "Otsin eraldise SJ286-14 koosseisu…"
    )
    assert status({"cadastral_id": STATE, "stand": "x' OR 1=1"}) == "Otsin eraldise koosseisu…"
    assert status({"cadastral_id": "bad", "stand": "14"}) == "Otsin eraldise koosseisu…"


async def test_citation_gives_the_inventory_date(settings) -> None:
    output, _ = await run({"cadastral_id": STATE, "stand": "SJ286-14"}, settings)
    assert output.citations == (
        Citation("Keskkonnaagentuur, metsaregister", "inventeeritud 01.01.2012"),
    )


async def test_no_citation_without_data(settings) -> None:
    not_found, _ = await run({"cadastral_id": STATE, "stand": "SJ286-999"}, settings)
    ambiguous, _ = await run({"cadastral_id": STATE, "stand": "14"}, settings)
    invalid, _ = await run({"cadastral_id": STATE, "stand": "SJ286 14"}, settings)
    assert not_found.citations == ()
    assert ambiguous.citations == ()
    assert invalid.citations == ()


def test_undivided_stand_comes_before_single_trees() -> None:
    """22401:003:0169 stand 12 (live data 2026-11-14): a young stand without storeys ("-")
    and three old single trees (Y) left from the previous stand. The stand itself comes first."""
    rows = [
        {"rinne_kood": "-", "puuliik_kood": "LM", "osakaal": 60, "vanus": 2, "korgus": 1},
        {"rinne_kood": "Y", "puuliik_kood": "KS", "osakaal": 100, "vanus": 75, "korgus": 20},
        {"rinne_kood": "-", "puuliik_kood": "KS", "osakaal": 40, "vanus": 2, "korgus": 0.5},
        {"rinne_kood": "Y", "puuliik_kood": "LM", "osakaal": 0, "vanus": 75, "korgus": 20},
    ]
    result = storeys(rows, SimpleNamespace(codes=load_codes()))
    assert [(s["storey"], s["composition"]) for s in result] == [
        ("-", "6LM4KS"),
        ("üksikpuude", "10KS"),
    ]
    assert [r["species"] for r in result[1]["species"]] == ["kask", "sanglepp"]


async def test_no_stand_on_the_map_without_its_unit(settings) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["typeNames"] == "kataster:ky_kehtiv":
            return httpx.Response(503)
        return fixture_server(request)

    output, _ = await run({"cadastral_id": STATE, "stand": "SJ286-14"}, settings, handler)
    assert output.model_result["found"] is True  # the model still gets the composition
    assert output.map == ()
