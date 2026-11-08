"""One chat turn: send the history to Claude and yield events as the answer streams in.

This module is UI-independent: it yields Event objects and never touches HTTP or SSE.
"""

import asyncio
import logging
import time
from collections.abc import AsyncIterator

import anthropic
from anthropic import AsyncAnthropic

from app.agent.events import DoneEvent, ErrorEvent, Event, TextEvent
from app.agent.messages import ChatMessage
from app.agent.prompts import load_prompt
from app.config import Settings

log = logging.getLogger("app.agent")

MSG_NO_API_KEY = "API võti puudub serveri seadistuses."
MSG_AUTH = "Serveri API võti on vigane. Kontrolli seadistust."
MSG_RATE_LIMIT = "Keelemudeli teenus on hetkel ülekoormatud. Proovi mõne aja pärast uuesti."
MSG_API = "Keelemudeli teenus andis vea. Proovi uuesti."
MSG_CONNECTION = "Keelemudeli teenusega ei saanud ühendust. Proovi uuesti."
MSG_REFUSAL = "Ma ei saa sellele päringule vastata."
MSG_MAX_TOKENS = "Vastus jäi pikkuse piirangu tõttu poolikuks."
MSG_UNEXPECTED = "Tekkis ootamatu viga. Proovi uuesti."


async def run_turn(
    messages: list[ChatMessage],
    client: AsyncAnthropic | None,
    settings: Settings,
) -> AsyncIterator[Event]:
    """Run one user turn. Always ends with a DoneEvent."""
    if client is None:
        yield ErrorEvent(message=MSG_NO_API_KEY)
        yield DoneEvent()
        return

    started = time.perf_counter()
    record: dict = {"model": settings.anthropic_model, "message_count": len(messages)}
    if settings.log_message_content:
        record["last_user_message"] = messages[-1].content

    try:
        async with client.messages.stream(
            model=settings.anthropic_model,
            max_tokens=settings.anthropic_max_tokens,
            system=load_prompt("system"),
            messages=[m.model_dump() for m in messages],
            output_config={"effort": settings.anthropic_effort},
        ) as stream:
            async for text in stream.text_stream:
                yield TextEvent(delta=text)
            final = await stream.get_final_message()

        record.update(
            stop_reason=final.stop_reason,
            input_tokens=final.usage.input_tokens,
            output_tokens=final.usage.output_tokens,
        )
        if final.stop_reason == "refusal":
            yield ErrorEvent(message=MSG_REFUSAL)
        elif final.stop_reason == "max_tokens":
            yield ErrorEvent(message=MSG_MAX_TOKENS)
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
        log.exception("unexpected error in run_turn")
        yield ErrorEvent(message=MSG_UNEXPECTED)
    finally:
        record["duration_ms"] = round((time.perf_counter() - started) * 1000)
        level = logging.WARNING if "error" in record else logging.INFO
        log.log(level, "llm_call", extra={"fields": record})

    yield DoneEvent()


def _describe(exc: Exception) -> str:
    status = getattr(exc, "status_code", None)
    name = type(exc).__name__
    return f"{name} ({status}): {exc}" if status else f"{name}: {exc}"
