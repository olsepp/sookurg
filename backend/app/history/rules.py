"""Pure functions for saved chats: the auto title, the model history built from stored rows,
and the map state at the end of a conversation."""

from typing import Any

from app.agent.messages import ChatMessage, check_history
from app.db.repo import StoredMessage

TITLE_MAX_CHARS = 60


def collapse_whitespace(text: str) -> str:
    return " ".join(text.split())


def make_title(message: str, max_chars: int = TITLE_MAX_CHARS) -> str:
    """A new conversation's title: the first message with whitespace collapsed, cut to at
    most ``max_chars`` at the last word boundary, plus "…" if it was cut. A single word longer
    than that is cut mid-word."""
    text = collapse_whitespace(message)
    if len(text) <= max_chars:
        return text
    cut = text[: max_chars + 1]  # one more, to see whether the cut falls on a space
    space = cut.rfind(" ")
    cut = cut[:space] if space > 0 else text[:max_chars]
    return cut.rstrip(" ,;:") + "…"


def build_history(rows: list[StoredMessage], message: str, max_messages: int) -> list[ChatMessage]:
    """The history to send to the model: the same rules as the frontend's ``toHistory``.

    User/assistant pairs only, skipping pairs whose answer is empty (failed, or stopped
    before any text); then the new user message; then the newest messages, at most
    ``max_messages`` and an odd number, so the history starts with ``user``.
    """
    history: list[ChatMessage] = []
    for question, answer in zip(rows[0::2], rows[1::2], strict=False):
        if question.role != "user" or answer.role != "assistant":
            continue
        if not answer.content.strip():
            continue
        history.append(ChatMessage(role="user", content=question.content))
        history.append(ChatMessage(role="assistant", content=answer.content))
    history.append(ChatMessage(role="user", content=message))
    keep = max_messages if max_messages % 2 else max_messages - 1
    history = history[-keep:]
    check_history(history)
    return history


def final_map_events(messages: list[StoredMessage]) -> list[dict[str, Any]]:
    """The map state at the end of a conversation, as at most one event per layer, for the
    frontend to replay with ``MapState.apply``.

    Like ``apply``, a change of parcel drops everything before it; of the rest, only the last
    event per layer counts. The kept events stay in their original order, so the last one is
    what the map zooms to, as after a live answer.
    """
    events = [e for m in messages if m.role == "assistant" for e in m.map_events]
    if not events:
        return []
    parcel = events[-1].get("cadastral_id")
    start = len(events)
    while start > 0 and events[start - 1].get("cadastral_id") == parcel:
        start -= 1
    last_by_layer = {e.get("layer"): i for i, e in enumerate(events) if i >= start}
    return [events[i] for i in sorted(last_by_layer.values())]
