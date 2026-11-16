"""One chat turn: a tool-use loop around Claude, yielding events as the answer streams in.

This module is UI-independent: it yields Event objects and never touches HTTP or SSE.
"""

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator
from contextlib import aclosing
from dataclasses import dataclass

import anthropic
from anthropic import AsyncAnthropic
from anthropic.types import Message, ToolUseBlock

from app.agent.events import (
    DoneEvent,
    ErrorEvent,
    Event,
    MapEvent,
    SourceEvent,
    StatusEvent,
    TextEvent,
)
from app.agent.messages import ChatMessage
from app.agent.prompts import load_prompt
from app.config import Settings
from app.tools.base import MapUpdate, Tool, ToolDeps, ToolOutput
from app.tools.registry import ToolRegistry, default_registry

log = logging.getLogger("app.agent")

MSG_NO_API_KEY = "API võti puudub serveri seadistuses."
MSG_AUTH = "Serveri API võti on vigane. Kontrolli seadistust."
MSG_RATE_LIMIT = "Keelemudeli teenus on hetkel ülekoormatud. Proovi mõne aja pärast uuesti."
MSG_API = "Keelemudeli teenus andis vea. Proovi uuesti."
MSG_CONNECTION = "Keelemudeli teenusega ei saanud ühendust. Proovi uuesti."
MSG_REFUSAL = "Ma ei saa sellele päringule vastata."
MSG_MAX_TOKENS = "Vastus jäi pikkuse piirangu tõttu poolikuks."
MSG_UNEXPECTED = "Tekkis ootamatu viga. Proovi uuesti."
MSG_TOOL_LIMIT = "Päring vajas liiga palju andmeotsinguid. Proovi küsimust lihtsustada."
MSG_STATUS_FALLBACK = "Otsin andmeid…"

# Tool results for the model (English, like the tool descriptions).
TOOL_LIMIT_RESULT = {
    "error": "tool_call_limit_reached",
    "message": (
        "Tool call limit reached for this question; answer with the information you "
        "already have or explain what is missing."
    ),
}
UNKNOWN_TOOL_RESULT = {"error": "unknown_tool", "message": "There is no tool with this name."}
TOOL_FAILED_RESULT = {"error": "tool_failed", "message": "The tool failed unexpectedly."}
INVALID_INPUT_RESULT = {"error": "invalid_input", "message": "Tool input must be a JSON object."}


@dataclass(frozen=True)
class _Final:
    """The finished model response, passed from _call_model to the loop."""

    message: Message


async def run_turn(
    messages: list[ChatMessage],
    client: AsyncAnthropic | None,
    settings: Settings,
    deps: ToolDeps,
    registry: ToolRegistry = default_registry,
) -> AsyncIterator[Event]:
    """Run one user turn, calling tools as Claude asks. Always ends with a DoneEvent.

    Tool calls and results live only inside this turn: the history from the browser is
    text-only (spec 02 §4.5).
    """
    if client is None:
        yield ErrorEvent(message=MSG_NO_API_KEY)
        yield DoneEvent()
        return

    working: list[dict] = [m.model_dump() for m in messages]
    tool_calls = 0  # across the whole turn
    limit_reported = False  # the model has been told the limit is reached
    wrote_text = False

    iteration = 0
    while True:
        iteration += 1
        final: Message | None = None
        # Text from an earlier round (e.g. "Vaatan järele.") must not run into the answer.
        separator = "\n\n" if wrote_text else ""
        async with aclosing(_call_model(client, settings, registry, working, iteration)) as items:
            async for item in items:
                if isinstance(item, _Final):
                    final = item.message
                elif isinstance(item, TextEvent):
                    if separator:
                        item = TextEvent(delta=separator + item.delta)
                        separator = ""
                    wrote_text = True
                    yield item
                else:
                    yield item
        if final is None:  # the call failed; its error event was yielded
            break

        # The full content, unchanged (text, thinking and tool_use blocks): the API needs
        # the blocks exactly as they were returned.
        working.append({"role": "assistant", "content": final.content})

        if final.stop_reason != "tool_use":
            if final.stop_reason == "refusal":
                yield ErrorEvent(message=MSG_REFUSAL)
            elif final.stop_reason == "max_tokens":
                yield ErrorEvent(message=MSG_MAX_TOKENS)
            break

        if limit_reported:
            # It was told to stop and still asks for tools: end the turn, keep it bounded.
            log.warning("tool_call_limit", extra={"fields": {"iteration": iteration}})
            yield ErrorEvent(message=MSG_TOOL_LIMIT)
            break

        blocks = [b for b in final.content if b.type == "tool_use"]
        results: list[dict | None] = []
        pending: list[tuple[int, ToolUseBlock, Tool | None]] = []
        for block in blocks:
            if tool_calls >= settings.max_tool_calls_per_turn:
                results.append(_tool_result(block.id, TOOL_LIMIT_RESULT, is_error=True))
                limit_reported = True
                continue
            tool_calls += 1
            tool = registry.get(block.name)
            if tool is not None:
                yield StatusEvent(message=_status_message(tool, block.input))
            results.append(None)
            pending.append((len(results) - 1, block, tool))

        # Several calls from one response run concurrently.
        outcomes = await asyncio.gather(*(_run_tool(b, t, deps) for _, b, t in pending))
        for (index, _, _), (result, _) in zip(pending, outcomes, strict=True):
            results[index] = result

        # Map updates and citations go to the UI only, in tool_use order, before the next
        # model call: each tool's map event, then its source event.
        for _, output in outcomes:
            if output is None or output.is_error:
                continue
            for update in output.map:
                yield _map_event(update)
            if output.citation is not None:
                yield SourceEvent(source=output.citation.source, detail=output.citation.detail)

        # All tool_result blocks of one response go back in one user message.
        working.append({"role": "user", "content": results})

    yield DoneEvent()


