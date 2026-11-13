import httpx
import pytest

from app.codes import DEVELOPMENT_CLASSES, LAYERS, CodeLists
from app.main import app
from tests.conftest import fixture_server, load_codes, make_wfs, offline_app

URL = "https://wfs.test/geoserver/metsaregister/ows"


def down(request: httpx.Request) -> httpx.Response:
    return httpx.Response(503)


def test_fixture_lists_map_codes_to_names() -> None:
    codes = load_codes()
    assert codes.loaded
    assert codes.name("species", "MA") == "mänd"
    assert codes.name("species", "LV") == "hall lepp"
    assert codes.name("site_types", "SM") == "sambliku"
    assert codes.name("site_types", "MS") == "mustika"
    assert codes.name("ownership", "R") == "Riigiomand"
    assert codes.name("ownership", "F") == "Eraomand, füüsiline isik"
    assert codes.name("storeys", "1") == "esimene"
    assert codes.name("storeys", "J") == "järelkasvu"


def test_unknown_codes_fall_back_to_the_code() -> None:
    codes = load_codes()
    assert codes.name("species", "XX") == "XX"
    assert codes.name("no_such_list", "MA") == "MA"
    assert codes.name("species", None) is None
    assert CodeLists().name("species", "MA") == "MA"  # nothing loaded: still no failure


@pytest.mark.parametrize(
    ("code", "name"),
    [("K", "keskealine mets"), ("Y", "küps mets"), ("S", "selguseta ala"), ("-", None)],
)
def test_development_classes(code, name) -> None:
    assert CodeLists.development_class(code) == name


def test_development_class_table_covers_codes_in_use() -> None:
    assert set(DEVELOPMENT_CLASSES) == {"A", "S", "N", "L", "K", "V", "Y", "-"}
    assert CodeLists.development_class("Q") == "Q"
    assert CodeLists.development_class(None) is None


async def test_load_fetches_the_four_layers_without_a_filter() -> None:
    wfs, requests = make_wfs(fixture_server)
    codes = CodeLists()
    assert await codes.load(wfs, URL) is True

    assert sorted(r.url.params["typeNames"] for r in requests) == sorted(LAYERS.values())
    assert all("CQL_FILTER" not in r.url.params for r in requests)
    assert codes.name("species", "KU") == "kuusk"


async def test_load_failure_leaves_empty_lists_and_does_not_raise() -> None:
    wfs, _ = make_wfs(down)
    codes = CodeLists()
    assert await codes.load(wfs, URL) is False
    assert not codes.loaded
    assert codes.name("species", "MA") == "MA"


async def test_retry_at_most_once_per_minute() -> None:
    now = 0.0
    service_up = False

    def handler(request: httpx.Request) -> httpx.Response:
        return fixture_server(request) if service_up else httpx.Response(503)

    wfs, requests = make_wfs(handler)
    codes = CodeLists(retry_seconds=60, clock=lambda: now)
    await codes.load(wfs, URL)  # startup: fails
    failed_requests = len(requests)

    service_up = True
    now = 30.0
    await codes.ensure_loaded(wfs, URL)  # too soon: no request
    assert len(requests) == failed_requests
    assert not codes.loaded

    now = 61.0
    await codes.ensure_loaded(wfs, URL)
    assert codes.loaded
    assert codes.name("species", "MA") == "mänd"

    sent = len(requests)
    await codes.ensure_loaded(wfs, URL)  # loaded: nothing more
    assert len(requests) == sent


async def test_ensure_loaded_tries_at_once_if_never_attempted() -> None:
    wfs, requests = make_wfs(fixture_server)
    codes = CodeLists()
    await codes.ensure_loaded(wfs, URL)
    assert codes.loaded
    assert len(requests) == len(LAYERS)


def test_startup_loads_code_lists(monkeypatch) -> None:
    with offline_app(monkeypatch, fixture_server):
        assert app.state.codes.loaded
        assert app.state.codes.name("species", "MA") == "mänd"


def test_startup_works_when_the_service_is_down(monkeypatch) -> None:
    with offline_app(monkeypatch, down) as client:
        assert client.get("/api/health").json()["status"] == "ok"
        assert not app.state.codes.loaded
