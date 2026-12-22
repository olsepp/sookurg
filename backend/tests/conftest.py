"""Shared test helpers: a fake Anthropic client, a fake WFS, in-memory repositories, and an
app client wired to all of them."""

import copy
import functools
import json
import logging
import re
from collections.abc import AsyncIterator, Callable, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from anthropic.types import TextBlock, ThinkingBlock, ToolUseBlock
from fastapi.testclient import TestClient
from shapely.geometry import shape

from app import main as app_main
from app.api.deps import get_anthropic_client, get_conversation_repo, get_user_repo
from app.auth import SESSION_COOKIE
from app.codes import LAYERS, CodeLists, parse_layer
from app.config import Settings, get_settings
from app.db.repo import User
from app.main import app
from app.tools.base import ToolDeps
from app.wfs.cache import TtlCache
from app.wfs.client import WfsClient
from tests.fakes import FakeConversationRepo, FakeDb, FakeUserRepo

FIXTURES = Path(__file__).parent / "fixtures"


def load_fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_bytes())


def load_codes() -> CodeLists:
    """Code lists from the saved classifier layers."""
    return CodeLists(
        {
            name: parse_layer(load_fixture(f"metsaregister/{layer.split(':')[1]}.json"))
            for name, layer in LAYERS.items()
        }
    )


# --- A fake WFS server over the saved fixtures ---------------------------------------------

CADASTRE_FILTER = re.compile(r"^tunnus='(?P<id>[\d:]+)'$")
PROPERTY_FILTER = re.compile(r"^kinnistu='(?P<id>\d+)'$")
UNITS_FILTER = re.compile(
    r"^(?:kinnistu IN \((?P<properties>[^)]*)\))?(?: OR )?(?:tunnus IN \((?P<units>[^)]*)\))?$"
)
SEARCH_FILTER = re.compile(
    r"^(?:l_aadress IN \((?P<names>[^)]*)\)|\((?P<prefix>l_aadress LIKE [^)]*)\))"
    r"(?: AND \((?P<place>[^)]*)\))?$"
)
STANDS_FILTER = re.compile(
    r"^katastri_nr='(?P<id>[\d:]+)'"
    r"(?: AND eraldise_nr=(?P<nr>\d+))?"
    r"(?: AND kvartali_nr='(?P<quarter>\w+)')?$"
)
STANDS_IN_FILTER = re.compile(r"^katastri_nr IN \((?P<ids>[^)]*)\)$")
ELEMENTS_FILTER = re.compile(r"^eraldis_id=(?P<id>\d+)$")
NUMBER = r"-?\d+\.\d+"
BBOX_FILTER = re.compile(
    rf"^BBOX\((?P<field>\w+),(?P<minx>{NUMBER}),(?P<miny>{NUMBER}),"
    rf"(?P<maxx>{NUMBER}),(?P<maxy>{NUMBER}),'EPSG:4326'\)$"
)
QUOTED = re.compile(r"'([^']*)'")
EMPTY = {"type": "FeatureCollection", "features": [], "numberMatched": 0}

# Saved first-step name searches: (first name variant, first place variant, prefix) in lower
# case -> fixture. Any other search finds nothing, like a real search for an unknown name.
SEARCHES = {
    ("kõnnu", "", False): "search_konnu",
    ("kõnnu", "tõrva", False): "search_konnu_torva",
    ("ronni", "kanepi", False): "search_ronni_kanepi",
    ("ronn", "kanepi", True): "search_ronn_kanepi_prefix",
    ("kase", "", False): "search_kase",
}


def fixture_or_empty(name: str) -> dict:
    path = FIXTURES / name
    return json.loads(path.read_bytes()) if path.exists() else copy.deepcopy(EMPTY)


def collection(features: list[dict]) -> dict:
    n = len(features)
    return {
        "type": "FeatureCollection",
        "features": copy.deepcopy(features),
        "numberMatched": n,
        "numberReturned": n,
    }