async def _call_model(
    client: AsyncAnthropic,
    settings: Settings,
    registry: ToolRegistry,
    messages: list[dict],
    iteration: int,
) -> AsyncIterator[TextEvent | ErrorEvent | _Final]:
    """One streamed model request: TextEvents, then the final Message or an ErrorEvent.

    Writes one ``llm_call`` log line.
    """
    started = time.perf_counter()
    record: dict = {
        "model": settings.anthropic_model,
        "message_count": len(messages),
        "iteration": iteration,
    }
    if settings.log_message_content and iteration == 1:
        record["last_user_message"] = messages[-1]["content"]

    try:
        async with client.messages.stream(
            model=settings.anthropic_model,
            max_tokens=settings.anthropic_max_tokens,
            system=load_prompt("system"),
            messages=messages,
            tools=registry.definitions(),
            output_config={"effort": settings.anthropic_effort},
        ) as stream:
            async for text in stream.text_stream:
                yield TextEvent(delta=text)
            final = await stream.get_final_message()

        record.update(
            stop_reason=final.stop_reason,
            input_tokens=final.usage.input_tokens,
            output_tokens=final.usage.output_tokens,
            tool_calls=sum(1 for b in final.content if b.type == "tool_use"),
        )
        yield _Final(final)
    except anthropic.AuthenticationError as exc:
        record["error"] = _describe(exc)
        yield ErrorEvent(message=MSG_AUTH)
    except anthropic.RateLimitError as exc:
        record["error"] = _describe(exc)
        yield ErrorEvent(message=MSG_RATE_LIMIT)
    except anthropic.APIStatusError as exc:
        record["error"] = _describe(exc)
        yield ErrorEvent(message=MSG_API)
    except anthropic.APIConnectionError as exc:
        record["error"] = _describe(exc)
        yield ErrorEvent(message=MSG_CONNECTION)
    except asyncio.CancelledError, GeneratorExit:
        # The client went away (e.g. the stop button). Record it and let the cancel propagate.
        record["cancelled"] = True
        raise
    except Exception as exc:  # noqa: BLE001 - last line of defence; logged below
        record["error"] = _describe(exc)
        log.exception("unexpected error in model call")
        yield ErrorEvent(message=MSG_UNEXPECTED)
    finally:
        record["duration_ms"] = round((time.perf_counter() - started) * 1000)
        level = logging.WARNING if "error" in record else logging.INFO
        log.log(level, "llm_call", extra={"fields": record})


async def _run_tool(
    block: ToolUseBlock, tool: Tool | None, deps: ToolDeps
) -> tuple[dict, ToolOutput | None]:
    """Run one tool call. Returns its tool_result block and the tool's output (None for an
    unknown tool, bad input or a crash). Never raises (except cancel).

    Writes one ``tool_call`` log line. Only ``model_result`` goes into the tool_result block:
    the output's map update is for the UI and never reaches the model.
    """
    started = time.perf_counter()
    record: dict = {"name": block.name, "input": block.input}
    output: ToolOutput | None = None
    try:
        if tool is None:
            record["error"] = "unknown tool"
            result, is_error = UNKNOWN_TOOL_RESULT, True
        elif not isinstance(block.input, dict):
            record["error"] = "input is not an object"
            result, is_error = INVALID_INPUT_RESULT, True
        else:
            output = await tool.run(block.input, deps)
            result, is_error = output.model_result, output.is_error
            if "error" in result:
                record["result_error"] = result["error"]
    except Exception as exc:  # noqa: BLE001 - a broken tool must not crash the turn
        record["error"] = _describe(exc)
        log.exception("tool failed", extra={"fields": {"name": block.name}})
        output = None
        result, is_error = TOOL_FAILED_RESULT, True
    record["is_error"] = is_error
    record["duration_ms"] = round((time.perf_counter() - started) * 1000)
    log.log(logging.WARNING if is_error else logging.INFO, "tool_call", extra={"fields": record})
    return _tool_result(block.id, result, is_error=is_error), output


def _map_event(update: MapUpdate) -> MapEvent:
    """The map event for a tool's map update. Writes one ``map`` log line (no coordinates)."""
    event = MapEvent(
        layer=update.layer,
        scope=update.scope,
        cadastral_id=update.cadastral_id,
        geojson=update.geojson,
        highlight=update.highlight,
        outline=update.outline,
    )
    record = {
        "layer": update.layer,
        "scope": update.scope,
        "cadastral_id": update.cadastral_id,
        "feature_count": len(update.geojson.get("features") or []),
        "bytes": len(json.dumps(update.geojson, ensure_ascii=False).encode()),
    }
    log.info("map", extra={"fields": record})
    return event


def _tool_result(tool_use_id: str, result: dict, *, is_error: bool) -> dict:
    return {
        "type": "tool_result",
        "tool_use_id": tool_use_id,
        "content": json.dumps(result, ensure_ascii=False),
        "is_error": is_error,
    }


def _status_message(tool: Tool, tool_input: object) -> str:
    try:
        return tool.status_message(tool_input if isinstance(tool_input, dict) else {})
    except Exception:  # noqa: BLE001 - a status line is never worth failing the turn
        return MSG_STATUS_FALLBACK


def _describe(exc: Exception) -> str:
    status = getattr(exc, "status_code", None)
    name = type(exc).__name__
    return f"{name} ({status}): {exc}" if status else f"{name}: {exc}"
