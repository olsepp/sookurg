import httpx
import pytest

from app.api.deps import get_tool_deps
from app.config import get_settings
from app.main import app
from app.tools import cadastral_unit, get_property
from app.tools.base import ToolDeps
from tests.conftest import fixture_server, is_eelis, is_teatis, load_codes, log_in, make_wfs

STATE = "21401:001:0123"  # 255 stands
NO_STANDS = "20301:001:0027"


@pytest.fixture
def api(api, fake_db):
    """The map endpoints need a session: every test here is logged in."""
    log_in(api, fake_db)
    return api


@pytest.mark.parametrize(
    "path",
    [
        f"/api/map/stands/{STATE}",
        f"/api/map/property-stands/{STATE}",
        f"/api/map/stands/{STATE}/SJ286-14",
        f"/api/map/protection/{STATE}",
        f"/api/map/property-protection/{STATE}",
        f"/api/map/notifications/{STATE}",
        f"/api/map/property-notifications/{STATE}",
        "/api/map/units-near?lon=24.494205&lat=58.209985",
    ],
)
def test_logged_out_is_401_without_a_request(api, deps, wfs_requests, path) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    api.cookies.clear()
    response = api.get(path)
    assert (response.status_code, response.json()) == (401, {"detail": "Palun logi sisse."})
    assert wfs_requests == []


def test_a_user_no_longer_allowed_is_401(api, deps, monkeypatch) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    monkeypatch.setattr(get_settings(), "allowed_emails", "teine@example.ee")
    assert api.get(f"/api/map/stands/{STATE}").status_code == 401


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


# --- Nature protection (spec 08 §7) -----------------------------------------------------------

NOTHING_NEAR = "30101:001:0044"
PROTECTION_DOWN = "Looduskaitse andmete teenus ei vastanud. Proovi hiljem uuesti."
CADASTRE_DOWN = "Katastri teenus ei vastanud. Proovi hiljem uuesti."
EMPTY = {"type": "FeatureCollection", "features": []}


def eelis_urls(requests: list[httpx.Request]) -> list[str]:
    return [str(r.url) for r in requests if is_eelis(r)]


def test_protection_of_a_unit(api, deps, wfs_requests, app_logs) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get(f"/api/map/protection/{STATE}")

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"cadastral_id", "geojson"}
    assert body["cadastral_id"] == STATE
    features = body["geojson"]["features"]
    assert len(features) == 60 + 18 + 36  # + species sites and compensation zones (spec 09)
    names = {f["properties"]["name"]: f["properties"] for f in features}
    lka = names["Luitemaa looduskaitseala"]
    assert (lka["kind"], lka["label"], lka["relation"], lka["overlap_pct"]) == (
        "protected_area",
        "looduskaitseala",
        "overlaps",
        99.7,
    )
    assert len(eelis_urls(wfs_requests)) == 14  # one per layer
    (log,) = app_logs("map_protection")
    assert (log["cadastral_id"], log["feature_count"], log["status"]) == (STATE, 114, 200)
    assert isinstance(log["duration_ms"], int)


@pytest.mark.parametrize("cadastral_id", [NOTHING_NEAR, "99999:999:9999"])
def test_protection_with_nothing_near_or_an_unknown_unit_is_empty(
    api, deps, app_logs, cadastral_id
) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get(f"/api/map/protection/{cadastral_id}")
    assert response.status_code == 200
    assert response.json() == {"cadastral_id": cadastral_id, "geojson": EMPTY}
    (log,) = app_logs("map_protection")
    assert (log["feature_count"], log["status"]) == (0, 200)


