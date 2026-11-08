"""Shared test helpers: a fake Anthropic client and an app client wired to it."""

from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass, field
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.api.chat import get_anthropic_client
from app.config import Settings
from app.main import app


class FakeStream:
    """Mimics the SDK's AsyncMessageStream: text_stream + get_final_message()."""

    def __init__(self, chunks: list[str], stop_reason: str, error: Exception | None) -> None:
        self._chunks = chunks
        self._stop_reason = stop_reason
        self._error = error
        self.text_stream = self._text()

    async def _text(self) -> AsyncIterator[str]:
        for chunk in self._chunks:
            yield chunk
        if self._error is not None:
            raise self._error

    async def get_final_message(self) -> SimpleNamespace:
        return SimpleNamespace(
            stop_reason=self._stop_reason,
            usage=SimpleNamespace(input_tokens=11, output_tokens=7),
        )

    async def __aenter__(self) -> FakeStream:
        return self

    async def __aexit__(self, *exc: object) -> None:
        return None


@dataclass
class FakeMessages:
    chunks: list[str] = field(default_factory=lambda: ["Tere", ", metsaomanik!"])
    stop_reason: str = "end_turn"
    error: Exception | None = None
    calls: list[dict] = field(default_factory=list)

    def stream(self, **kwargs: object) -> FakeStream:
        self.calls.append(kwargs)
        return FakeStream(self.chunks, self.stop_reason, self.error)


@dataclass
class FakeClient:
    messages: FakeMessages = field(default_factory=FakeMessages)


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
