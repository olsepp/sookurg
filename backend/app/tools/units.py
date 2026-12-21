"""Cadastral units and the properties they belong to: what the cadastre tools share.

Field names and units: docs/data-notes.md §1. A property (``kinnistu``) is one or more
cadastral units; a unit whose ``kinnistu`` is null is a property of its own (§1.2).
"""

import logging
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime

from app.tools.base import (
    Citation,
    MapUpdate,
    ToolDeps,
    ToolOutput,
    estonian_date,
    feature_collection,
    property_scope,
    to_date,
    unit_map,
    unit_scope,
)
from app.tools.geometry import distance_to_outline_m, union_outline
from app.tools.protection import bbox_filter, search_box
from app.tools.validation import (
    invalid_cadastral_id,
    invalid_property_id,
    invalid_property_lookup,
    normalize_id,
    normalize_property_id,
)
from app.wfs.client import WfsError, WfsResult

log = logging.getLogger("app.tools.units")

LAYER = "kataster:ky_kehtiv"
SOURCE = "Maa- ja Ruumiamet, katastriregister"
# The cadastre's geometry field: naming it in propertyName brings the outlines along.
GEOMETRY_FIELD = "geom"

# Land cover: cadastre field -> result key. Values are m².
LAND_COVER_FIELDS = {
    "mets": "forest",
    "haritav": "arable",
    "rohumaa": "grassland",
    "ouemaa": "yard",
    "muumaa": "other",
}

# Purpose codes are ASCII upper case with the diacritics dropped (checked against the live
# service 2026-11-08: all 15 codes in use). The generic rule handles most; these need ä/ö/ü.
PURPOSE_NAMES = {
    "ARIMAA": "Ärimaa",
    "JAATMEHOIDLA_MAA": "Jäätmehoidla maa",
    "MAETOOSTUSMAA": "Mäetööstusmaa",
    "TURBATOOSTUSMAA": "Turbatööstusmaa",
    "UHISKONDLIKE_EHITISTE_MAA": "Ühiskondlike ehitiste maa",
    "ULDKASUTATAV_MAA": "Üldkasutatav maa",
}


def m2_to_ha(value: object) -> float | None:
    """m² -> ha, 2 decimals. None (= none of this land) stays None, never 0."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return round(value / 10_000, 2)


def sum_m2_to_ha(values: Iterable[object]) -> float | None:
    """The sum of m² values in ha, 2 decimals; None when none of them is a number."""
    numbers = [v for v in values if isinstance(v, int | float) and not isinstance(v, bool)]
    return m2_to_ha(sum(numbers)) if numbers else None


def purposes(props: dict) -> list[dict]:
    result = []
    for i in (1, 2, 3):
        code = props.get(f"siht{i}")
        if not code:
            continue
        result.append({"name": purpose_name(code), "share_pct": props.get(f"so_prts{i}")})
    return result


def purpose_name(code: str) -> str:
    """``KAITSEALUNE_MAA`` -> ``Kaitsealune maa``."""
    if code in PURPOSE_NAMES:
        return PURPOSE_NAMES[code]
    text = code.replace("_", " ").strip().lower()
    return text[:1].upper() + text[1:]


def distinct(values: Iterable[object]) -> list[str]:
    """The non-empty strings among ``values``, each once, in order."""
    return list(dict.fromkeys(v for v in values if isinstance(v, str) and v))


def unit_id(props: dict) -> str | None:
    """A unit's validated cadastral number (it may go into a filter), or None."""
    return normalize_id(props.get("tunnus"))


def property_key(props: dict) -> tuple[str | None, str]:
    """What groups a unit into a property: ``(property_id, "")`` for a unit of a property,
    ``(None, cadastral_id)`` for a unit without one (a property of its own). A malformed
    ``kinnistu`` counts as none: it could not go into a filter."""
    property_id = normalize_property_id(props.get("kinnistu"))
    return (property_id, "") if property_id else (None, props.get("tunnus") or "")


def by_cadastral_id(rows: Iterable[dict]) -> list[dict]:
    """Rows sorted by cadastral number, smallest first."""
    return sorted(rows, key=lambda r: r.get("tunnus") or "")


# --- Lookups --------------------------------------------------------------------------------


async def fetch_unit(cadastral_id: str, deps: ToolDeps) -> WfsResult:
    """One unit with all its fields and its outline. The same request as
    get_cadastral_unit's, so they share the cache. Raises WfsError."""
    # Safe to quote: callers pass a validated cadastral number (digits and colons only).
    return await deps.wfs.get_features(
        deps.settings.cadastre_wfs_url, LAYER, f"tunnus='{cadastral_id}'"
    )


