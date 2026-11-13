import asyncio
import json

import httpx
import pytest
from anthropic import APIConnectionError, AuthenticationError, RateLimitError

from app.agent import chat as agent
from app.agent.chat import run_turn
from app.agent.events import DoneEvent, ErrorEvent, StatusEvent, TextEvent
from app.agent.messages import ChatMessage
from app.agent.prompts import load_prompt
from app.tools.base import Tool, ToolOutput
from app.tools.registry import ToolRegistry, default_registry
from tests.conftest import FakeResponse, text, tool_call

HISTORY = [ChatMessage(role="user", content="Mis on eraldis?")]
REQUEST = httpx.Request("POST", "https://api.anthropic.com/v1/messages")


def status_error(cls: type, status: int) -> Exception:
    return cls("boom", response=httpx.Response(status, request=REQUEST), body=None)


async def collect(client, settings, deps, registry=default_registry) -> list:
    return [event async for event in run_turn(HISTORY, client, settings, deps, registry)]


def test_system_prompt_loads() -> None:
    prompt = load_prompt("system")
    assert "Estonian" in prompt and "eraldis" in prompt


async def test_streams_text_then_done(fake_client, settings, deps) -> None:
    events = await collect(fake_client, settings, deps)
    assert events == [TextEvent(delta="Tere"), TextEvent(delta=", metsaomanik!"), DoneEvent()]


async def test_sends_settings_and_system_prompt(fake_client, settings, deps) -> None:
    await collect(fake_client, settings, deps)
    call = fake_client.messages.calls[0]
    assert call["model"] == settings.anthropic_model
    assert call["output_config"] == {"effort": settings.anthropic_effort}
    assert call["system"] == load_prompt("system")
    assert call["messages"] == [{"role": "user", "content": "Mis on eraldis?"}]
    assert call["tools"] == default_registry.definitions()
    assert "temperature" not in call and "thinking" not in call


async def test_no_client_gives_error(settings, deps) -> None:
    assert await collect(None, settings, deps) == [
        ErrorEvent(message=agent.MSG_NO_API_KEY),
        DoneEvent(),
    ]


@pytest.mark.parametrize(
    ("stop_reason", "message"),
    [("refusal", agent.MSG_REFUSAL), ("max_tokens", agent.MSG_MAX_TOKENS)],
)
async def test_bad_stop_reason_adds_error(
    fake_client, settings, deps, stop_reason, message
) -> None:
    fake_client.messages.stop_reason = stop_reason
    events = await collect(fake_client, settings, deps)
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
async def test_api_errors_become_error_events(fake_client, settings, deps, error, message) -> None:
    fake_client.messages.error = error
    events = await collect(fake_client, settings, deps)
    # Text streamed before the failure is kept, then the error, then done.
    assert events == [
        TextEvent(delta="Tere"),
        TextEvent(delta=", metsaomanik!"),
        ErrorEvent(message=message),
        DoneEvent(),
    ]


# --- Tool loop ------------------------------------------------------------------------------

LOOKUP = ("tu_1", "get_cadastral_unit", {"cadastral_id": "21401:001:0123"})


def tool_results(call: dict) -> list[dict]:
    """The tool_result blocks sent in a request's last (user) message."""
    last = call["messages"][-1]
    assert last["role"] == "user"
    return last["content"]


def fake_tool(name: str, run) -> Tool:
    return Tool(
        name=name,
        description=f"test tool {name}",
        input_schema={"type": "object", "properties": {}, "additionalProperties": False},
        status_message=lambda tool_input: f"Töötan: {name}…",
        run=run,
    )


async def ok(tool_input, deps) -> ToolOutput:
    return ToolOutput(model_result={"ok": True, "source": "test", "fetched_at": "x"})


async def test_one_tool_call_then_answer(fake_client, settings, deps, wfs_requests) -> None:
    fake_client.script(
        tool_call(LOOKUP, chunks=["Vaatan järele."]),
        text("Katastriüksuse pindala ", "on 634,88 ha."),
    )
    events = await collect(fake_client, settings, deps)

    assert events == [
        TextEvent(delta="Vaatan järele."),
        StatusEvent(message="Otsin katastriüksust 21401:001:0123…"),
        TextEvent(delta="\n\nKatastriüksuse pindala "),  # separated from the earlier text
        TextEvent(delta="on 634,88 ha."),
        DoneEvent(),
    ]
    assert len(wfs_requests) == 1

    first, second = fake_client.messages.calls
    # The assistant content goes back unchanged: thinking, text and tool_use blocks.
    sent_back = second["messages"][1]
    assert sent_back["role"] == "assistant"
    assert sent_back["content"] == tool_call(LOOKUP, chunks=["Vaatan järele."]).content()
    assert [b.type for b in sent_back["content"]] == ["thinking", "text", "tool_use"]

    (result,) = tool_results(second)
    assert result["type"] == "tool_result"
    assert result["tool_use_id"] == "tu_1"
    assert result["is_error"] is False
    payload = json.loads(result["content"])
    assert payload["found"] is True
    assert payload["land_cover_ha"]["forest"] == 510.41
    # Neither the parcel boundary nor the taxable value reaches the model.
    assert "coordinates" not in result["content"]
    assert "maks_hind" not in result["content"] and "317439" not in result["content"]
    assert second["tools"] == first["tools"] == default_registry.definitions()


