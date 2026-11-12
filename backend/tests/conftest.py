"""Shared test helpers: a fake Anthropic client and an app client wired to it."""

import copy
import json
import logging
from collections.abc import AsyncIterator, Callable, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from anthropic.types import TextBlock, ThinkingBlock, ToolUseBlock
from fastapi.testclient import TestClient

from app.api.chat import get_anthropic_client
from app.config import Settings
from app.main import app
from app.tools.base import ToolDeps
from app.wfs.cache import TtlCache
from app.wfs.client import WfsClient

FIXTURES = Path(__file__).parent / "fixtures"


def load_fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_bytes())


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


@pytest.fixture
def api(fake_client: FakeClient) -> Iterator[TestClient]:
    with TestClient(app) as client:
        app.dependency_overrides[get_anthropic_client] = lambda: fake_client
        yield client
    app.dependency_overrides.clear()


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
    """Serves the saved cadastre fixtures by cadastral number. Override per test."""
    found = load_fixture("kataster/ky_kehtiv_21401-001-0123.json")
    not_found = load_fixture("kataster/ky_kehtiv_not_found.json")

    def handler(request: httpx.Request) -> httpx.Response:
        hit = request.url.params.get("CQL_FILTER") == "tunnus='21401:001:0123'"
        return httpx.Response(200, json=found if hit else not_found)

    return handler


@pytest.fixture
def deps(settings, wfs_handler, wfs_requests) -> ToolDeps:
    def handler(request: httpx.Request) -> httpx.Response:
        wfs_requests.append(request)
        return wfs_handler(request)

    wfs, _ = make_wfs(handler)
    return ToolDeps(wfs=wfs, settings=settings)
