import httpx
import pytest

from app.wfs.cache import TtlCache
from app.wfs.client import WfsError
from tests.conftest import load_fixture, make_wfs

URL = "https://wfs.test/geoserver/kataster/wfs"
LAYER = "kataster:ky_kehtiv"
FILTER = "tunnus='21401:001:0123'"
FOUND = load_fixture("kataster/ky_kehtiv_21401-001-0123.json")


def server_error(request: httpx.Request) -> httpx.Response:
    return httpx.Response(503)


def timeout(request: httpx.Request) -> httpx.Response:
    raise httpx.ReadTimeout("slow", request=request)


def connect_error(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("down", request=request)


@pytest.mark.parametrize(
    "first_failure",
    [server_error, timeout, connect_error],
    ids=["5xx", "timeout", "connect-error"],
)
async def test_retries_once_then_succeeds(first_failure) -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return first_failure(request) if calls == 1 else httpx.Response(200, json=FOUND)

    client, requests = make_wfs(handler)
    result = await client.get_features(URL, LAYER, FILTER)
    assert len(result.features) == 1
    assert len(requests) == 2


async def test_two_failures_raise() -> None:
    client, requests = make_wfs(lambda r: httpx.Response(500))
    with pytest.raises(WfsError, match="HTTP 500"):
        await client.get_features(URL, LAYER, FILTER)
    assert len(requests) == 2


async def test_4xx_is_not_retried() -> None:
    client, requests = make_wfs(lambda r: httpx.Response(400, text="bad filter"))
    with pytest.raises(WfsError, match="HTTP 400"):
        await client.get_features(URL, LAYER, FILTER)
    assert len(requests) == 1


async def test_non_json_body_raises() -> None:
    client, _ = make_wfs(lambda r: httpx.Response(200, text="<ows:ExceptionReport/>"))
    with pytest.raises(WfsError, match="invalid JSON"):
        await client.get_features(URL, LAYER, FILTER)


async def test_second_call_is_a_cache_hit(app_logs) -> None:
    client, requests = make_wfs(lambda r: httpx.Response(200, json=FOUND))
    first = await client.get_features(URL, LAYER, FILTER)
    second = await client.get_features(URL, LAYER, FILTER)

    assert len(requests) == 1
    assert second is first  # same result, same fetched_at
    miss, hit = app_logs("wfs_request")
    assert (miss["cache_hit"], hit["cache_hit"]) == (False, True)
    assert hit["feature_count"] == 1
    assert hit["layer"] == LAYER


async def test_not_found_is_cached() -> None:
    empty = {"type": "FeatureCollection", "features": [], "numberMatched": 0}
    client, requests = make_wfs(lambda r: httpx.Response(200, json=empty))
    await client.get_features(URL, LAYER, FILTER)
    await client.get_features(URL, LAYER, FILTER)
    assert len(requests) == 1


async def test_errors_are_not_cached() -> None:
    responses = iter([httpx.Response(503), httpx.Response(503), httpx.Response(200, json=FOUND)])
    client, requests = make_wfs(lambda r: next(responses))
    with pytest.raises(WfsError):
        await client.get_features(URL, LAYER, FILTER)
    result = await client.get_features(URL, LAYER, FILTER)
    assert len(result.features) == 1
    assert len(requests) == 3


async def test_logs_one_line_per_request(app_logs) -> None:
    client, _ = make_wfs(lambda r: httpx.Response(503))
    with pytest.raises(WfsError):
        await client.get_features(URL, LAYER, FILTER)
    (record,) = app_logs("wfs_request")  # one line, although two attempts were made
    assert record["error"] == "HTTP 503"
    assert record["attempts"] == 2
    assert record["cache_hit"] is False
    assert isinstance(record["duration_ms"], int)


def test_cache_expires_after_ttl() -> None:
    now = 0.0
    cache: TtlCache[str] = TtlCache(ttl_seconds=10, clock=lambda: now)
    cache.set("k", "v")
    now = 9.9
    assert cache.get("k") == "v"
    now = 10.0
    assert cache.get("k") is None


def test_cache_drops_oldest_when_full() -> None:
    cache: TtlCache[int] = TtlCache(ttl_seconds=10, max_entries=2)
    cache.set("a", 1)
    cache.set("b", 2)
    cache.set("c", 3)
    assert cache.get("a") is None
    assert (cache.get("b"), cache.get("c")) == (2, 3)


async def test_without_filter_and_with_property_names() -> None:
    client, requests = make_wfs(lambda r: httpx.Response(200, json=FOUND))
    await client.get_features(URL, "metsaregister:kl_rinne")
    await client.get_features(URL, LAYER, FILTER, property_names=["id", "pindala"])

    no_filter, with_names = requests
    assert "CQL_FILTER" not in no_filter.url.params
    assert "propertyName" not in no_filter.url.params
    assert no_filter.url.params["srsName"] == "EPSG:4326"
    assert with_names.url.params["CQL_FILTER"] == FILTER
    assert with_names.url.params["propertyName"] == "id,pindala"


async def test_count_is_sent_only_when_given() -> None:
    client, requests = make_wfs(lambda r: httpx.Response(200, json=FOUND))
    await client.get_features(URL, LAYER, FILTER)
    await client.get_features(URL, LAYER, FILTER, count=200)

    without, with_count = requests
    assert "count" not in without.url.params
    assert with_count.url.params["count"] == "200"


async def test_counts_are_cached_separately() -> None:
    client, requests = make_wfs(lambda r: httpx.Response(200, json=FOUND))
    await client.get_features(URL, LAYER, FILTER, count=10)
    await client.get_features(URL, LAYER, FILTER, count=200)
    await client.get_features(URL, LAYER, FILTER, count=200)
    assert [r.url.params["count"] for r in requests] == ["10", "200"]