async def test_parallel_tool_calls_run_concurrently_and_answer_in_one_message(
    fake_client, settings, deps
) -> None:
    both_started = asyncio.Event()
    started: list[str] = []

    def waiting(name: str):
        async def run(tool_input, deps) -> ToolOutput:
            started.append(name)
            if len(started) == 2:
                both_started.set()
            # Times out if the calls ran one after the other.
            await asyncio.wait_for(both_started.wait(), timeout=1)
            return ToolOutput(model_result={"tool": name})

        return run

    registry = ToolRegistry([fake_tool("a", waiting("a")), fake_tool("b", waiting("b"))])
    fake_client.script(tool_call(("tu_a", "a", {}), ("tu_b", "b", {})), text("Valmis."))
    events = await collect(fake_client, settings, deps, registry)

    assert events == [
        StatusEvent(message="Töötan: a…"),
        StatusEvent(message="Töötan: b…"),
        TextEvent(delta="Valmis."),
        DoneEvent(),
    ]
    _, second = fake_client.messages.calls
    results = tool_results(second)
    assert [r["tool_use_id"] for r in results] == ["tu_a", "tu_b"]
    assert [r["is_error"] for r in results] == [False, False]
    assert [json.loads(r["content"]) for r in results] == [{"tool": "a"}, {"tool": "b"}]
    assert len(second["messages"]) == 3  # user, assistant, one user message with both results


async def test_unknown_tool_becomes_error_result(fake_client, settings, deps) -> None:
    fake_client.script(tool_call(("tu_x", "no_such_tool", {})), text("Seda ma ei saa."))
    events = await collect(fake_client, settings, deps)

    assert events == [TextEvent(delta="Seda ma ei saa."), DoneEvent()]  # no status line
    (result,) = tool_results(fake_client.messages.calls[1])
    assert result["is_error"] is True
    assert json.loads(result["content"])["error"] == "unknown_tool"


async def test_tool_exception_becomes_error_result(fake_client, settings, deps) -> None:
    async def broken(tool_input, deps) -> ToolOutput:
        raise RuntimeError("boom")

    registry = ToolRegistry([fake_tool("broken", broken)])
    fake_client.script(tool_call(("tu_1", "broken", {})), text("Andmeid ei õnnestunud saada."))
    events = await collect(fake_client, settings, deps, registry)

    assert events[-2:] == [TextEvent(delta="Andmeid ei õnnestunud saada."), DoneEvent()]
    (result,) = tool_results(fake_client.messages.calls[1])
    assert result["is_error"] is True
    assert json.loads(result["content"]) == agent.TOOL_FAILED_RESULT
    assert "boom" not in result["content"]


async def test_tool_error_result_is_flagged(fake_client, settings, deps, wfs_requests) -> None:
    fake_client.script(
        tool_call(("tu_1", "get_cadastral_unit", {"cadastral_id": "21401:1:123"})),
        text("Vale formaat."),
    )
    await collect(fake_client, settings, deps)

    assert wfs_requests == []
    (result,) = tool_results(fake_client.messages.calls[1])
    assert result["is_error"] is True
    assert json.loads(result["content"])["error"] == "invalid_cadastral_id"


async def test_limit_reached_gives_error_results(fake_client, settings, deps) -> None:
    settings.max_tool_calls_per_turn = 2
    registry = ToolRegistry([fake_tool("t", ok)])
    fake_client.script(
        tool_call(("tu_1", "t", {}), ("tu_2", "t", {}), ("tu_3", "t", {})),
        text("Vastan olemasolevate andmetega."),
    )
    events = await collect(fake_client, settings, deps, registry)

    assert [e.type for e in events].count("status") == 2
    assert events[-2:] == [TextEvent(delta="Vastan olemasolevate andmetega."), DoneEvent()]
    results = tool_results(fake_client.messages.calls[1])
    assert [r["is_error"] for r in results] == [False, False, True]
    assert json.loads(results[2]["content"]) == agent.TOOL_LIMIT_RESULT


