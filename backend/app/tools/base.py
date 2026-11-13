"""What a tool is, what it returns, and what it gets to work with."""

import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime

from app.codes import CodeLists
from app.config import Settings
from app.wfs.client import WfsClient


@dataclass(frozen=True)
class ToolOutput:
    """The result of one tool run.

    ``model_result`` is the compact JSON sent to Claude: data with ``source`` and
    ``fetched_at``, or ``error`` + ``message``. ``geometry`` (GeoJSON) is for the map
    and is never sent to Claude.
    """

    model_result: dict
    is_error: bool = False
    geometry: dict | None = None


@dataclass(frozen=True)
class ToolDeps:
    """Shared resources a tool may use. Tests inject fakes here."""

    wfs: WfsClient
    settings: Settings
    codes: CodeLists = field(default_factory=CodeLists)


@dataclass(frozen=True)
class Tool:
    name: str
    description: str  # English, for the model
    input_schema: dict
    status_message: Callable[[dict], str]  # Estonian line shown while the tool runs
    run: Callable[[dict, ToolDeps], Awaitable[ToolOutput]]

    def definition(self) -> dict:
        """The tool definition as sent to Claude.

        ``strict`` makes the arguments match the schema. ``eager_input_streaming``
        streams the input as it is generated (and skips the API's own validation),
        so every tool must validate its input itself.
        """
        return {
            "name": self.name,
            "description": self.description,
            "input_schema": self.input_schema,
            "strict": True,
            "eager_input_streaming": True,
        }


def utc_timestamp(moment: datetime | None = None) -> str:
    """``2026-11-08T14:00:00Z``."""
    moment = moment or datetime.now(UTC)
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def to_date(value: object) -> str | None:
    """``2019-04-16Z`` or ``2024-04-15T11:34:45.031Z`` -> ``2019-04-16``."""
    if not isinstance(value, str):
        return None
    match = re.match(r"\d{4}-\d{2}-\d{2}", value, re.ASCII)
    return match.group(0) if match else None


def round_ha(value: object) -> float | None:
    """A hectare value rounded to 2 decimals; anything that isn't a number becomes None."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return round(value, 2)
