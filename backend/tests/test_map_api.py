import httpx
import pytest

from app.api.deps import get_tool_deps
from app.main import app
from app.tools.base import ToolDeps
from tests.conftest import fixture_server, load_codes, make_wfs

STATE = "21401:001:0123"  # 255 stands
NO_STANDS = "20301:001:0027"


def stand_requests(requests: list[httpx.Request]) -> list[httpx.Request]:
    return [r for r in requests if r.url.params["typeNames"] == "metsaregister:eraldis"]


def test_stands_of_a_parcel(api, deps, wfs_requests, app_logs) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get(f"/api/map/stands/{STATE}")

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"cadastral_id", "geojson"}  # the tool's result for the model is not here
    assert body["cadastral_id"] == STATE
    assert body["geojson"]["type"] == "FeatureCollection"
    features = body["geojson"]["features"]
    assert len(features) == 255
    assert all(
        set(f["properties"]) == {"stand", "main_species_code", "main_species", "area_ha"}
        for f in features
    )
    assert "SJ286-14" in {f["properties"]["stand"] for f in features}
    assert all(f["geometry"]["type"] == "MultiPolygon" for f in features)

    (request,) = wfs_requests
    assert request.url.params["CQL_FILTER"] == "katastri_nr='21401:001:0123'"
    (log,) = app_logs("map_stands")
    assert (log["cadastral_id"], log["feature_count"], log["status"]) == (STATE, 255, 200)
    assert isinstance(log["duration_ms"], int)
    assert len(app_logs("wfs_request")) == 1


def test_url_encoded_id_is_accepted(api, deps) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get("/api/map/stands/21401%3A001%3A0123")
    assert response.status_code == 200
    assert response.json()["cadastral_id"] == STATE


def test_repeated_request_uses_the_cache(api, deps, wfs_requests) -> None:
    """Same deps as the chat tools: the checkbox and a stands question share one WFS request."""
    app.dependency_overrides[get_tool_deps] = lambda: deps
    first = api.get(f"/api/map/stands/{STATE}")
    second = api.get(f"/api/map/stands/{STATE}")
    assert first.json() == second.json()
    assert len(stand_requests(wfs_requests)) == 1


@pytest.mark.parametrize(
    "bad",
    [
        "21401:1:123",
        "abc",
        "21401:001:0123' OR '1'='1",
        "２１４０１:００１:０１２３",
        "21401:001:01234",
    ],
)
def test_invalid_id_is_422_without_a_request(api, deps, wfs_requests, app_logs, bad) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get(f"/api/map/stands/{bad}")

    assert response.status_code == 422
    assert response.json() == {"detail": "Vigane katastritunnus."}
    assert wfs_requests == []
    (log,) = app_logs("map_stands")
    assert log["status"] == 422
    assert log["cadastral_id"] is None  # the raw value is not logged


def test_parcel_without_stands_gives_an_empty_collection(api, deps, app_logs) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get(f"/api/map/stands/{NO_STANDS}")

    assert response.status_code == 200
    assert response.json() == {
        "cadastral_id": NO_STANDS,
        "geojson": {"type": "FeatureCollection", "features": []},
    }
    (log,) = app_logs("map_stands")
    assert (log["feature_count"], log["status"]) == (0, 200)


def test_service_failure_is_503(api, settings, app_logs) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["typeNames"] == "metsaregister:eraldis":
            return httpx.Response(503)
        return fixture_server(request)

    wfs, _ = make_wfs(handler)
    failing = ToolDeps(wfs=wfs, settings=settings, codes=load_codes())
    app.dependency_overrides[get_tool_deps] = lambda: failing
    response = api.get(f"/api/map/stands/{STATE}")

    assert response.status_code == 503
    assert response.json() == {"detail": "Metsaregistri teenus ei vastanud. Proovi hiljem uuesti."}
    (log,) = app_logs("map_stands")
    assert (log["cadastral_id"], log["status"]) == (STATE, 503)


# --- One stand's composition, for the map popup ---------------------------------------------


def test_stand_composition(api, deps, app_logs) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get(f"/api/map/stands/{STATE}/SJ286-14")

    assert response.status_code == 200
    assert response.json() == {
        "cadastral_id": STATE,
        "stand": "SJ286-14",
        "area_ha": 1.1,
        "mean_age": 98,
        "inventory_date": "2012-01-01",
        "storeys": [
            {
                "storey": "esimene",
                "composition": "10MA",
                "species": [
                    {
                        "species": "mänd",
                        "share_pct": 100,
                        "age": 87,
                        "height_m": 16,
                        "diameter_cm": 24,
                        "basal_area_m2_ha": 0,
                        "growing_stock_m3_ha": 125,
                        "dominant": True,
                    }
                ],
            }
        ],
    }
    (log,) = app_logs("map_stand")
    assert (log["cadastral_id"], log["stand"], log["status"]) == (STATE, "SJ286-14", 200)
    assert isinstance(log["duration_ms"], int)


def test_stand_without_a_quarter(api, deps) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get("/api/map/stands/10501:001:0003/4")
    assert response.status_code == 200
    assert response.json()["storeys"][0]["composition"] == "8KS1KU1MA"