def test_protection_of_a_property_is_measured_against_the_property(api, deps) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    # The smallest unit of property 641740, as the panel asks for it.
    response = api.get("/api/map/property-protection/20301:002:0961")
    assert response.status_code == 200
    features = response.json()["geojson"]["features"]
    (park,) = [
        f["properties"]
        for f in features
        if f["properties"]["kind"] == "protected_area"
        and f["properties"]["name"] == "Taagepera mõisa park"
    ]
    # Unit 0961 alone only borders the park (docs/data-notes.md §6.3); the property overlaps it.
    assert (park["relation"], park["overlap_pct"]) == ("overlaps", 7.1)
    unit = api.get("/api/map/protection/20301:002:0961").json()["geojson"]["features"]
    (alone,) = [f["properties"] for f in unit if f["properties"]["name"] == "Taagepera mõisa park"]
    assert alone["relation"] == "borders"


def test_property_protection_of_a_unit_without_a_property(api, deps, app_logs) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    own = api.get("/api/map/property-protection/35402:003:0543")
    unit = api.get("/api/map/protection/35402:003:0543")
    assert own.status_code == 200
    assert own.json() == unit.json()
    assert len(own.json()["geojson"]["features"]) == 6  # 2 areas, 4 species sites
    (log,) = app_logs("map_property_protection")
    assert (log["cadastral_id"], log["feature_count"], log["status"]) == (
        "35402:003:0543",
        6,
        200,
    )


@pytest.mark.parametrize("path", ["protection", "property-protection"])
def test_protection_invalid_id_is_422_without_a_request(
    api, deps, wfs_requests, app_logs, path
) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get(f"/api/map/{path}/21401:001:0123' OR '1'='1")
    assert response.status_code == 422
    assert response.json() == {"detail": "Vigane katastritunnus."}
    assert wfs_requests == []
    (log,) = app_logs("map_" + path.replace("-", "_"))
    assert (log["cadastral_id"], log["status"]) == (None, 422)


@pytest.mark.parametrize("path", ["protection", "property-protection"])
@pytest.mark.parametrize(
    ("failing", "detail"), [("eelis:", PROTECTION_DOWN), ("kataster:", CADASTRE_DOWN)]
)
def test_protection_service_failure_is_503(api, settings, app_logs, path, failing, detail) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["typeNames"].startswith(failing):
            return httpx.Response(503)
        return fixture_server(request)

    wfs, _ = make_wfs(handler)
    app.dependency_overrides[get_tool_deps] = lambda: ToolDeps(wfs=wfs, settings=settings)
    response = api.get(f"/api/map/{path}/{PROPERTY_UNIT}")
    assert response.status_code == 503
    assert response.json() == {"detail": detail}
    (log,) = app_logs("map_" + path.replace("-", "_"))
    assert (log["cadastral_id"], log["status"]) == (PROPERTY_UNIT, 503)


def test_property_protection_with_too_many_units_is_409(api, settings, app_logs) -> None:
    wfs, requests = make_wfs(fixture_server)
    few = settings.model_copy(update={"max_property_units": 2})
    app.dependency_overrides[get_tool_deps] = lambda: ToolDeps(wfs=wfs, settings=few)
    response = api.get(f"/api/map/property-protection/{PROPERTY_UNIT}")
    assert response.status_code == 409
    assert response.json() == {"detail": "Kinnistul on liiga palju katastriüksusi."}
    assert eelis_urls(requests) == []
    (log,) = app_logs("map_property_protection")
    assert log["status"] == 409


async def test_a_tool_run_and_the_unit_endpoint_share_the_eelis_requests(
    api, deps, wfs_requests
) -> None:
    await cadastral_unit.run({"cadastral_id": STATE}, deps)
    app.dependency_overrides[get_tool_deps] = lambda: deps
    assert api.get(f"/api/map/protection/{STATE}").status_code == 200
    urls = eelis_urls(wfs_requests)
    assert len(urls) == len(set(urls)) == 14


async def test_a_tool_run_and_the_property_endpoint_share_the_eelis_requests(
    api, deps, wfs_requests
) -> None:
    # The bot asked by the property number, the panel by the smallest unit.
    await get_property.run({"cadastral_id": "", "property_id": "641740"}, deps)
    app.dependency_overrides[get_tool_deps] = lambda: deps
    assert api.get("/api/map/property-protection/20301:002:0961").status_code == 200
    urls = eelis_urls(wfs_requests)
    assert len(urls) == len(set(urls)) == 14


