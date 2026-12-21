"""The user's saved conversations: list and search, open, rename, delete (spec 06 §6), the
measurements saved with them (spec 11 §5.2), and map notes (spec 15 §5.4).

Every endpoint needs a session. Another user's conversation is answered exactly like a
missing one (404), so IDs can't be probed.
"""

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, ValidationError

from app.api.deps import check_origin, get_conversation_repo, get_current_user, get_tool_deps
from app.api.map import opening, opening_citations, opening_events
from app.config import Settings, get_settings
from app.db.repo import (
    ConversationRepo,
    ConversationSummary,
    LastTurnNotRetryable,
    TurnConflict,
    User,
)
from app.history.measurements import Measurements
from app.history.rules import collapse_whitespace, final_map_events, final_scope, make_title
from app.tools.base import ToolDeps
from app.tools.units import NOTE_PREFIX

router = APIRouter(prefix="/api/conversations")

NOT_FOUND = "Vestlust ei leitud."
NOT_RETRYABLE = "Viimast vastust ei saa uuesti küsida."
INVALID_TITLE = "Pealkiri peab olema 1–100 märki pikk."
INVALID_MEASUREMENTS = "Mõõtmised on vigased."
QUERY_TOO_LONG = "Otsingusõna võib olla kuni 200 märki pikk."
CHANGED_MEANWHILE = "Vestlust muudeti samal ajal. Proovi uuesti."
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
    stands_scope: str | None


class ConversationDetail(ConversationOut):
    messages: list[MessageOut]
    # The map state at the end of the conversation (at most one event per layer).
    map_events: list[dict[str, Any]]
    # The saved lines and areas (spec 11 §4.1), only while the map ends in the scope they
    # were measured in; else null.
    measurements: dict[str, Any] | None


class RenameBody(BaseModel):
    title: str


class OpenMapBody(BaseModel):
    """Both ``conversation_id`` (null: a new chat) and ``kind`` are required, as in
    ``/api/chat``'s saved shape."""

    model_config = ConfigDict(extra="forbid")

    conversation_id: uuid.UUID | None
    kind: Literal["unit", "property"]
    cadastral_id: str


class ConversationRef(BaseModel):
    id: uuid.UUID
    title: str


class OpenMapOut(BaseModel):
    conversation: ConversationRef
    # The map note's text, as GET /api/map/open/... gives it (the chat's title may differ).
    title: str
    events: list[dict[str, Any]]
    citations: list[dict[str, Any]]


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
                stands_scope=m.stands_scope,
            )
            for m in found.messages
        ],
        map_events=final_map_events(found.messages),
        measurements=measurements_in_scope(found.measurements, final_scope(found.messages)),
    )


def measurements_in_scope(
    measurements: dict[str, Any] | None, scope: str | None
) -> dict[str, Any] | None:
    """The stored measurements if they belong to ``scope`` (spec 11 §4.3), else None."""
    if measurements is None or scope is None or measurements.get("scope") != scope:
        return None
    return measurements


async def read_body(request: Request, max_bytes: int) -> bytes:
    """The request body, refused with 422 as soon as it is over ``max_bytes``."""
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > max_bytes:
            raise HTTPException(status_code=422, detail=INVALID_MEASUREMENTS)
    return bytes(body)


@router.put(
    "/{conversation_id}/measurements", status_code=204, dependencies=[Depends(check_origin)]
)
async def set_measurements(
    request: Request,
    user: CurrentUser,
    conversations: Conversations,
    conversation_id: ConversationId,
    settings: Annotated[Settings, Depends(get_settings)],
) -> Response:
    """Replace the saved measurements with the body (spec 11 §4.1); no lines and no areas
    store none. Doesn't change ``updated_at``. The body is read raw, so its size is checked
    before parsing and every refusal has the same Estonian detail."""
    raw = await read_body(request, settings.measurements_max_bytes)
    try:
        parsed = Measurements.model_validate_json(raw)
    except ValidationError:
        raise HTTPException(status_code=422, detail=INVALID_MEASUREMENTS) from None
    stored = None if parsed.empty else parsed.stored()
    if not await conversations.set_measurements(user.id, conversation_id, stored):
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return Response(status_code=204)


@router.post("/open-map", dependencies=[Depends(check_origin)])
async def open_map(
    body: OpenMapBody,
    user: CurrentUser,
    conversations: Conversations,
    deps: Annotated[ToolDeps, Depends(get_tool_deps)],
) -> OpenMapOut:
    """Open a unit or its property on the map without the model (spec 15 §5.3) and keep it
    in the chat as a map note (role ``map``); ``conversation_id`` null starts a new chat,
    titled with the note's text without "Kaardil: ". The map events and the citation are
    stored with the note, so a reopened chat shows the same map and source line."""
    found = await opening(body.kind, body.cadastral_id, deps)
    events = opening_events(found)
    citations = opening_citations(found)
    sources = [
        {"source": c["source"], "details": [c["detail"]] if c["detail"] else []} for c in citations
    ]
    try:
        conversation = await conversations.append_map_note(
            user.id,
            body.conversation_id,
            make_title(found.title.removeprefix(NOTE_PREFIX)),
            found.title,
            events,
            sources,
        )
    except TurnConflict:
        raise HTTPException(status_code=409, detail=CHANGED_MEANWHILE) from None
    if conversation is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return OpenMapOut(
        conversation=ConversationRef(id=conversation.id, title=conversation.title),
        title=found.title,
        events=events,
        citations=citations,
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
