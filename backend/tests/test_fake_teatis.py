"""The fake WFS's forest notification branch: it emulates ``BBOX`` over the saved responses
(spec 13 T1)."""

import httpx
import pytest

from tests.conftest import fixture_server, load_fixture

# The boxes the fixtures were saved for: each land's bounds grown by 50 m, rounded outward.
SAVED_BOXES = {
    "855106": (23.731390, 58.422880, 23.811491, 58.463298),
    "26056050": (24.670134, 58.907793, 24.680835, 58.914716),
    "18803-003-0119": (24.661165, 58.598613, 24.700636, 58.620950),
    "27701-005-0680": (25.200327, 58.902018, 25.284747, 58.939990),
    "50403-002-0730": (24.383299, 58.849470, 24.389964, 58.856792),
    "32101-001-0120": (27.226709, 59.367942, 27.235992, 59.374305),
    "21401-001-0123": (24.484847, 58.151539, 24.532205, 58.212818),
    "149838": (26.900668, 58.074909, 26.940001, 58.099846),
    "641740": (25.658432, 57.993160, 25.666795, 57.996209),
    "10501-001-0003": (25.226007, 58.177880, 25.234749, 58.183292),
}
FIELDS = "shape,teatise_nr,katastri_nr,too_kood"


def bbox(box: tuple[float, float, float, float]) -> str:
    return "BBOX(shape,{:.6f},{:.6f},{:.6f},{:.6f},'EPSG:4326')".format(*box)


def get(cql: str, property_name: str | None = None) -> httpx.Response:
    params = {"typeNames": "metsaregister:teatis", "CQL_FILTER": cql}
    if property_name:
        params["propertyName"] = property_name
    request = httpx.Request(
        "GET", "https://gsavalik.envir.ee/geoserver/metsaregister/ows", params=params
    )
    return fixture_server(request)


def ids(features: list[dict]) -> set[str]:
    return {f["id"] for f in features}


# The real service also returned these, though they lie up to ~46 m outside the box asked for
# (docs/data-notes.md §7); the fake keeps to the box. All are neighbours' rows.
OUTSIDE_THE_BOX = {
    "teatis.55592",
    "teatis.131005",
    "teatis.34909",
    "teatis.40105",
    "teatis.41738",
    "teatis.122883",
    "teatis.63075",
    "teatis.87371",
}


@pytest.mark.parametrize("sample", SAVED_BOXES)
def test_a_saved_box_gives_its_rows(sample: str) -> None:
    response = get(bbox(SAVED_BOXES[sample]))

    assert response.status_code == 200
    saved = load_fixture(f"metsaregister/teatis_{sample}.json")["features"]
    # The fake compares bounding boxes, the real service geometries: it may give more.
    assert ids(saved) - OUTSIDE_THE_BOX <= ids(response.json()["features"])


def test_a_box_inside_the_unit_finds_its_notifications() -> None:
    # A small box in stand 7 of 86301:004:0446 (property 855106)
    response = get(bbox((23.786, 58.4615, 23.787, 58.462)))

    rows = response.json()["features"]
    assert "50001248681" in {r["properties"]["teatise_nr"] for r in rows}
    assert response.json()["numberMatched"] == len(rows)


def test_rows_are_not_repeated_across_samples() -> None:
    response = get(bbox((21.0, 57.0, 29.0, 60.0)))  # the whole of Estonia

    rows = response.json()["features"]
    assert len(rows) == len({r["id"] for r in rows}) > 0


def test_property_name_keeps_only_the_fields_asked_for() -> None:
    response = get(bbox(SAVED_BOXES["855106"]), FIELDS)

    row = response.json()["features"][0]
    assert set(row["properties"]) == {"teatise_nr", "katastri_nr", "too_kood"}
    assert row["geometry"]["type"] == "MultiPolygon"


def test_a_box_far_away_gives_nothing() -> None:
    response = get(bbox((24.70, 59.40, 24.80, 59.45)))  # Tallinn

    assert response.status_code == 200
    assert response.json()["features"] == []


@pytest.mark.parametrize(
    "cql",
    [
        "BBOX(shape,23.7,58.4,23.8,58.5)",  # no CRS
        "BBOX(geom,23.700000,58.400000,23.800000,58.500000,'EPSG:4326')",  # wrong field
        "BBOX(shape,23,58,24,59,'EPSG:4326')",  # not the fixed float format
        "katastri_nr='86301:004:0446'",
        "BBOX(shape,23.700000,58.400000,23.800000,58.500000,'EPSG:4326') OR 1=1",
    ],
)
def test_other_filters_are_a_400(cql: str) -> None:
    assert get(cql).status_code == 400
