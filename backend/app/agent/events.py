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


class ErrorEvent(BaseModel):
    type: Literal["error"] = "error"
    message: str  # Estonian, safe to show to the user


class DoneEvent(BaseModel):
    type: Literal["done"] = "done"


Event = TextEvent | StatusEvent | ErrorEvent | DoneEvent