def test_protection_of_aneli_has_its_zone_and_species_sites(api, deps) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get("/api/map/protection/81501:004:0038")

    assert response.status_code == 200
    features = response.json()["geojson"]["features"]
    overlapping = [f["properties"] for f in features if f["properties"]["relation"] == "overlaps"]
    assert sorted((p["kind"], p["label"]) for p in overlapping) == [
        ("compensation_zone", "sihtkaitsevöönd"),
        ("species_site", "harilik kopsusamblik"),
        ("species_site", "väike-kärbsenäpp"),
    ]
    zone = next(p for p in overlapping if p["kind"] == "compensation_zone")
    assert (zone["name"], zone["area_type"], zone["in_listed_area"]) == (
        "Natura metsatoetus 2026",
        "SKV väljaspool Natura",
        False,
    )
    bird = next(p for p in overlapping if p["label"] == "väike-kärbsenäpp")
    assert (bird["species_latin"], bird["taxon"], bird["observed"]) == (
        "Ficedula parva",
        "linnud",
        "2022-04-19",
    )
    # Property scope gives the same: ANELI is a one-unit property
    whole = api.get("/api/map/property-protection/81501:004:0038")
    assert whole.json()["geojson"] == response.json()["geojson"]


# --- Forest notifications (spec 13 §7) --------------------------------------------------------

ABRAMI = ("86301:004:0445", "86301:004:0446", "86301:004:0447")  # property 855106
REGISTER_DOWN = "Metsaregistri teenus ei vastanud. Proovi hiljem uuesti."


def teatis_urls(requests: list[httpx.Request]) -> list[str]:
    return [str(r.url) for r in requests if is_teatis(r)]


def test_notifications_of_a_unit(api, deps, wfs_requests, app_logs) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get("/api/map/notifications/86301:004:0446")

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"cadastral_id", "geojson"}
    assert body["cadastral_id"] == "86301:004:0446"
    features = body["geojson"]["features"]
    assert len(features) == 6
    assert {f["properties"]["cadastral_id"] for f in features} == {"86301:004:0446"}
    assert sorted({f["properties"]["group"] for f in features}) == [
        "clear_cut",
        "regeneration",
        "tending",
    ]
    assert all(f["geometry"]["type"] in ("Polygon", "MultiPolygon") for f in features)
    assert len(teatis_urls(wfs_requests)) == 1
    (log,) = app_logs("map_notifications")
    assert (log["cadastral_id"], log["feature_count"], log["status"]) == ("86301:004:0446", 6, 200)
    assert isinstance(log["duration_ms"], int)


@pytest.mark.parametrize("cadastral_id", ABRAMI)
def test_notifications_of_a_property_from_any_unit(api, deps, app_logs, cadastral_id) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get(f"/api/map/property-notifications/{cadastral_id}")
    assert response.status_code == 200
    assert response.json()["cadastral_id"] == cadastral_id
    features = response.json()["geojson"]["features"]
    assert len(features) == 6
    # Each tied to the unit it lies on, whichever unit was asked for.
    assert {f["properties"]["cadastral_id"] for f in features} == {"86301:004:0446"}
    (log,) = app_logs("map_property_notifications")
    assert (log["cadastral_id"], log["feature_count"], log["status"]) == (cadastral_id, 6, 200)


def test_property_notifications_find_rows_filed_for_a_former_unit(api, deps) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    features = api.get("/api/map/property-notifications/66801:001:2757").json()["geojson"][
        "features"
    ]
    assert len(features) == 5
    assert {f["properties"]["filed_for"] for f in features} == {"65402:002:0100"}


