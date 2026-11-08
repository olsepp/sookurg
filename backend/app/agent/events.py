"""Events produced by the agent. They know nothing about HTTP or SSE."""

from typing import Literal

from pydantic import BaseModel


class TextEvent(BaseModel):
    type: Literal["text"] = "text"
    delta: str


class ErrorEvent(BaseModel):
    type: Literal["error"] = "error"
    message: str  # Estonian, safe to show to the user


class DoneEvent(BaseModel):
    type: Literal["done"] = "done"


Event = TextEvent | ErrorEvent | DoneEvent