async def fetch_property_units(
    property_id: str, deps: ToolDeps, fields: tuple[str, ...] | None = None
) -> WfsResult:
    """Every unit of a property: all fields with outlines, or only ``fields`` (no outlines
    unless GEOMETRY_FIELD is one of them). Raises WfsError."""
    # Safe to quote: callers pass a property number checked by normalize_property_id.
    return await deps.wfs.get_features(
        deps.settings.cadastre_wfs_url, LAYER, f"kinnistu='{property_id}'", fields
    )


def outline_of(feature: dict, cadastral_id: str) -> dict | None:
    """A unit's outline for the map, as get_cadastral_unit draws it; None without geometry."""
    return feature_collection([(feature.get("geometry"), {"cadastral_id": cadastral_id})])


async def unit_outline(cadastral_id: str, deps: ToolDeps) -> dict | None:
    """The outline of a unit, to draw with its stands. None if the cadastre can't give it:
    the stands are then left off the map too, never shown without their unit."""
    try:
        found = await fetch_unit(cadastral_id, deps)
    except WfsError:
        return None
    return outline_of(found.features[0], cadastral_id) if found.features else None


def unit_property_id(props: dict) -> str | None:
    """A unit's property number, if it has a usable one. A malformed value is logged and
    treated as none (the unit is then a property of its own)."""
    raw = props.get("kinnistu")
    property_id = normalize_property_id(raw)
    if raw is not None and property_id is None:
        log.warning("malformed_kinnistu", extra={"fields": {"cadastral_id": props.get("tunnus")}})
    return property_id


@dataclass(frozen=True)
class Property:
    """A property's units, found from any one of them. ``units`` is empty when that unit
    doesn't exist; ``property_id`` is None for a unit without a property (its only unit)."""

    property_id: str | None
    units: list[dict]  # GeoJSON features, smallest cadastral number first
    fetched_at: datetime

    @property
    def scope(self) -> str:
        if self.property_id:
            return property_scope(self.property_id)
        return unit_scope(self.units[0]["properties"]["tunnus"])

    @property
    def unit_ids(self) -> list[str]:
        return [f["properties"]["tunnus"] for f in self.units]


async def load_property(
    cadastral_id: str, deps: ToolDeps, fields: tuple[str, ...] | None = None
) -> Property:
    """The property that unit ``cadastral_id`` belongs to, with all its units: all fields
    and outlines, or only ``fields``. Raises WfsError."""
    found = await fetch_unit(cadastral_id, deps)
    if not found.features:
        return Property(None, [], found.fetched_at)
    unit = found.features[0]
    property_id = unit_property_id(unit.get("properties") or {})
    if property_id is None:
        return Property(None, [unit], found.fetched_at)

    result = await fetch_property_units(property_id, deps, fields)
    units = {
        f["properties"]["tunnus"]: f for f in result.features if unit_id(f.get("properties") or {})
    }
    # The unit itself, should the service have missed it (changed in between).
    units.setdefault(cadastral_id, unit)
    ordered = [units[k] for k in sorted(units)]
    return Property(property_id, ordered, min(found.fetched_at, result.fetched_at))


async def load_property_by_number(
    property_id: str, deps: ToolDeps, fields: tuple[str, ...] | None = None
) -> Property:
    """The property with this number (``kinnistu``), with all its units: all fields and
    outlines, or only ``fields``. No units when no unit has that number. Raises WfsError."""
    result = await fetch_property_units(property_id, deps, fields)
    units = {
        f["properties"]["tunnus"]: f for f in result.features if unit_id(f.get("properties") or {})
    }
    ordered = [units[k] for k in sorted(units)]
    return Property(property_id if ordered else None, ordered, result.fetched_at)


# The property number input of get_property and list_property_stands (with cadastral_id).
PROPERTY_ID_INPUT = {
    "type": "string",
    "description": (
        "The property number (kinnistu number, the land register's registriosa number), "
        "1-10 digits, e.g. 641740, when the user gave it; '' when cadastral_id is given."
    ),
}


@dataclass(frozen=True)
class PropertyRef:
    """Which property a tool was asked for: by one of its units, or by its number."""

    cadastral_id: str | None = None
    property_id: str | None = None

    async def load(self, deps: ToolDeps, fields: tuple[str, ...] | None = None) -> Property:
        if self.cadastral_id is not None:
            return await load_property(self.cadastral_id, deps, fields)
        assert self.property_id is not None
        return await load_property_by_number(self.property_id, deps, fields)

    def not_found(self) -> dict:
        """The model result's key and message when nothing was found."""
        if self.cadastral_id is not None:
            return {
                "cadastral_id": self.cadastral_id,
                "message": "No valid cadastral unit with this number in the cadastre.",
            }
        return {
            "property_id": self.property_id,
            "message": (
                "No cadastral unit in the cadastre belongs to a property with this number. "
                "Suggest checking the number, or giving a cadastral number or the property's "
                "name."
            ),
        }


