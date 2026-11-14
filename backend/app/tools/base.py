"""What a tool is, what it returns, and what it gets to work with."""

import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Literal

from app.codes import CodeLists
from app.config import Settings
from app.wfs.client import WfsClient


@dataclass(frozen=True)
class MapUpdate:
    """What a tool run puts on the map. Goes to the browser as a ``map`` event, never to Claude.

    ``geojson`` is a FeatureCollection in EPSG:4326 (``[lon, lat]``). ``parcel`` features have
    ``properties.cadastral_id``; ``stands`` and ``stand`` features have ``properties.stand``
    (the stand name), ``main_species_code``, ``main_species`` and ``area_ha``.
    ``highlight`` is the stand name for ``layer="stand"``.
    """

    layer: Literal["parcel", "stands", "stand"]
    cadastral_id: str
    geojson: dict
    highlight: str | None = None


def feature_collection(features: list[tuple[dict | None, dict]]) -> dict | None:
    """A FeatureCollection from ``(geometry, properties)`` pairs.

    Features without geometry are dropped; None if nothing is left.
    """
    kept = [
        {"type": "Feature", "geometry": geometry, "properties": properties}
        for geometry, properties in features
        if geometry
    ]
    return {"type": "FeatureCollection", "features": kept} if kept else None


@dataclass(frozen=True)
class Citation:
    """Where a tool's data came from, shown under the answer. Goes to the browser as a
    ``source`` event, never to Claude.

    ``source`` names the register (``Keskkonnaagentuur, metsaregister``); ``detail`` is a short
    Estonian note on the data date (``muudetud 17.10.2026``, ``inventeeritud 2012–2022``).
    """

    source: str
    detail: str | None = None


@dataclass(frozen=True)
class ToolOutput:
    """The result of one tool run.

    ``model_result`` is the compact JSON sent to Claude: data with ``source`` and
    ``fetched_at``, or ``error`` + ``message``. ``map`` and ``citation`` are for the UI and
    are never sent to Claude; errors and not-found results have neither.
    """

    model_result: dict
    is_error: bool = False
    map: MapUpdate | None = None
    citation: Citation | None = None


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


def estonian_date(iso_date: str | None) -> str | None:
    """``2026-10-17`` -> ``17.10.2026``; None stays None."""
    if not iso_date:
        return None
    year, month, day = iso_date.split("-")
    return f"{day}.{month}.{year}"


def round_ha(value: object) -> float | None:
    """A hectare value rounded to 2 decimals; anything that isn't a number becomes None."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return round(value, 2)