@functools.cache
def cadastre_units() -> dict[str, dict]:
    """Every saved cadastral unit with all its fields and geometry (``ky_kehtiv_<id>.json``
    and ``kinnistu_<number>.json``), by cadastral number: the fake cadastre's table."""
    units: dict[str, dict] = {}
    for pattern in ("ky_kehtiv_*.json", "kinnistu_*.json"):
        for path in sorted((FIXTURES / "kataster").glob(pattern)):
            if path.stem.startswith("ky_kehtiv_bbox_"):
                continue
            for feature in json.loads(path.read_bytes())["features"]:
                units[feature["properties"]["tunnus"]] = feature
    return units


@functools.cache
def cadastre_bbox_units() -> list[tuple[tuple[float, float, float, float], dict]]:
    """The fake cadastre's table for ``BBOX``: every saved unit, plus the units of the saved
    ``BBOX`` answers (``ky_kehtiv_bbox_<lon>_<lat>.json``, only the fields ``units_near``
    asks for), each with its bounding box. A unit saved with all its fields wins."""
    units = dict(cadastre_units())
    for path in sorted((FIXTURES / "kataster").glob("ky_kehtiv_bbox_*.json")):
        for feature in json.loads(path.read_bytes())["features"]:
            units.setdefault(feature["properties"]["tunnus"], feature)
    return [(shape(u["geometry"]).bounds, u) for u in units.values() if u.get("geometry")]


def cadastre_query(cql: str) -> dict | None:
    """The fake cadastre's answer to the filters the tools send; None for any other."""
    units = cadastre_units().values()
    if m := CADASTRE_FILTER.match(cql):
        return collection([u for u in units if u["properties"]["tunnus"] == m["id"]])
    if m := PROPERTY_FILTER.match(cql):
        return collection([u for u in units if u["properties"]["kinnistu"] == m["id"]])
    if (m := UNITS_FILTER.match(cql)) and (m["properties"] or m["units"]):
        properties = set(QUOTED.findall(m["properties"] or ""))
        tunnus = set(QUOTED.findall(m["units"] or ""))
        return collection(
            [
                u
                for u in units
                if u["properties"]["kinnistu"] in properties or u["properties"]["tunnus"] in tunnus
            ]
        )
    if m := SEARCH_FILTER.match(cql):
        names = QUOTED.findall(m["names"] or m["prefix"])
        places = QUOTED.findall(m["place"] or "")
        key = (
            names[0].rstrip("%").lower(),
            places[0].rstrip("%").lower() if places else "",
            m["prefix"] is not None,
        )
        name = SEARCHES.get(key)
        return load_fixture(f"kataster/{name}.json") if name else copy.deepcopy(EMPTY)
    return None


def with_count(data: dict, count: str | None) -> dict:
    """Emulate ``count``: at most this many features; ``numberMatched`` still counts all."""
    if count is None:
        return data
    features = data["features"][: int(count)]
    return {**data, "features": features, "numberReturned": len(features)}


def select_properties(data: dict, names: str | None) -> dict:
    """Emulate ``propertyName``: keep only these attributes. The geometry is dropped unless
    its field (``geometry_name``: ``geom`` in the cadastre, ``shape`` in the forest register)
    is one of them."""
    if not names:
        return data
    keep = names.split(",")
    features = [
        {
            **f,
            "geometry": f.get("geometry") if f.get("geometry_name") in keep else None,
            "properties": {k: f["properties"][k] for k in keep if k in f["properties"]},
        }
        for f in data["features"]
    ]
    return {**data, "features": features}


def saved_stand_lookup(match: re.Match, names: str | None) -> dict | None:
    """The saved response of a single-stand lookup with geometry (the exact request
    get_stand_composition sends), if there is one: ``eraldis_<id>_<quarter>-<nr>.json``."""
    if not (match["nr"] and match["quarter"] and names and "shape" in names.split(",")):
        return None
    name = f"eraldis_{match['id'].replace(':', '-')}_{match['quarter']}-{match['nr']}.json"
    path = FIXTURES / "metsaregister" / name
    return json.loads(path.read_bytes()) if path.exists() else None


def unit_stands(cadastral_id: str) -> list[dict]:
    """A unit's saved stands (``eraldis_<id>.json``), none if there is no such file."""
    return fixture_or_empty(f"metsaregister/eraldis_{cadastral_id.replace(':', '-')}.json")[
        "features"
    ]


