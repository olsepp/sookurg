"""Pure functions for saved chats: the auto title, the model history built from stored rows
(with the context line of a map note), and the map state at the end of a conversation."""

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


def _pairs(rows: list[StoredMessage]) -> list[tuple[int, StoredMessage, StoredMessage]]:
    """The user/assistant pairs that are sent to the model, with the answer's row index: a
    user message followed by its assistant answer, skipped when the answer is empty (failed,
    or stopped before any text). Map notes between them don't break a pair."""
    pairs = []
    for i, row in enumerate(rows[:-1]):
        answer = rows[i + 1]
        if row.role == "user" and answer.role == "assistant" and answer.content.strip():
            pairs.append((i + 1, row, answer))
    return pairs


def context_note(rows: list[StoredMessage]) -> StoredMessage | None:
    """The map note (role ``map``, spec 15 §5.4) the model gets as context with the next
    message: the newest one after the last pair sent. None when there is none."""
    pairs = _pairs(rows)
    after = pairs[-1][0] + 1 if pairs else 0
    return next((r for r in reversed(rows[after:]) if r.role == "map"), None)


def build_history(rows: list[StoredMessage], message: str, max_messages: int) -> list[ChatMessage]:
    """The history to send to the model: the same rules as the frontend's ``toHistory``.

    The pairs of ``_pairs``; map notes are not sent, except that ``context_note`` becomes a
    context line in front of the new user message (``map_note_context``; it needs that
    row's ``map_events``). Then the newest messages, at most ``max_messages`` and an odd
    number, so the history starts with ``user``. The limits are checked before the context
    line is added: it is not user input.
    """
    history: list[ChatMessage] = []
    for _, question, answer in _pairs(rows):
        history.append(ChatMessage(role="user", content=question.content))
        history.append(ChatMessage(role="assistant", content=answer.content))
    history.append(ChatMessage(role="user", content=message))
    keep = max_messages if max_messages % 2 else max_messages - 1
    history = history[-keep:]
    check_history(history)
    note = context_note(rows)
    context = map_note_context(note.map_events) if note is not None else None
    if context:
        history[-1] = ChatMessage(role="user", content=f"{context}\n{message}")
    return history


# At most this many cadastral numbers in a map note's context line; a large state property
# has hundreds of units.
CONTEXT_MAX_UNITS = 10


def map_note_context(events: list[dict[str, Any]]) -> str | None:
    """The one line the model gets about a map note: what the user opened, from its events'
    scope and cadastral numbers, never coordinates. "(Kasutaja avas kaardil kinnistu 5765750,
    katastriüksus 21401:001:0123.)" or "(Kasutaja avas kaardil katastriüksuse
    21401:001:0123.)". None when the events show neither (nothing to say)."""
    parcel = next((e for e in events if e.get("layer") == "parcel"), None)
    if parcel is None:
        return None
    scope = event_scope(parcel)
    if scope.startswith("ky:"):
        return f"(Kasutaja avas kaardil katastriüksuse {scope.removeprefix('ky:')}.)"
    if not scope.startswith("kinnistu:"):
        return None
    units = sorted(parcel_units(parcel))
    text = f"(Kasutaja avas kaardil kinnistu {scope.removeprefix('kinnistu:')}"
    if len(units) == 1:
        text += f", katastriüksus {units[0]}"
    elif units:
        shown = ", ".join(units[:CONTEXT_MAX_UNITS])
        more = len(units) - CONTEXT_MAX_UNITS
        text += f", katastriüksused {shown}" + (f" ja veel {more}" if more > 0 else "")
    return text + ".)"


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


def _map_events(messages: list[StoredMessage]) -> list[dict[str, Any]]:
    """The map events of the answers and map notes (spec 15 §5.4), in row order."""
    return [e for m in messages if m.role in ("assistant", "map") for e in m.map_events]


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
    events = _map_events(messages)
    _, start = _final_scope_start(events)
    last_by_layer = {e.get("layer"): i for i, e in enumerate(events) if i >= start}
    return [events[i] for i in sorted(last_by_layer.values())]


def final_scope(messages: list[StoredMessage]) -> str | None:
    """The scope the map shows after replaying ``final_map_events`` (None: no map). Saved
    measurements are returned only while it is the scope they were measured in (spec 11
    §4.3)."""
    scope, _ = _final_scope_start(_map_events(messages))
    return scope