@pytest.mark.parametrize("path", ["notifications", "property-notifications"])
@pytest.mark.parametrize("cadastral_id", [STATE, "99999:999:9999"])
def test_notifications_none_or_an_unknown_unit_is_empty(
    api, deps, app_logs, path, cadastral_id
) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get(f"/api/map/{path}/{cadastral_id}")
    assert response.status_code == 200
    assert response.json() == {"cadastral_id": cadastral_id, "geojson": EMPTY}
    (log,) = app_logs("map_" + path.replace("-", "_"))
    assert (log["feature_count"], log["status"]) == (0, 200)


def test_property_notifications_of_a_unit_without_a_property(api, deps) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    own = api.get("/api/map/property-notifications/35402:003:0543")
    unit = api.get("/api/map/notifications/35402:003:0543")
    assert own.status_code == unit.status_code == 200
    assert own.json() == unit.json()


@pytest.mark.parametrize("path", ["notifications", "property-notifications"])
def test_notifications_invalid_id_is_422_without_a_request(
    api, deps, wfs_requests, app_logs, path
) -> None:
    app.dependency_overrides[get_tool_deps] = lambda: deps
    response = api.get(f"/api/map/{path}/86301:004:0446' OR '1'='1")
    assert response.status_code == 422
    assert response.json() == {"detail": "Vigane katastritunnus."}
    assert wfs_requests == []
    (log,) = app_logs("map_" + path.replace("-", "_"))
    assert (log["cadastral_id"], log["status"]) == (None, 422)


@pytest.mark.parametrize("path", ["notifications", "property-notifications"])
@pytest.mark.parametrize(
    ("failing", "detail"),
    [("metsaregister:teatis", REGISTER_DOWN), ("kataster:", CADASTRE_DOWN)],
)
def test_notifications_service_failure_is_503(
    api, settings, app_logs, path, failing, detail
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["typeNames"].startswith(failing):
            return httpx.Response(503)
        return fixture_server(request)

    wfs, _ = make_wfs(handler)
    app.dependency_overrides[get_tool_deps] = lambda: ToolDeps(wfs=wfs, settings=settings)
    response = api.get(f"/api/map/{path}/{ABRAMI[1]}")
    assert response.status_code == 503
    assert response.json() == {"detail": detail}
    (log,) = app_logs("map_" + path.replace("-", "_"))
    assert (log["cadastral_id"], log["status"]) == (ABRAMI[1], 503)


def test_property_notifications_with_too_many_units_is_409(api, settings, app_logs) -> None:
    wfs, requests = make_wfs(fixture_server)
    few = settings.model_copy(update={"max_property_units": 2})
    app.dependency_overrides[get_tool_deps] = lambda: ToolDeps(wfs=wfs, settings=few)
    response = api.get(f"/api/map/property-notifications/{ABRAMI[0]}")
    assert response.status_code == 409
    assert response.json() == {"detail": "Kinnistul on liiga palju katastriüksusi."}
    assert teatis_urls(requests) == []
    (log,) = app_logs("map_property_notifications")
    assert log["status"] == 409


async def test_a_tool_run_and_the_unit_endpoint_share_the_teatis_request(
    api, deps, wfs_requests
) -> None:
    await cadastral_unit.run({"cadastral_id": ABRAMI[1]}, deps)
    app.dependency_overrides[get_tool_deps] = lambda: deps
    assert api.get(f"/api/map/notifications/{ABRAMI[1]}").status_code == 200
    assert len(teatis_urls(wfs_requests)) == 1


async def test_a_tool_run_and_the_property_endpoint_share_the_teatis_request(
    api, deps, wfs_requests
) -> None:
    # The bot asked by the property number, the panel by the smallest unit.
    await get_property.run({"cadastral_id": "", "property_id": "855106"}, deps)
    app.dependency_overrides[get_tool_deps] = lambda: deps
    assert api.get(f"/api/map/property-notifications/{ABRAMI[0]}").status_code == 200
    assert len(teatis_urls(wfs_requests)) == 1
