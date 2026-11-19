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


def event_scope(event: dict[str, Any]) -> str:
    """A stored map event's scope. Events stored before spec 07 have none: they were all in
    one unit's scope."""
    return event.get("scope") or f"ky:{event.get('cadastral_id')}"


def parcel_units(event: dict[str, Any]) -> frozenset[str]:
    """The cadastral numbers of a ``parcel`` event's unit outlines."""
    features = (event.get("geojson") or {}).get("features") or []
    return frozenset(
        unit
        for f in features
        if isinstance(unit := (f.get("properties") or {}).get("cadastral_id"), str)
    )


def stays_in_scope(event: dict[str, Any], scope: str | None, units: frozenset[str]) -> bool:
    """Whether ``event`` keeps the map in ``scope`` (spec 07 §8.1): its own scope, or a
    ``stand`` highlight of one unit while the map shows a property that has that unit among
    its outlines. ``parcel`` and ``stands`` events of such a unit switch to the unit."""
    event_s = event_scope(event)
    if event_s == scope:
        return True
    return (
        event.get("layer") == "stand"
        and scope is not None
        and scope.startswith("kinnistu:")
        and event_s.startswith("ky:")
        and event_s.removeprefix("ky:") in units
    )


def _assistant_events(messages: list[StoredMessage]) -> list[dict[str, Any]]:
    return [e for m in messages if m.role == "assistant" for e in m.map_events]


def _final_scope_start(events: list[dict[str, Any]]) -> tuple[str | None, int]:
    """Walk ``events`` as ``MapState.apply`` does: the scope the map ends in (None without
    events) and the index of the event that switched to it."""
    scope: str | None = None
    units: frozenset[str] = frozenset()
    start = 0
    for i, event in enumerate(events):
        if not stays_in_scope(event, scope, units):
            scope, units, start = event_scope(event), frozenset(), i
        if event.get("layer") == "parcel" and event_scope(event) == scope:
            units = parcel_units(event)
    return scope, start


def final_map_events(messages: list[StoredMessage]) -> list[dict[str, Any]]:
    """The map state at the end of a conversation, as at most one event per layer, for the
    frontend to replay with ``MapState.apply``.

    Like ``apply``, an event of another scope switches the map and drops everything before
    it (see ``stays_in_scope`` for the one exception); of the rest, only the last event per
    layer counts. The kept events stay in their original order, so the last one is what the
    map zooms to, as after a live answer.
    """
    events = _assistant_events(messages)
    _, start = _final_scope_start(events)
    last_by_layer = {e.get("layer"): i for i, e in enumerate(events) if i >= start}
    return [events[i] for i in sorted(last_by_layer.values())]


def final_scope(messages: list[StoredMessage]) -> str | None:
    """The scope the map shows after replaying ``final_map_events`` (None: no map). Saved
    measurements are returned only while it is the scope they were measured in (spec 11
    §4.3)."""
    scope, _ = _final_scope_start(_assistant_events(messages))
    return scope
