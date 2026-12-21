"""A saved chat turn: ``run_turn`` wrapped with the stored history (spec 06 §7.2).

``prepare_saved_turn`` does everything that can fail with a plain HTTP error before the stream
starts: it finds or creates the conversation, builds the model history from the stored rows
and stores the user message with an assistant placeholder. ``SavedTurn.events`` then yields
a ``conversation`` event, passes every agent event through unchanged while collecting the
answer, and overwrites the placeholder with it at the end, also when the client goes away
mid-answer ("Peata").

The agent stays free of HTTP and the database: ``run_turn`` doesn't know about any of this.
"""

import asyncio
import logging
import uuid
from collections.abc import AsyncIterator, Coroutine
from contextlib import aclosing
from dataclasses import dataclass, field, replace
from typing import Any

from anthropic import AsyncAnthropic

from app.agent.chat import run_turn
from app.agent.events import (
    ConversationEvent,
    DoneEvent,
    ErrorEvent,
    Event,
    MapEvent,
    SourceEvent,
    TextEvent,
)
from app.agent.messages import ChatMessage
from app.config import Settings
from app.db.repo import Answer, ConversationRepo, ConversationSummary, User
from app.history.rules import build_history, context_note, make_title
from app.tools.base import ToolDeps

log = logging.getLogger("app.history")

MSG_SAVE_FAILED = "Vastust ei õnnestunud salvestada."


class ConversationNotFound(Exception):
    """No such conversation for this user (→ 404)."""


@dataclass
class AnswerCollector:
    """What a turn stores: the text, sources, the scope of its stands, map events and the
    last error, collected from the events as they pass by."""

    text: list[str] = field(default_factory=list)
    sources: list[dict[str, Any]] = field(default_factory=list)
    stands_scope: str | None = None
    map_events: list[dict[str, Any]] = field(default_factory=list)
    error: str | None = None

    def add(self, event: Event) -> None:
        if isinstance(event, TextEvent):
            self.text.append(event.delta)
        elif isinstance(event, SourceEvent):
            self._add_source(event.source, event.detail)
        elif isinstance(event, MapEvent):
            if event.layer == "stands":
                self.stands_scope = event.scope
            self.map_events.append(event.model_dump(exclude={"type"}))
        elif isinstance(event, ErrorEvent):
            self.error = event.message

    def _add_source(self, source: str, detail: str | None) -> None:
        """Grouped by register, each detail once, in arrival order: the frontend's
        ``addSource``."""
        existing = next((s for s in self.sources if s["source"] == source), None)
        if existing is None:
            self.sources.append({"source": source, "details": [detail] if detail else []})
        elif detail and detail not in existing["details"]:
            existing["details"].append(detail)

    def answer(self, *, stopped: bool) -> Answer:
        return Answer(
            content="".join(self.text),
            # A stopped answer is the user's doing, not an error.
            error=None if stopped else self.error,
            stopped=stopped,
            sources=self.sources,
            stands_scope=self.stands_scope,
            map_events=self.map_events,
        )


# Saves that outlive a cancelled stream; referenced here so they aren't garbage collected.
_pending_saves: set[asyncio.Task] = set()


async def _shielded[T](coro: Coroutine[Any, Any, T]) -> T:
    """Run ``coro`` as its own task and wait for it, without letting a cancellation of the
    caller cancel it. Starlette cancels the response when the client disconnects, and every
    later ``await`` in that scope is cancelled again, so a plain ``await`` in a ``finally``
    would never reach the database."""
    task = asyncio.ensure_future(coro)
    _pending_saves.add(task)
    task.add_done_callback(_pending_saves.discard)
    return await asyncio.shield(task)


async def wait_for_pending_saves() -> None:
    """For tests and shutdown: wait until saves started by cancelled streams are done."""
    while _pending_saves:
        await asyncio.gather(*list(_pending_saves), return_exceptions=True)


@dataclass
class SavedTurn:
    user_id: uuid.UUID
    conversation: ConversationSummary
    position: int  # of the assistant placeholder
    history: list[ChatMessage]
    conversations: ConversationRepo

    async def events(
        self, client: AsyncAnthropic | None, settings: Settings, deps: ToolDeps
    ) -> AsyncIterator[Event]:
        collected = AnswerCollector()
        finished = False
        try:
            yield ConversationEvent(id=str(self.conversation.id), title=self.conversation.title)
            async with aclosing(run_turn(self.history, client, settings, deps)) as events:
                async for event in events:
                    if isinstance(event, DoneEvent):
                        finished = True
                        if not await _shielded(self._save(collected.answer(stopped=False))):
                            yield ErrorEvent(message=MSG_SAVE_FAILED)
                    else:
                        collected.add(event)
                    yield event
        finally:
            if not finished:
                # Stopped or disconnected: keep what arrived so far.
                await _shielded(self._save(collected.answer(stopped=True)))

    async def _save(self, answer: Answer) -> bool:
        """Overwrite the placeholder. Never raises: False (and a log line) if it failed."""
        fields = {"conversation_id": str(self.conversation.id), "stopped": answer.stopped}
        try:
            stored = await self.conversations.finish_turn(
                self.user_id, self.conversation.id, self.position, answer
            )
        except Exception as exc:  # noqa: BLE001 - reported to the user as an error event
            log.warning("history_save_failed", extra={"fields": {**fields, "error": repr(exc)}})
            return False
        if not stored:
            # Deleted meanwhile (the conversation or this turn): nothing to save into.
            log.info("history_save_skipped", extra={"fields": fields})
        return True


async def prepare_saved_turn(
    user: User,
    conversation_id: uuid.UUID | None,
    message: str,
    conversations: ConversationRepo,
    settings: Settings,
) -> SavedTurn:
    """Find or create the conversation, build the history and store the user message with
    its placeholder. Raises ``ConversationNotFound``, ``TurnConflict`` (another tab is
    sending) or ``DatabaseUnavailable``; nothing has been streamed yet then."""
    if conversation_id is None:
        history = build_history([], message, settings.chat_max_messages)
        summary: ConversationSummary = await conversations.create_conversation(
            user.id, make_title(message)
        )
    else:
        found = await conversations.get_conversation(user.id, conversation_id, map_events=False)
        if found is None:
            raise ConversationNotFound()
        rows = found.messages
        if (note := context_note(rows)) is not None:
            # Loaded without map events; the context line needs this one note's.
            events = await conversations.get_message_map_events(user.id, found.id, note.position)
            rows = [replace(r, map_events=events or []) if r is note else r for r in rows]
        history = build_history(rows, message, settings.chat_max_messages)
        summary = found
    position = await conversations.append_turn(user.id, summary.id, message)
    if position is None:  # deleted between the lookup and now
        raise ConversationNotFound()
    return SavedTurn(user.id, summary, position, history, conversations)