async def test_limit_counts_across_the_turn_and_ends_if_model_insists(
    fake_client, settings, deps
) -> None:
    settings.max_tool_calls_per_turn = 2
    registry = ToolRegistry([fake_tool("t", ok)])
    fake_client.script(
        tool_call(("tu_1", "t", {})),
        tool_call(("tu_2", "t", {})),
        tool_call(("tu_3", "t", {})),  # over the limit: error result
        tool_call(("tu_4", "t", {})),  # still insists: the turn ends
        text("never sent"),
    )
    events = await collect(fake_client, settings, deps, registry)

    assert len(fake_client.messages.calls) == 4
    (limit_result,) = tool_results(fake_client.messages.calls[3])
    assert json.loads(limit_result["content"]) == agent.TOOL_LIMIT_RESULT
    assert events[-2:] == [ErrorEvent(message=agent.MSG_TOOL_LIMIT), DoneEvent()]


async def test_max_tokens_during_tool_call_does_not_run_the_tool(
    fake_client, settings, deps, wfs_requests
) -> None:
    fake_client.script(FakeResponse(tool_uses=[LOOKUP], stop_reason="max_tokens"))
    events = await collect(fake_client, settings, deps)

    assert wfs_requests == []
    assert events == [ErrorEvent(message=agent.MSG_MAX_TOKENS), DoneEvent()]
    assert len(fake_client.messages.calls) == 1


async def test_api_error_after_a_tool_call(fake_client, settings, deps) -> None:
    fake_client.script(
        tool_call(LOOKUP),
        FakeResponse(chunks=["Katastri"], error=status_error(RateLimitError, 429)),
    )
    events = await collect(fake_client, settings, deps)

    assert events == [
        StatusEvent(message="Otsin katastriüksust 21401:001:0123…"),
        TextEvent(delta="Katastri"),
        ErrorEvent(message=agent.MSG_RATE_LIMIT),
        DoneEvent(),
    ]


async def test_logs_llm_and_tool_calls(fake_client, settings, deps, app_logs) -> None:
    fake_client.script(tool_call(LOOKUP), text("Vastus."))
    await collect(fake_client, settings, deps)

    first, second = app_logs("llm_call")
    assert (first["iteration"], first["tool_calls"], first["stop_reason"]) == (1, 1, "tool_use")
    assert (second["iteration"], second["tool_calls"], second["stop_reason"]) == (2, 0, "end_turn")
    assert second["message_count"] == 3
    (tool_log,) = app_logs("tool_call")
    assert tool_log["name"] == "get_cadastral_unit"
    assert tool_log["input"] == {"cadastral_id": "21401:001:0123"}
    assert tool_log["is_error"] is False
    assert isinstance(tool_log["duration_ms"], int)
    (wfs_log,) = app_logs("wfs_request")
    assert wfs_log["feature_count"] == 1


# --- Forest stands (spec 03) ----------------------------------------------------------------

STANDS = ("tu_2", "list_forest_stands", {"cadastral_id": "21401:001:0123"})
COMPOSITION = (
    "tu_3",
    "get_stand_composition",
    {"cadastral_id": "21401:001:0123", "stand": "SJ286-14"},
)


async def test_parcel_question_calls_unit_and_stands_together(
    fake_client, settings, deps, wfs_requests
) -> None:
    fake_client.script(
        tool_call(LOOKUP, STANDS),
        text("Katastriüksusel on 255 eraldist."),
    )
    events = await collect(fake_client, settings, deps)

    assert events == [
        StatusEvent(message="Otsin katastriüksust 21401:001:0123…"),
        StatusEvent(message="Otsin metsaeraldisi katastriüksusel 21401:001:0123…"),
        TextEvent(delta="Katastriüksusel on 255 eraldist."),
        DoneEvent(),
    ]
    layers = sorted(r.url.params["typeNames"] for r in wfs_requests)
    assert layers == ["kataster:ky_kehtiv", "metsaregister:eraldis"]

    _, second = fake_client.messages.calls
    assert len(second["messages"]) == 3  # both results in one user message
    unit, stands = tool_results(second)
    assert (unit["tool_use_id"], stands["tool_use_id"]) == ("tu_1", "tu_2")
    assert (unit["is_error"], stands["is_error"]) == (False, False)
    payload = json.loads(stands["content"])
    assert payload["stand_count"] == 255
    assert payload["truncated"] is True
    assert len(payload["stands"]) == settings.max_stands_in_result
    assert "coordinates" not in stands["content"]


async def test_stand_composition_call(fake_client, settings, deps) -> None:
    fake_client.script(tool_call(COMPOSITION), text("Eraldise koosseis on 10MA."))
    events = await collect(fake_client, settings, deps)

    assert events[0] == StatusEvent(message="Otsin eraldise SJ286-14 koosseisu…")
    (result,) = tool_results(fake_client.messages.calls[1])
    payload = json.loads(result["content"])
    assert payload["found"] is True
    assert payload["storeys"][0]["composition"] == "10MA"


def test_system_prompt_covers_the_forest_tools() -> None:
    prompt = load_prompt("system")
    for name in ("list_forest_stands", "get_stand_composition", "Keskkonnaagentuur"):
        assert name in prompt
    assert "cannot look up forest stands" not in prompt