@functools.cache
def saved_features(folder: str, layer: str) -> list[tuple[tuple[float, float, float, float], dict]]:
    """Every saved feature of a layer queried by ``BBOX`` (``<folder>/<layer>_<sample>.json``,
    all samples, deduplicated by feature ID), with its bounding box: the fake service's table.
    EELIS layers are in ``eelis/``, forest notifications (``teatis``) in ``metsaregister/``."""
    features: dict[str, dict] = {}
    for path in sorted((FIXTURES / folder).glob(f"{layer}_*.json")):
        if path.stem.rsplit("_", 1)[0] != layer:  # kr_yksikobjekti_* vs kr_yksikobjektid_*
            continue
        for feature in json.loads(path.read_bytes())["features"]:
            features.setdefault(feature["id"], feature)
    return [(shape(f["geometry"]).bounds, f) for f in features.values()]


def in_box(table: list[tuple[tuple[float, float, float, float], dict]], match: re.Match) -> dict:
    """Emulates ``BBOX``: every feature of the table whose bounding box meets the box. Like
    the real service, a feature comes whole, never clipped to the box."""
    minx, miny, maxx, maxy = (float(match[k]) for k in ("minx", "miny", "maxx", "maxy"))
    return collection(
        [
            f
            for (fminx, fminy, fmaxx, fmaxy), f in table
            if fminx <= maxx and fmaxx >= minx and fminy <= maxy and fmaxy >= miny
        ]
    )


def bbox_query(folder: str, layer: str, match: re.Match) -> dict:
    """Emulates ``BBOX`` on a layer's saved features (``shape`` is its geometry field)."""
    return in_box(saved_features(folder, layer), match)


def fixture_server(request: httpx.Request) -> httpx.Response:
    """Answers cadastre, forest register and EELIS requests from tests/fixtures/, like
    GeoServer: unknown units and stands give an empty FeatureCollection. Only the filters our
    tools send are understood; anything else is a 400. Emulates ``propertyName``, ``count``
    and, for the cadastre, EELIS and forest notifications (``metsaregister:teatis``),
    ``BBOX``."""
    params = request.url.params
    layer = params.get("typeNames", "")
    cql = params.get("CQL_FILTER")

    bbox = BBOX_FILTER.match(cql) if cql else None
    if layer == "kataster:ky_kehtiv" and bbox and bbox["field"] == "geom":
        data = in_box(cadastre_bbox_units(), bbox)
    elif layer == "kataster:ky_kehtiv" and cql and (found := cadastre_query(cql)) is not None:
        data = found
        if CADASTRE_FILTER.match(cql) and not data["features"]:
            data = load_fixture("kataster/ky_kehtiv_not_found.json")
    elif layer.startswith("metsaregister:kl_") and cql is None:
        data = load_fixture(f"metsaregister/{layer.split(':')[1]}.json")
    elif layer == "metsaregister:eraldis" and cql and (m := STANDS_FILTER.match(cql)):
        if saved := saved_stand_lookup(m, params.get("propertyName")):
            return httpx.Response(200, json=saved)
        data = fixture_or_empty(f"metsaregister/eraldis_{m['id'].replace(':', '-')}.json")
        data["features"] = [
            f
            for f in data["features"]
            if (m["nr"] is None or f["properties"]["eraldise_nr"] == int(m["nr"]))
            and (m["quarter"] is None or f["properties"]["kvartali_nr"] == m["quarter"])
        ]
    elif layer == "metsaregister:eraldis" and cql and (m := STANDS_IN_FILTER.match(cql)):
        data = collection([f for id_ in QUOTED.findall(m["ids"]) for f in unit_stands(id_)])
    elif layer == "metsaregister:eraldis_element" and cql and (m := ELEMENTS_FILTER.match(cql)):
        data = fixture_or_empty(f"metsaregister/eraldis_element_{m['id']}.json")
    elif layer.startswith("eelis:") and bbox and bbox["field"] == "shape":
        data = bbox_query("eelis", layer.removeprefix("eelis:"), bbox)
    elif layer == "metsaregister:teatis" and bbox and bbox["field"] == "shape":
        data = bbox_query("metsaregister", "teatis", bbox)
    else:
        return httpx.Response(400, text=f"unexpected request: {request.url}")
    data = with_count(select_properties(data, params.get("propertyName")), params.get("count"))
    return httpx.Response(200, json=data)