@pytest.mark.parametrize(
    ("path", "detail"),
    [
        ("21401:1:123/SJ286-14", "Vigane katastritunnus."),
        (f"{STATE}/SJ286 14", "Vigane eraldise nimi."),
        (f"{STATE}/14' OR '1'='1", "Vigane eraldise nimi."),
    ],
)
def test_invalid_stand_request_is_422_without_a_request(
    api, deps, wfs_requests, app_logs, path, detail
) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get(f"/api/map/stands/{path}")

    assert response.status_code == 422
    assert response.json() == {"detail": detail}
    assert wfs_requests == []
    (log,) = app_logs("map_stand")
    assert (log["stand"], log["status"]) == (None, 422)


def test_unknown_stand_is_404(api, deps, app_logs) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get(f"/api/map/stands/{STATE}/SJ286-999")
    assert response.status_code == 404
    assert response.json() == {"detail": "Sellel katastriüksusel pole selle nimega eraldist."}
    (log,) = app_logs("map_stand")
    assert log["status"] == 404


def test_ambiguous_stand_is_409(api, deps) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get("/api/map/stands/30101:001:0044/13")  # two records named "13"
    assert response.status_code == 409
    assert response.json() == {"detail": "Registris on selle nimega mitu eraldist."}


@pytest.mark.parametrize("failing", ["metsaregister:eraldis", "metsaregister:eraldis_element"])
def test_stand_service_failure_is_503(api, settings, app_logs, failing) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["typeNames"] == failing:
            return httpx.Response(503)
        return fixture_server(request)

    wfs, _ = make_wfs(handler)
    failing_deps = ToolDeps(wfs=wfs, settings=settings, codes=load_codes())
    app.dependency_overrides[get_tool_deps] = lambda: failing_deps
    response = api.get(f"/api/map/stands/{STATE}/SJ286-14")

    assert response.status_code == 503
    assert response.json() == {"detail": "Metsaregistri teenus ei vastanud. Proovi hiljem uuesti."}
    (log,) = app_logs("map_stand")
    assert log["status"] == 503


# --- A property's stands, for the "Eraldised" checkbox in property scope (spec 07 §7) --------

PROPERTY_UNIT = "35402:002:0664"  # property 149838: 3 units, 28 stands


def test_stands_of_a_property(api, deps, wfs_requests, app_logs) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get(f"/api/map/property-stands/{PROPERTY_UNIT}")

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"cadastral_id", "geojson"}
    assert body["cadastral_id"] == PROPERTY_UNIT
    features = body["geojson"]["features"]
    assert len(features) == 28
    assert {f["properties"]["cadastral_id"] for f in features} == {
        "28401:001:0640",
        "35402:002:0664",
        "35402:003:0542",
    }
    # The units are looked up without outlines: the panel has drawn them already.
    unit_request, property_request, _ = wfs_requests
    assert property_request.url.params["propertyName"] == "tunnus"
    (log,) = app_logs("map_property_stands")
    assert (log["cadastral_id"], log["feature_count"], log["status"]) == (PROPERTY_UNIT, 28, 200)


def test_property_stands_of_a_unit_without_a_property(api, deps) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get("/api/map/property-stands/35402:003:0543")
    assert response.status_code == 200
    assert response.json()["geojson"]["features"] == []


def test_property_stands_invalid_id_is_422(api, deps, wfs_requests) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get("/api/map/property-stands/35402:002:0664' OR '1'='1")
    assert response.status_code == 422
    assert response.json() == {"detail": "Vigane katastritunnus."}
    assert wfs_requests == []


def test_property_with_too_many_units_is_409(api, settings) -> None:
    wfs, _ = make_wfs(fixture_server)
    few = settings.model_copy(update={"max_property_units": 2})
    app.dependency_overrides[get_tool_deps] = lambda: ToolDeps(
        wfs=wfs, settings=few, codes=load_codes()
    )
    response = api.get(f"/api/map/property-stands/{PROPERTY_UNIT}")
    assert response.status_code == 409
    assert response.json() == {"detail": "Kinnistul on liiga palju katastriüksusi."}


@pytest.mark.parametrize(
    ("layer", "detail"),
    [
        ("kataster:ky_kehtiv", "Katastri teenus ei vastanud. Proovi hiljem uuesti."),
        ("metsaregister:eraldis", "Metsaregistri teenus ei vastanud. Proovi hiljem uuesti."),
    ],
)
def test_property_stands_service_failure_is_503(api, settings, app_logs, layer, detail) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["typeNames"] == layer:
            return httpx.Response(503)
        return fixture_server(request)

    wfs, _ = make_wfs(handler)
    failing = ToolDeps(wfs=wfs, settings=settings, codes=load_codes())
    app.dependency_overrides[get_tool_deps] = lambda: failing
    response = api.get(f"/api/map/property-stands/{PROPERTY_UNIT}")
    assert response.status_code == 503
    assert response.json() == {"detail": detail}
    (log,) = app_logs("map_property_stands")
    assert log["status"] == 503