def property_ref(tool_input: dict) -> PropertyRef | ToolOutput:
    """The property a get_property or list_property_stands call asks for: exactly one of
    ``cadastral_id`` and ``property_id`` is given, the other is '' (or missing). An error
    result for anything else; only validated values ever reach a CQL filter."""
    raw_unit = tool_input.get("cadastral_id", "")
    raw_number = tool_input.get("property_id", "")
    given_unit = raw_unit not in ("", None)
    given_number = raw_number not in ("", None)
    if given_unit == given_number:
        return invalid_property_lookup()
    if given_unit:
        cadastral_id = normalize_id(raw_unit)
        return (
            PropertyRef(cadastral_id=cadastral_id)
            if cadastral_id
            else invalid_cadastral_id(raw_unit)
        )
    number = raw_number.strip() if isinstance(raw_number, str) else raw_number
    property_id = normalize_property_id(number)
    return PropertyRef(property_id=property_id) if property_id else invalid_property_id(raw_number)


# --- Map ------------------------------------------------------------------------------------


def unit_outlines(units: list[dict]) -> dict | None:
    """Every unit's outline, with ``cadastral_id`` and ``name``; None if none has one."""
    return feature_collection(
        [
            (
                f.get("geometry"),
                {
                    "cadastral_id": f["properties"]["tunnus"],
                    "name": f["properties"].get("l_aadress"),
                },
            )
            for f in units
        ]
    )


def property_boundary(prop: Property) -> dict | None:
    """The property's outer boundary (a GeoJSON geometry): the union of its units' outlines,
    or the outline of a unit without a property. None when there is none or the union failed.
    The ``property`` map event draws it, the protection lookup measures against it: compute it
    once and pass it to ``property_map``."""
    if prop.property_id is None:
        return prop.units[0].get("geometry") if prop.units else None
    return union_outline([f["geometry"] for f in prop.units if f.get("geometry")])


def property_map(prop: Property, boundary: dict | None) -> tuple[MapUpdate, ...]:
    """A property on the map: its units' outlines (``parcel``) and, for a property with a
    number, its outer boundary (``property``, from ``property_boundary``). A unit without a
    property is one unit."""
    outlines = unit_outlines(prop.units)
    if outlines is None:
        return ()
    if prop.property_id is None:
        return (unit_map("parcel", prop.unit_ids[0], outlines),)
    updates = [MapUpdate("parcel", prop.scope, outlines)]
    if boundary is not None:
        name = " / ".join(distinct(f["properties"].get("l_aadress") for f in prop.units))
        feature = {
            "type": "Feature",
            "geometry": boundary,
            "properties": {"name": name or None, "unit_count": len(prop.units)},
        }
        updates.append(
            MapUpdate("property", prop.scope, {"type": "FeatureCollection", "features": [feature]})
        )
    return tuple(updates)


# --- Opening on the map (spec 15 §5.3) -------------------------------------------------------
# What get_cadastral_unit and get_property put on the map and under the answer, shared with
# the endpoints that open a unit or a property without a model call.


def cadastre_citation(last_changed: str | None) -> Citation:
    """The cadastre's source line; ``last_changed`` is an ISO date (``to_date``)."""
    changed = estonian_date(last_changed)
    return Citation(SOURCE, f"muudetud {changed}" if changed else None)


def units_text(count: int) -> str:
    return "1 katastriüksus" if count == 1 else f"{count} katastriüksust"


@dataclass(frozen=True)
class MapOpening:
    """A unit or a property on the map: its map updates, the cadastre's citation, and the
    map note's text ("Kaardil: …", spec 15 §5.3)."""

    updates: tuple[MapUpdate, ...]
    citation: Citation
    title: str


NOTE_PREFIX = "Kaardil: "


def unit_opening(feature: dict, cadastral_id: str) -> MapOpening:
    """One unit (a cadastre feature with all fields) on the map, as get_cadastral_unit shows
    it: its outline (``parcel``, scope ``ky:<id>``)."""
    props = feature.get("properties") or {}
    outline = outline_of(feature, cadastral_id)
    name = props.get("l_aadress")
    title = f"{NOTE_PREFIX}katastriüksus {cadastral_id}" + (f" ({name})" if name else "")
    return MapOpening(
        (unit_map("parcel", cadastral_id, outline),) if outline else (),
        cadastre_citation(to_date(props.get("muudet"))),
        title,
    )