def is_eelis(request: httpx.Request) -> bool:
    return request.url.params.get("typeNames", "").startswith("eelis:")


def is_teatis(request: httpx.Request) -> bool:
    return request.url.params.get("typeNames", "") == "metsaregister:teatis"


def is_land_lookup(request: httpx.Request) -> bool:
    """A request of the extra lookups on a unit's or property's land: nature protection
    (EELIS) and forest notifications (``teatis``)."""
    return is_eelis(request) or is_teatis(request)


def with_land_lookups(
    handler: Callable[[httpx.Request], httpx.Response],
) -> Callable[[httpx.Request], httpx.Response]:
    """``handler`` for every request except the land lookups' (EELIS and ``teatis``), which
    the saved fixtures answer: for tests that script the cadastre's answers to a tool that
    also looks up protection and notifications."""
    return lambda request: fixture_server(request) if is_land_lookup(request) else handler(request)


def make_wfs(
    handler: Callable[[httpx.Request], httpx.Response],
) -> tuple[WfsClient, list[httpx.Request]]:
    """A real WfsClient over httpx.MockTransport. Returns the client and the requests it sent."""
    requests: list[httpx.Request] = []

    def recording(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return handler(request)

    http = httpx.AsyncClient(transport=httpx.MockTransport(recording))
    return WfsClient(http, TtlCache(ttl_seconds=3600)), requests


@dataclass
class FakeResponse:
    """One scripted model response: streamed text, then optional tool calls."""

    chunks: list[str] = field(default_factory=list)
    tool_uses: list[tuple[str, str, object]] = field(default_factory=list)  # (id, name, input)
    stop_reason: str | None = None  # default: "tool_use" if there are tool calls, else end_turn
    error: Exception | None = None  # raised after the chunks

    def content(self) -> list:
        """The final content blocks, as real SDK objects (thinking first, like the API)."""
        blocks: list = [ThinkingBlock(type="thinking", thinking="", signature="sig")]
        if self.chunks:
            blocks.append(TextBlock(type="text", text="".join(self.chunks)))
        blocks += [
            ToolUseBlock(type="tool_use", id=id_, name=name, input=input_)
            for id_, name, input_ in self.tool_uses
        ]
        return blocks

    def final_stop_reason(self) -> str:
        return self.stop_reason or ("tool_use" if self.tool_uses else "end_turn")


def text(*chunks: str, stop_reason: str | None = None) -> FakeResponse:
    return FakeResponse(chunks=list(chunks), stop_reason=stop_reason)


def tool_call(*calls: tuple[str, str, object], chunks: list[str] | None = None) -> FakeResponse:
    return FakeResponse(chunks=chunks or [], tool_uses=list(calls))


class FakeStream:
    """Mimics the SDK's AsyncMessageStream: text_stream + get_final_message()."""

    def __init__(self, response: FakeResponse) -> None:
        self._response = response
        self.text_stream = self._text()

    async def _text(self) -> AsyncIterator[str]:
        for chunk in self._response.chunks:
            yield chunk
        if self._response.error is not None:
            raise self._response.error

    async def get_final_message(self) -> SimpleNamespace:
        return SimpleNamespace(
            content=self._response.content(),
            stop_reason=self._response.final_stop_reason(),
            usage=SimpleNamespace(input_tokens=11, output_tokens=7),
        )

    async def __aenter__(self) -> FakeStream:
        return self

    async def __aexit__(self, *exc: object) -> None:
        return None


@dataclass
class FakeMessages:
    """``responses`` are returned in order, one per stream() call. When it is empty, every
    call returns the single response described by ``chunks``/``stop_reason``/``error``
    (the spec 01 behaviour)."""

    chunks: list[str] = field(default_factory=lambda: ["Tere", ", metsaomanik!"])
    stop_reason: str = "end_turn"
    error: Exception | None = None
    responses: list[FakeResponse] = field(default_factory=list)
    calls: list[dict] = field(default_factory=list)

    def stream(self, **kwargs: object) -> FakeStream:
        # Deep copy: the agent keeps appending to the same messages list afterwards.
        self.calls.append(copy.deepcopy(kwargs))
        if self.responses:
            return FakeStream(self.responses.pop(0))
        return FakeStream(FakeResponse(self.chunks, [], self.stop_reason, self.error))


@dataclass
class FakeClient:
    messages: FakeMessages = field(default_factory=FakeMessages)

    def script(self, *responses: FakeResponse) -> None:
        self.messages.responses = list(responses)


@pytest.fixture
def settings() -> Settings:
    return Settings(_env_file=None, anthropic_api_key="test-key")


@pytest.fixture
def fake_client() -> FakeClient:
    return FakeClient()


# Every email the API tests use (ALLOWED_EMAILS); not.allowed@example.ee is left out.
TEST_ALLOWED_EMAILS = ",".join(
    f"{name}@example.ee" for name in ("oliver", "teine", "keegi", "omanik", "a", "b")
)


def log_in(api: TestClient, db: FakeDb, email: str = "oliver@example.ee") -> User:
    """Make ``api`` send the session cookie of a new user in ``db`` (no argon2, no
    /api/auth round trip)."""
    user = db.add_user(email)
    token = f"token-{user.id}"
    db.add_session(user.id, token)
    api.cookies.set(SESSION_COOKIE, token)
    return user


@pytest.fixture
def fake_db() -> FakeDb:
    """The in-memory database behind the ``api`` client. ``fake_db.down = True`` simulates
    Postgres being unreachable."""
    return FakeDb()


@pytest.fixture
def api(
    fake_client: FakeClient, fake_db: FakeDb, monkeypatch: pytest.MonkeyPatch
) -> Iterator[TestClient]:
    with offline_app(monkeypatch, fixture_server) as client:
        app.dependency_overrides[get_anthropic_client] = lambda: fake_client
        app.dependency_overrides[get_user_repo] = lambda: FakeUserRepo(fake_db)
        app.dependency_overrides[get_conversation_repo] = lambda: FakeConversationRepo(fake_db)
        monkeypatch.setattr(get_settings(), "allowed_emails", TEST_ALLOWED_EMAILS)
        yield client
    app.dependency_overrides.clear()


def offline_app(
    monkeypatch: pytest.MonkeyPatch, handler: Callable[[httpx.Request], httpx.Response]
) -> TestClient:
    """A TestClient whose app talks to ``handler`` instead of the real WFS services
    (startup loads the code lists through it)."""

    def make_http_client(timeout: float) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(handler), timeout=timeout)

    monkeypatch.setattr(app_main, "make_http_client", make_http_client)
    return TestClient(app)


