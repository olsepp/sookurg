"""The fake WFS's EELIS branch: it emulates ``BBOX`` over the saved responses (spec 08 T1,
spec 09 T1)."""

import httpx
import pytest

from tests.conftest import fixture_server, load_fixture

LAYERS = (
    "kr_yksikobjektid",
    "kr_yksikobjekti_kaitsetsoon",
    "kr_vep",
    "kr_looduslik_skv",
    "kr_hooldatav_skv",
    "kr_piirang",
    "kr_kaitseala",
    "kr_hoiuala",
    "kr_loodusala",
    "kr_linnuala",
    "kr_loomad_iii",
    "kr_taimed_iii",
    "kr_seened_samblikud_iii",
    "toetus_mets",
)

# The boxes the fixtures were saved for: each land's bounds grown by 600 m, rounded outward.
SAVED_BOXES = {
    "21401-001-0123": (24.475475, 58.146565, 24.541576, 58.217792),
    "149838": (26.891322, 58.069935, 26.949347, 58.104820),
    "641740": (25.649110, 57.988186, 25.676117, 58.001183),
    "10501-001-0003": (25.216636, 58.172906, 25.244120, 58.188266),
    "81501-004-0038": (27.074831, 59.042238, 27.108312, 59.060251),
}


def bbox(box: tuple[float, float, float, float]) -> str:
    return "BBOX(shape,{:.6f},{:.6f},{:.6f},{:.6f},'EPSG:4326')".format(*box)


def get(layer: str, cql: str) -> httpx.Response:
    request = httpx.Request(
        "GET",
        "https://gsavalik.envir.ee/geoserver/eelis/ows",
        params={"typeNames": f"eelis:{layer}", "CQL_FILTER": cql},
    )
    return fixture_server(request)


def ids(features: list[dict]) -> set[str]:
    return {f["id"] for f in features}


# The real service also returned these, though they lie up to ~45 m outside the box asked
# for (docs/data-notes.md §6); the fake keeps to the box. All are over 500 m from the land.
OUTSIDE_THE_BOX = {
    "kr_vep.6129",
    "kr_yksikobjektid.908",
    "kr_yksikobjekti_kaitsetsoon.733",
    "toetus_mets.31190",
}


@pytest.mark.parametrize("sample", SAVED_BOXES)
@pytest.mark.parametrize("layer", LAYERS)
def test_a_saved_box_gives_its_features(layer: str, sample: str) -> None:
    response = get(layer, bbox(SAVED_BOXES[sample]))

    assert response.status_code == 200
    saved = load_fixture(f"eelis/{layer}_{sample}.json")["features"]
    # The fake compares bounding boxes, the real service geometries: it may give more.
    assert ids(saved) - OUTSIDE_THE_BOX <= ids(response.json()["features"])


def test_a_box_inside_the_land_finds_the_areas_there() -> None:
    # A small box in the middle of 21401:001:0123
    response = get("kr_kaitseala", bbox((24.50, 58.18, 24.51, 58.19)))

    names = {f["properties"]["nimi"] for f in response.json()["features"]}
    assert "Luitemaa looduskaitseala" in names
    assert response.json()["numberMatched"] == len(names)


def test_a_box_on_aneli_finds_its_zone_and_species() -> None:
    # A small box in the middle of 81501:004:0038 (spec 09 §4)
    box = bbox((27.088, 59.049, 27.094, 59.053))

    zones = get("toetus_mets", box).json()["features"]
    birds = get("kr_loomad_iii", box).json()["features"]
    assert "81501:004:0038" in {f["properties"]["tunnus"] for f in zones}
    assert "Ficedula parva (väike-kärbsenäpp)" in {f["properties"]["nimi"] for f in birds}


def test_features_are_not_repeated_across_samples() -> None:
    # The whole of Estonia: every saved VEP once, though some are in two samples' files
    response = get("kr_vep", bbox((21.0, 57.0, 29.0, 60.0)))

    features = response.json()["features"]
    assert len(features) == len(ids(features)) > 0


@pytest.mark.parametrize("layer", LAYERS)
def test_a_box_far_away_gives_nothing(layer: str) -> None:
    response = get(layer, bbox((24.70, 59.40, 24.80, 59.45)))  # Tallinn

    assert response.status_code == 200
    assert response.json()["features"] == []


@pytest.mark.parametrize(
    "cql",
    [
        "BBOX(shape,24.5,58.1,24.6,58.2)",  # no CRS
        "BBOX(geom,24.500000,58.100000,24.600000,58.200000,'EPSG:4326')",  # wrong field
        "BBOX(shape,24,58,25,59,'EPSG:4326')",  # not the fixed float format
        "nimi='Luitemaa looduskaitseala'",
        "BBOX(shape,24.500000,58.100000,24.600000,58.200000,'EPSG:4326') OR 1=1",
    ],
)
def test_other_filters_are_a_400(cql: str) -> None:
    assert get("kr_kaitseala", cql).status_code == 400
