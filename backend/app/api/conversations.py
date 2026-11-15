"""The user's saved conversations: list and search, open, rename, delete (spec 06 §6).

Every endpoint needs a session. Another user's conversation is answered exactly like a
missing one (404), so IDs can't be probed.
"""

import uuid
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel

from app.api.deps import check_origin, get_conversation_repo, get_current_user
from app.config import Settings, get_settings
from app.db.repo import ConversationRepo, ConversationSummary, LastTurnNotRetryable, User
from app.history.rules import collapse_whitespace, final_map_events

router = APIRouter(prefix="/api/conversations")

NOT_FOUND = "Vestlust ei leitud."
NOT_RETRYABLE = "Viimast vastust ei saa uuesti küsida."
INVALID_TITLE = "Pealkiri peab olema 1–100 märki pikk."
QUERY_TOO_LONG = "Otsingusõna võib olla kuni 200 märki pikk."
TITLE_MAX_CHARS = 100
QUERY_MAX_CHARS = 200


class ConversationOut(BaseModel):
    id: uuid.UUID
    title: str
    created_at: datetime
    updated_at: datetime

    @classmethod
    def of(cls, summary: ConversationSummary) -> ConversationOut:
        return cls(
            id=summary.id,
            title=summary.title,
            created_at=summary.created_at,
            updated_at=summary.updated_at,
        )


class MessageOut(BaseModel):
    role: str
    content: str
    error: str | None
    stopped: bool
    sources: list[dict[str, Any]]
    stands_parcel: str | None


class ConversationDetail(ConversationOut):
    messages: list[MessageOut]
    # The map state at the end of the conversation (at most one event per layer).
    map_events: list[dict[str, Any]]


class RenameBody(BaseModel):
    title: str


CurrentUser = Annotated[User, Depends(get_current_user)]
Conversations = Annotated[ConversationRepo, Depends(get_conversation_repo)]


def parse_id(conversation_id: str) -> uuid.UUID:
    """A malformed ID is just another missing conversation."""
    try:
        return uuid.UUID(conversation_id)
    except ValueError:
        raise HTTPException(status_code=404, detail=NOT_FOUND) from None


ConversationId = Annotated[uuid.UUID, Depends(parse_id)]


@router.get("")
async def list_conversations(
    user: CurrentUser,
    conversations: Conversations,
    settings: Annotated[Settings, Depends(get_settings)],
    q: Annotated[str | None, Query()] = None,
) -> list[ConversationOut]:
    """Newest first. ``q`` matches the title or any message's text (case-insensitive)."""
    query = (q or "").strip()
    if len(query) > QUERY_MAX_CHARS:
        raise HTTPException(status_code=422, detail=QUERY_TOO_LONG)
    found = await conversations.list_conversations(
        user.id, limit=settings.conversation_list_limit, query=query or None
    )
    return [ConversationOut.of(c) for c in found]


@router.get("/{conversation_id}")
async def get_conversation(
    user: CurrentUser, conversations: Conversations, conversation_id: ConversationId
) -> ConversationDetail:
    found = await conversations.get_conversation(user.id, conversation_id)
    if found is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return ConversationDetail(
        **ConversationOut.of(found).model_dump(),
        messages=[
            MessageOut(
                role=m.role,
                content=m.content,
                error=m.error,
                stopped=m.stopped,
                sources=m.sources,
                stands_parcel=m.stands_parcel,
            )
            for m in found.messages
        ],
        map_events=final_map_events(found.messages),
    )


@router.patch("/{conversation_id}", dependencies=[Depends(check_origin)])
async def rename_conversation(
    user: CurrentUser,
    conversations: Conversations,
    conversation_id: ConversationId,
    body: RenameBody,
) -> ConversationOut:
    title = collapse_whitespace(body.title)
    if not 1 <= len(title) <= TITLE_MAX_CHARS:
        raise HTTPException(status_code=422, detail=INVALID_TITLE)
    renamed = await conversations.rename_conversation(user.id, conversation_id, title)
    if renamed is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return ConversationOut.of(renamed)


@router.delete("", status_code=204, dependencies=[Depends(check_origin)])
async def delete_all_conversations(user: CurrentUser, conversations: Conversations) -> Response:
    await conversations.delete_all_conversations(user.id)
    return Response(status_code=204)


@router.delete("/{conversation_id}", status_code=204, dependencies=[Depends(check_origin)])
async def delete_conversation(
    user: CurrentUser, conversations: Conversations, conversation_id: ConversationId
) -> Response:
    if not await conversations.delete_conversation(user.id, conversation_id):
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return Response(status_code=204)


@router.delete(
    "/{conversation_id}/last-turn", status_code=204, dependencies=[Depends(check_origin)]
)
async def delete_last_turn(
    user: CurrentUser, conversations: Conversations, conversation_id: ConversationId
) -> Response:
    """For "Proovi uuesti": drop the failed last question and answer, so the retry stores
    them again instead of a second copy."""
    try:
        deleted = await conversations.delete_last_turn(user.id, conversation_id)
    except LastTurnNotRetryable:
        raise HTTPException(status_code=409, detail=NOT_RETRYABLE) from None
    if not deleted:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return Response(status_code=204)
