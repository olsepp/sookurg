"""Events produced by the agent. They know nothing about HTTP or SSE."""

from typing import Literal

from pydantic import BaseModel


class TextEvent(BaseModel):
    type: Literal["text"] = "text"
    delta: str


class StatusEvent(BaseModel):
    """What the agent is doing right now, e.g. "Otsin katastriüksust 21401:001:0123…"."""

    type: Literal["status"] = "status"
    message: str  # Estonian, safe to show to the user


class MapEvent(BaseModel):
    """Something for the map panel: unit outlines, a property's boundary, stands, one stand to
    highlight, or search matches.

    For the UI only; it is never sent to the model. ``scope`` says what the map shows (one
    unit, one property or a search result); ``cadastral_id`` is set for unit scopes only.
    ``geojson`` is a FeatureCollection in EPSG:4326 (see ``app.tools.base.MapUpdate``).
    """

    type: Literal["map"] = "map"
    layer: Literal["parcel", "property", "stands", "stand", "matches"]
    scope: str
    cadastral_id: str | None
    geojson: dict
    highlight: str | None = None  # the stand name for layer "stand"
    # For layer "stand": the outline of the stand's unit, drawn as the parcel when the
    # highlight switches the map to that unit (stands never show without their unit).
    outline: dict | None = None


class SourceEvent(BaseModel):
    """Where a tool's data came from, for the sources line under the answer.

    For the UI only; it is never sent to the model.
    """

    type: Literal["source"] = "source"
    source: str  # e.g. "Keskkonnaagentuur, metsaregister"
    detail: str | None = None  # Estonian, e.g. "inventeeritud 2012–2022"


class ErrorEvent(BaseModel):
    type: Literal["error"] = "error"
    message: str  # Estonian, safe to show to the user


class ConversationEvent(BaseModel):
    """The saved conversation this turn belongs to: always the first event of a saved-mode
    turn, also for an existing conversation, so a new chat learns its ID and title.

    Yielded by the history layer (``app.history.turn``), never by the agent.
    """

    type: Literal["conversation"] = "conversation"
    id: str
    title: str


class DoneEvent(BaseModel):
    type: Literal["done"] = "done"


Event = (
    TextEvent | StatusEvent | MapEvent | SourceEvent | ErrorEvent | ConversationEvent | DoneEvent
)
