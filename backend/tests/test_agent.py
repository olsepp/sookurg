import httpx
import pytest
from anthropic import APIConnectionError, AuthenticationError, RateLimitError

from app.agent import chat as agent
from app.agent.chat import run_turn
from app.agent.events import DoneEvent, ErrorEvent, TextEvent
from app.agent.messages import ChatMessage
from app.agent.prompts import load_prompt

HISTORY = [ChatMessage(role="user", content="Mis on eraldis?")]
REQUEST = httpx.Request("POST", "https://api.anthropic.com/v1/messages")


def status_error(cls: type, status: int) -> Exception:
    return cls("boom", response=httpx.Response(status, request=REQUEST), body=None)


async def collect(client, settings) -> list:
    return [event async for event in run_turn(HISTORY, client, settings)]


def test_system_prompt_loads() -> None:
    prompt = load_prompt("system")
    assert "Estonian" in prompt and "eraldis" in prompt


async def test_streams_text_then_done(fake_client, settings) -> None:
    events = await collect(fake_client, settings)
    assert events == [TextEvent(delta="Tere"), TextEvent(delta=", metsaomanik!"), DoneEvent()]


async def test_sends_settings_and_system_prompt(fake_client, settings) -> None:
    await collect(fake_client, settings)
    call = fake_client.messages.calls[0]
    assert call["model"] == settings.anthropic_model
    assert call["output_config"] == {"effort": settings.anthropic_effort}
    assert call["system"] == load_prompt("system")
    assert call["messages"] == [{"role": "user", "content": "Mis on eraldis?"}]


async def test_no_client_gives_error(settings) -> None:
    assert await collect(None, settings) == [
        ErrorEvent(message=agent.MSG_NO_API_KEY),
        DoneEvent(),
    ]


@pytest.mark.parametrize(
    ("stop_reason", "message"),
    [("refusal", agent.MSG_REFUSAL), ("max_tokens", agent.MSG_MAX_TOKENS)],
)
async def test_bad_stop_reason_adds_error(fake_client, settings, stop_reason, message) -> None:
    fake_client.messages.stop_reason = stop_reason
    events = await collect(fake_client, settings)
    assert events[-2:] == [ErrorEvent(message=message), DoneEvent()]


@pytest.mark.parametrize(
    ("error", "message"),
    [
        (status_error(AuthenticationError, 401), agent.MSG_AUTH),
        (status_error(RateLimitError, 429), agent.MSG_RATE_LIMIT),
        (APIConnectionError(request=REQUEST), agent.MSG_CONNECTION),
        (RuntimeError("unexpected"), agent.MSG_UNEXPECTED),
    ],
    ids=["auth", "rate-limit", "connection", "unexpected"],
)
async def test_api_errors_become_error_events(fake_client, settings, error, message) -> None:
    fake_client.messages.error = error
    events = await collect(fake_client, settings)
    # Text streamed before the failure is kept, then the error, then done.
    assert events == [
        TextEvent(delta="Tere"),
        TextEvent(delta=", metsaomanik!"),
        ErrorEvent(message=message),
        DoneEvent(),
    ]
