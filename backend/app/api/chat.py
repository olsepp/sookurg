"""POST /api/chat: validate the request, run one agent turn, stream events as SSE.

Two request shapes (see ``ChatRequest``): anonymous (the browser sends the whole history,
nothing is stored) and saved (the server loads and stores the history). Both need a session.
Errors before the stream starts (401, 404, 409, 422, 503) are plain HTTP responses.
"""

import json
import logging
from collections.abc import AsyncIterator
from contextlib import aclosing
from typing import Annotated

from anthropic import AsyncAnthropic
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse

from app.agent.chat import run_turn
from app.agent.events import Event
from app.agent.messages import ChatRequest
from app.api.conversations import NOT_FOUND
from app.api.deps import (
    check_origin,
    get_anthropic_client,
    get_conversation_repo,
    get_current_user,
    get_current_user_optional,
    get_tool_deps,
    get_user_repo,
)
from app.config import Settings, get_settings
from app.db.repo import ConversationRepo, TurnConflict, UserRepo
from app.history.turn import ConversationNotFound, prepare_saved_turn
from app.tools.base import ToolDeps

router = APIRouter()
log = logging.getLogger("app.chat")

TURN_IN_PROGRESS = "Selles vestluses on vastus juba pooleli."


def to_sse(event: Event) -> str:
    data = event.model_dump(exclude={"type"})
    return f"event: {event.type}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.post("/api/chat")
async def chat(
    body: ChatRequest,
    request: Request,
    client: Annotated[AsyncAnthropic | None, Depends(get_anthropic_client)],
    settings: Annotated[Settings, Depends(get_settings)],
    deps: Annotated[ToolDeps, Depends(get_tool_deps)],
    users: Annotated[UserRepo, Depends(get_user_repo)],
    conversations: Annotated[ConversationRepo, Depends(get_conversation_repo)],
) -> StreamingResponse:
    # Every turn spends model tokens, so both shapes need a session, checked before anything
    # else runs.
    check_origin(request)
    user = await get_current_user(await get_current_user_optional(request, users, settings))
    if body.saved:
        assert body.message is not None  # checked by ChatRequest
        try:
            turn = await prepare_saved_turn(
                user, body.conversation_id, body.message, conversations, settings
            )
        except ConversationNotFound:
            raise HTTPException(status_code=404, detail=NOT_FOUND) from None
        except TurnConflict:
            raise HTTPException(status_code=409, detail=TURN_IN_PROGRESS) from None
        events = turn.events(client, settings, deps)
        conversation_id: str | None = str(turn.conversation.id)
        message_count = len(turn.history)
    else:
        assert body.messages is not None
        events = run_turn(body.messages, client, settings, deps)
        conversation_id = None
        message_count = len(body.messages)

    log.info(
        "chat_request",
        extra={
            "fields": {
                "saved": body.saved,
                "conversation_id": conversation_id,
                "message_count": message_count,
            }
        },
    )

    async def stream() -> AsyncIterator[str]:
        async with aclosing(events) as items:
            async for event in items:
                yield to_sse(event)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
