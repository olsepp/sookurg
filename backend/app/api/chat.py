"""POST /api/chat: validate the history, run one agent turn, stream events as SSE."""

import json
from collections.abc import AsyncIterator
from typing import Annotated

from anthropic import AsyncAnthropic
from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse

from app.agent.chat import run_turn
from app.agent.events import Event
from app.agent.messages import ChatRequest
from app.config import Settings, get_settings

router = APIRouter()


def get_anthropic_client(request: Request) -> AsyncAnthropic | None:
    """The shared client created at startup, or None when no API key is configured."""
    return request.app.state.anthropic


def to_sse(event: Event) -> str:
    data = event.model_dump(exclude={"type"})
    return f"event: {event.type}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.post("/api/chat")
async def chat(
    body: ChatRequest,
    client: Annotated[AsyncAnthropic | None, Depends(get_anthropic_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> StreamingResponse:
    async def stream() -> AsyncIterator[str]:
        async for event in run_turn(body.messages, client, settings):
            yield to_sse(event)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