@pytest.fixture
def app_logs(caplog: pytest.LogCaptureFixture) -> Iterator[Callable[[str], list[dict]]]:
    """Capture JSON-log records of the ``app`` logger; returns ``fields`` by event name.

    setup_logging() turns off propagation for ``app``, so caplog's root handler would miss
    them once the app has started; attach its handler to ``app`` directly instead.
    """
    logger = logging.getLogger("app")
    old_level, old_propagate = logger.level, logger.propagate
    logger.addHandler(caplog.handler)
    logger.setLevel(logging.DEBUG)
    logger.propagate = False  # or caplog also gets each record via the root logger

    def records(event: str) -> list[dict]:
        return [r.fields for r in caplog.records if r.getMessage() == event]

    yield records
    logger.removeHandler(caplog.handler)
    logger.setLevel(old_level)
    logger.propagate = old_propagate


@pytest.fixture
def wfs_requests() -> list[httpx.Request]:
    """The requests the ``deps`` fixture's WFS client sent."""
    return []


@pytest.fixture
def wfs_handler() -> Callable[[httpx.Request], httpx.Response]:
    """Serves the saved fixtures (cadastre and forest register). Override per test."""
    return fixture_server


@pytest.fixture
def deps(settings, wfs_handler, wfs_requests) -> ToolDeps:
    def handler(request: httpx.Request) -> httpx.Response:
        wfs_requests.append(request)
        return wfs_handler(request)

    wfs, _ = make_wfs(handler)
    return ToolDeps(wfs=wfs, settings=settings, codes=load_codes())
