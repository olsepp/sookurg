"""What a tool is, what it returns, and what it gets to work with."""

import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Literal

from app.codes import CodeLists
from app.config import Settings
from app.wfs.client import WfsClient

MapLayer = Literal["parcel", "property", "stands", "stand", "matches"]


@dataclass(frozen=True)
class MapUpdate:
    """What a tool run puts on the map. Goes to the browser as a ``map`` event, never to Claude.

    ``scope`` is what the map shows (spec 07 §8.1): ``ky:<cadastral_id>`` (one unit),
    ``kinnistu:<property_id>`` (one property) or ``otsing:<name>|<place>`` (a search result);
    see ``unit_scope``, ``property_scope`` and ``search_scope``. ``cadastral_id`` is set for
    ``ky:`` updates and None otherwise.

    ``geojson`` is a FeatureCollection in EPSG:4326 (``[lon, lat]``). ``parcel`` features have
    ``properties.cadastral_id`` (and ``name`` in a property); ``property`` is the property's
    outer boundary (``name``, ``unit_count``); ``stands`` and ``stand`` features have
    ``properties.stand`` (the stand name), ``main_species_code``, ``main_species`` and
    ``area_ha`` (and ``cadastral_id`` in a property); ``matches`` features are the units of
    search matches (``n``, ``name``, ``municipality``, ``cadastral_id``).
    ``highlight`` is the stand name for ``layer="stand"``, and ``outline`` the outline of that
    stand's unit (a ``parcel`` FeatureCollection): stands are never shown without their unit,
    so when the highlight switches the map to the unit, the map draws this as its parcel.
    """

    layer: MapLayer
    scope: str
    geojson: dict
    cadastral_id: str | None = None
    highlight: str | None = None
    outline: dict | None = None


def unit_scope(cadastral_id: str) -> str:
    return f"ky:{cadastral_id}"


def property_scope(property_id: str) -> str:
    return f"kinnistu:{property_id}"


def search_scope(name: str, place: str) -> str:
    """``otsing:<name>|<place>`` from the normalised values; ``place`` is "" when none."""
    return f"otsing:{name}|{place}"


def unit_map(
    layer: MapLayer,
    cadastral_id: str,
    geojson: dict,
    *,
    highlight: str | None = None,
    outline: dict | None = None,
) -> MapUpdate:
    """A map update in one unit's scope."""
    return MapUpdate(layer, unit_scope(cadastral_id), geojson, cadastral_id, highlight, outline)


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
    ``fetched_at``, or ``error`` + ``message``. ``map`` and ``citations`` are for the UI and
    are never sent to Claude; errors and not-found results have neither. ``map`` holds the
    run's map updates and ``citations`` its sources (one per register its data came from),
    each emitted in this order: the map events first, then the sources.
    """

    model_result: dict
    is_error: bool = False
    map: tuple[MapUpdate, ...] = ()
    citations: tuple[Citation, ...] = ()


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