def property_last_changed(prop: Property) -> str | None:
    """The newest ``muudet`` of the property's units, as an ISO date."""
    changes = [d for f in prop.units if (d := to_date((f.get("properties") or {}).get("muudet")))]
    return max(changes) if changes else None


def property_opening(prop: Property, boundary: dict | None) -> MapOpening:
    """A property (with units, all fields) on the map, as get_property shows it: the units'
    outlines and the outer boundary (``property_map``). The note names it as the map panel's
    title does (``mapTitle``): the units' names and their count."""
    names = " / ".join(distinct(f["properties"].get("l_aadress") for f in prop.units))
    if prop.property_id is None:
        what = f"katastriüksus {prop.unit_ids[0]}" + (f" ({names})" if names else "")
    else:
        count = units_text(len(prop.units))
        what = f"kinnistu {prop.property_id} ({names + ' · ' if names else ''}{count})"
    return MapOpening(
        property_map(prop, boundary),
        cadastre_citation(property_last_changed(prop)),
        NOTE_PREFIX + what,
    )


class NoProperty(Exception):
    """The unit has no property number (``kinnistu``), so there is no property to open."""


async def open_unit(cadastral_id: str, deps: ToolDeps) -> MapOpening | None:
    """The unit with this (validated) number on the map; None when it doesn't exist. Raises
    WfsError."""
    found = await fetch_unit(cadastral_id, deps)
    if not found.features:
        return None
    return unit_opening(found.features[0], cadastral_id)


async def open_property(cadastral_id: str, deps: ToolDeps) -> MapOpening | None:
    """The property containing the unit with this (validated) number on the map; None when
    the unit doesn't exist. Raises NoProperty for a unit without a property number, and
    WfsError."""
    prop = await load_property(cadastral_id, deps)
    if not prop.units:
        return None
    if prop.property_id is None:
        raise NoProperty(cadastral_id)
    return property_opening(prop, property_boundary(prop))


# --- Units near a point (spec 15 §5.1) --------------------------------------------------------

NEAR_METERS = 50
NEAR_LIMIT = 5
NEAR_FIELDS = ("tunnus", "l_aadress", "ay_nimi", "ov_nimi", "kinnistu", "pindala", GEOMETRY_FIELD)


@dataclass(frozen=True)
class NearbyUnits:
    units: list[dict]  # inside first, then by distance; at most NEAR_LIMIT
    fetched_at: datetime


async def units_near(lon: float, lat: float, deps: ToolDeps) -> NearbyUnits:
    """The cadastral units containing the point or within NEAR_METERS of it: one ``BBOX``
    request of the point ± NEAR_METERS. ``lon`` / ``lat`` must be validated
    (``normalize_position``). Each unit with ``inside`` and ``distance_m`` (whole metres, 0
    inside); no geometry. Raises WfsError."""
    box = search_box((lon, lat, lon, lat), NEAR_METERS)
    result = await deps.wfs.get_features(
        deps.settings.cadastre_wfs_url, LAYER, bbox_filter(box, GEOMETRY_FIELD), NEAR_FIELDS
    )
    found: dict[str, tuple[float, dict]] = {}
    for feature in result.features:
        props = feature.get("properties") or {}
        cadastral_id = unit_id(props)
        geometry = feature.get("geometry")
        if cadastral_id is None or not geometry or cadastral_id in found:
            continue
        try:
            distance = distance_to_outline_m((lon, lat), geometry)
        except Exception as exc:  # noqa: BLE001 - shapely/GEOS errors vary; drop just this unit
            log.warning(
                "near_geometry_failed",
                extra={"fields": {"cadastral_id": cadastral_id, "error": repr(exc)}},
            )
            continue
        if distance > NEAR_METERS:
            continue
        found[cadastral_id] = (distance, near_unit(cadastral_id, props, distance))
    ordered = sorted(found.values(), key=lambda pair: (pair[0], pair[1]["cadastral_id"]))
    return NearbyUnits([unit for _, unit in ordered[:NEAR_LIMIT]], result.fetched_at)


def near_unit(cadastral_id: str, props: dict, distance: float) -> dict:
    """One row of the ``units-near`` answer."""
    return {
        "cadastral_id": cadastral_id,
        "address": props.get("l_aadress") or None,
        "place": ", ".join(distinct([props.get("ay_nimi"), props.get("ov_nimi")])) or None,
        "property_id": normalize_property_id(props.get("kinnistu")),
        "area_ha": m2_to_ha(props.get("pindala")),
        "inside": distance == 0,
        "distance_m": round(distance) if distance == 0 else max(1, round(distance)),
    }
