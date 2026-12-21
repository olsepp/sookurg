"""Map data the panel fetches itself, without a model call and without SSE.

- ``GET /api/map/stands/{cadastral_id}``: stand polygons for the "Eraldised" checkbox.
- ``GET /api/map/property-stands/{cadastral_id}``: the same for a whole property, from any of
  its units (spec 07 §7).
- ``GET /api/map/stands/{cadastral_id}/{stand}``: one stand's composition for the map popup.
- ``GET /api/map/protection/{cadastral_id}`` and ``/api/map/property-protection/{cadastral_id}``:
  the "Looduskaitse" layer of a unit or of a whole property (spec 08 §7).
- ``GET /api/map/notifications/{cadastral_id}`` and
  ``/api/map/property-notifications/{cadastral_id}``: the "Metsateatised" layer of a unit or
  of a whole property (spec 13 §7).
- ``GET /api/map/units-near?lon=&lat=``: the cadastral units at or near the phone's position,
  for "Kus ma olen?" (spec 15 §5.1). The position is never logged.
- ``GET /api/map/open/unit/{cadastral_id}`` and ``/api/map/open/property/{cadastral_id}``: a
  unit or the property containing it opened on the map without the model (spec 15 §5.3): the
  map events get_cadastral_unit / get_property would emit, the map note's text and the
  citation. Nothing is stored; a saved chat uses ``POST /api/conversations/open-map``.
"""

import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException

from app.agent.chat import map_event
from app.api.deps import get_tool_deps
from app.tools import forest_stands, notifications, property_stands, protection, stand_composition
from app.tools.base import ToolDeps, ToolOutput, utc_timestamp
from app.tools.units import (
    MapOpening,
    NoProperty,
    PropertyRef,
    fetch_unit,
    open_property,
    open_unit,
    property_boundary,
    units_near,
)
from app.tools.validation import normalize_id, normalize_position
from app.wfs.client import WfsError

log = logging.getLogger("app.api.map")
router = APIRouter()

MSG_INVALID_ID = "Vigane katastritunnus."
MSG_INVALID_STAND = "Vigane eraldise nimi."
MSG_STAND_NOT_FOUND = "Sellel katastriüksusel pole selle nimega eraldist."
MSG_STAND_AMBIGUOUS = "Registris on selle nimega mitu eraldist."
MSG_SERVICE_DOWN = "Metsaregistri teenus ei vastanud. Proovi hiljem uuesti."
MSG_CADASTRE_DOWN = "Katastri teenus ei vastanud. Proovi hiljem uuesti."
MSG_TOO_MANY_UNITS = "Kinnistul on liiga palju katastriüksusi."
MSG_NOT_IN_ESTONIA = "Asukoht ei ole Eestis."
MSG_UNIT_NOT_FOUND = "Katastriüksust ei leitud."
MSG_NO_PROPERTY = "Katastriüksusel pole kinnistut."
MSG_PROTECTION_DOWN = "Looduskaitse andmete teenus ei vastanud. Proovi hiljem uuesti."
EMPTY_COLLECTION = {"type": "FeatureCollection", "features": []}

# The composition result's fields the popup gets (no source, fetch time or ``found`` flag).
COMPOSITION_FIELDS = ("stand", "area_ha", "mean_age", "inventory_date", "storeys")


@router.get("/api/map/units-near")
async def nearby_units(
    deps: Annotated[ToolDeps, Depends(get_tool_deps)],
    lon: str | None = None,
    lat: str | None = None,
) -> dict:
    """The units containing the position or within 50 m of it, inside first, then by
    distance, at most 5; no geometry. The raw strings are parsed here (not by FastAPI) so a
    missing or non-numeric value gets the same Estonian 422 as one outside Estonia."""
    started = time.perf_counter()
    record: dict = {"unit_count": 0, "status": 200}
    try:
        position = normalize_position(lon, lat)
        if position is None:
            raise HTTPException(status_code=422, detail=MSG_NOT_IN_ESTONIA)
        try:
            nearby = await units_near(*position, deps)
        except WfsError:
            raise HTTPException(status_code=503, detail=MSG_CADASTRE_DOWN) from None
        record["unit_count"] = len(nearby.units)
        return {"units": nearby.units, "fetched_at": utc_timestamp(nearby.fetched_at)}
    except HTTPException as exc:
        record["status"] = exc.status_code
        raise
    finally:
        record["duration_ms"] = round((time.perf_counter() - started) * 1000)
        level = logging.INFO if record["status"] == 200 else logging.WARNING
        log.log(level, "map_units_near", extra={"fields": record})


OpenKind = Literal["unit", "property"]


async def opening(kind: OpenKind, cadastral_id: str, deps: ToolDeps) -> MapOpening:
    """A unit or its property opened on the map. Raises HTTPException: 422 for a malformed
    number, 404 for an unknown unit or (``property``) one without a property number, 503
    when the cadastre fails. Shared with ``POST /api/conversations/open-map``."""
    valid_id = normalize_id(cadastral_id)
    if valid_id is None:
        raise HTTPException(status_code=422, detail=MSG_INVALID_ID)
    try:
        found = await (open_unit if kind == "unit" else open_property)(valid_id, deps)
    except NoProperty:
        raise HTTPException(status_code=404, detail=MSG_NO_PROPERTY) from None
    except WfsError:
        raise HTTPException(status_code=503, detail=MSG_CADASTRE_DOWN) from None
    if found is None:
        raise HTTPException(status_code=404, detail=MSG_UNIT_NOT_FOUND)
    return found


def opening_events(found: MapOpening) -> list[dict]:
    """The map events' payloads, exactly as the SSE ``map`` events carry them (and as a saved
    answer stores them)."""
    return [map_event(update).model_dump(exclude={"type"}) for update in found.updates]


def opening_citations(found: MapOpening) -> list[dict]:
    return [{"source": found.citation.source, "detail": found.citation.detail}]


async def open_on_map(kind: OpenKind, cadastral_id: str, deps: ToolDeps) -> dict:
    started = time.perf_counter()
    record: dict = {"kind": kind, "cadastral_id": normalize_id(cadastral_id), "status": 200}
    try:
        found = await opening(kind, cadastral_id, deps)
        return {
            "events": opening_events(found),
            "title": found.title,
            "citations": opening_citations(found),
        }
    except HTTPException as exc:
        record["status"] = exc.status_code
        raise
    finally:
        record["duration_ms"] = round((time.perf_counter() - started) * 1000)
        level = logging.INFO if record["status"] == 200 else logging.WARNING
        log.log(level, "map_open", extra={"fields": record})


@router.get("/api/map/open/unit/{cadastral_id}")
async def open_unit_on_map(
    cadastral_id: str, deps: Annotated[ToolDeps, Depends(get_tool_deps)]
) -> dict:
    """One unit on the map, as get_cadastral_unit puts it there (scope ``ky:<id>``)."""
    return await open_on_map("unit", cadastral_id, deps)


@router.get("/api/map/open/property/{cadastral_id}")
async def open_property_on_map(
    cadastral_id: str, deps: Annotated[ToolDeps, Depends(get_tool_deps)]
) -> dict:
    """The property containing the unit on the map, as get_property puts it there (scope
    ``kinnistu:<number>``)."""
    return await open_on_map("property", cadastral_id, deps)


@router.get("/api/map/stands/{cadastral_id}")
async def stands(cadastral_id: str, deps: Annotated[ToolDeps, Depends(get_tool_deps)]) -> dict:
    """The parcel's stand polygons as a FeatureCollection (EPSG:4326), empty if it has none.

    Runs the list_forest_stands tool (same WFS client, cache and code lists as the chat), so
    asking the bot about the stands before or after doesn't hit the forest register twice.
    Only the tool's map update is returned, not its result for the model.
    """
    started = time.perf_counter()
    record: dict = {"cadastral_id": None, "feature_count": 0, "status": 200}
    try:
        valid_id = normalize_id(cadastral_id)
        if valid_id is None:  # the raw value is not logged
            record["status"] = 422
            raise HTTPException(status_code=422, detail=MSG_INVALID_ID)
        record["cadastral_id"] = valid_id

        output = await forest_stands.unit_stands(valid_id, deps)
        if output.is_error:
            record["status"] = 503
            raise HTTPException(status_code=503, detail=MSG_SERVICE_DOWN)

        geojson = stands_geojson(output)
        record["feature_count"] = len(geojson["features"])
        return {"cadastral_id": valid_id, "geojson": geojson}
    finally:
        record["duration_ms"] = round((time.perf_counter() - started) * 1000)
        level = logging.INFO if record["status"] == 200 else logging.WARNING
        log.log(level, "map_stands", extra={"fields": record})


@router.get("/api/map/property-stands/{cadastral_id}")
async def property_stands_layer(
    cadastral_id: str, deps: Annotated[ToolDeps, Depends(get_tool_deps)]
) -> dict:
    """The stand polygons of every unit of the property ``cadastral_id`` belongs to, each
    with its ``cadastral_id``; a unit without a property gives its own stands. Same response
    as ``/api/map/stands/{cadastral_id}``; 409 when the property has too many units.

    Runs the list_property_stands tool's lookups (same WFS client and cache as the chat),
    without the unit outlines: the panel has them already.
    """
    started = time.perf_counter()
    record: dict = {"cadastral_id": None, "feature_count": 0, "status": 200}
    try:
        valid_id = normalize_id(cadastral_id)
        if valid_id is None:  # the raw value is not logged
            record["status"] = 422
            raise HTTPException(status_code=422, detail=MSG_INVALID_ID)
        record["cadastral_id"] = valid_id

        ref = PropertyRef(cadastral_id=valid_id)
        output = await property_stands.property_stands(ref, deps, draw_units=False)
        if output.is_error:
            record["status"] = 503
            cadastre = output.model_result.get("source") == property_stands.CADASTRE_SOURCE
            raise HTTPException(
                status_code=503, detail=MSG_CADASTRE_DOWN if cadastre else MSG_SERVICE_DOWN
            )
        if output.model_result.get("too_many_units"):
            record["status"] = 409
            raise HTTPException(status_code=409, detail=MSG_TOO_MANY_UNITS)

        geojson = stands_geojson(output)
        record["feature_count"] = len(geojson["features"])
        return {"cadastral_id": valid_id, "geojson": geojson}
    finally:
        record["duration_ms"] = round((time.perf_counter() - started) * 1000)
        level = logging.INFO if record["status"] == 200 else logging.WARNING
        log.log(level, "map_property_stands", extra={"fields": record})


def stands_geojson(output: ToolOutput) -> dict:
    """The stands layer of a tool's map updates; an empty collection if it has none."""
    update = next((u for u in output.map if u.layer == "stands"), None)
    return update.geojson if update else {"type": "FeatureCollection", "features": []}


@router.get("/api/map/stands/{cadastral_id}/{stand}")
async def stand(
    cadastral_id: str, stand: str, deps: Annotated[ToolDeps, Depends(get_tool_deps)]
) -> dict:
    """One stand's species composition by storey, for the map popup.

    Runs the get_stand_composition tool (same WFS client, cache and code lists as the chat).
    Only the composition is returned, not the tool's map update or citations.
    """
    started = time.perf_counter()
    record: dict = {"cadastral_id": None, "stand": None, "status": 200}
    try:
        valid_id = normalize_id(cadastral_id)
        if valid_id is None:  # the raw values are not logged
            record["status"] = 422
            raise HTTPException(status_code=422, detail=MSG_INVALID_ID)
        record["cadastral_id"] = valid_id
        parsed = stand_composition.parse_stand(stand)
        if parsed is None:
            record["status"] = 422
            raise HTTPException(status_code=422, detail=MSG_INVALID_STAND)

        # Only the composition: the popup's stand and unit are on the map already.
        output = await stand_composition.look_up(valid_id, *parsed, deps)
        result = output.model_result
        record["stand"] = result.get("stand")
        error = result.get("error")
        if error == "ambiguous_stand":
            record["status"] = 409
            raise HTTPException(status_code=409, detail=MSG_STAND_AMBIGUOUS)
        if output.is_error:
            record["status"] = 503
            raise HTTPException(status_code=503, detail=MSG_SERVICE_DOWN)
        if not result.get("found"):
            record["status"] = 404
            raise HTTPException(status_code=404, detail=MSG_STAND_NOT_FOUND)

        return {"cadastral_id": valid_id, **{key: result[key] for key in COMPOSITION_FIELDS}}
    finally:
        record["duration_ms"] = round((time.perf_counter() - started) * 1000)
        level = logging.INFO if record["status"] == 200 else logging.WARNING
        log.log(level, "map_stand", extra={"fields": record})


# --- Nature protection (spec 08 §7) -----------------------------------------------------------


@router.get("/api/map/protection/{cadastral_id}")
async def unit_protection(
    cadastral_id: str, deps: Annotated[ToolDeps, Depends(get_tool_deps)]
) -> dict:
    """Protected areas, zones, key habitats and objects within the radius of the unit, as a
    FeatureCollection (EPSG:4326, spec 08 §5.5), empty when nothing is near or the unit is
    unknown. The same lookups as get_cadastral_unit's (same WFS client and cache)."""
    return await land_layer(
        cadastral_id, deps, "map_protection", unit_land, protection_features, MSG_PROTECTION_DOWN
    )


@router.get("/api/map/property-protection/{cadastral_id}")
async def property_protection(
    cadastral_id: str, deps: Annotated[ToolDeps, Depends(get_tool_deps)]
) -> dict:
    """The same for the whole property ``cadastral_id`` belongs to, measured against its outer
    boundary (a unit without a property: against that unit); 409 when the property has too
    many units. The same lookups as get_property's."""
    return await land_layer(
        cadastral_id,
        deps,
        "map_property_protection",
        property_land,
        protection_features,
        MSG_PROTECTION_DOWN,
    )


async def protection_features(land: MapLand, deps: ToolDeps) -> dict | None:
    found = await protection.lookup(land.geometry, deps)
    return protection.map_features(found) if found is not None else None


# --- Forest notifications (spec 13 §7) --------------------------------------------------------


@router.get("/api/map/notifications/{cadastral_id}")
async def unit_notifications(
    cadastral_id: str, deps: Annotated[ToolDeps, Depends(get_tool_deps)]
) -> dict:
    """The valid forest notifications on the unit, as a FeatureCollection (EPSG:4326, spec 13
    §5.4), empty when there are none or the unit is unknown. The same lookup as
    get_cadastral_unit's (same WFS client and cache)."""
    return await land_layer(
        cadastral_id, deps, "map_notifications", unit_land, notification_features, MSG_SERVICE_DOWN
    )


@router.get("/api/map/property-notifications/{cadastral_id}")
async def property_notifications(
    cadastral_id: str, deps: Annotated[ToolDeps, Depends(get_tool_deps)]
) -> dict:
    """The same for the whole property ``cadastral_id`` belongs to (a unit without a
    property: that unit); 409 when the property has too many units. The same lookup as
    get_property's."""
    return await land_layer(
        cadastral_id,
        deps,
        "map_property_notifications",
        property_land,
        notification_features,
        MSG_SERVICE_DOWN,
    )


async def notification_features(land: MapLand, deps: ToolDeps) -> dict | None:
    found = await notifications.lookup(land.geometry, land.units, deps)
    return notifications.map_features(found) if found is not None else None


# --- The land of a unit or a property, for its map layers --------------------------------------


@dataclass(frozen=True)
class MapLand:
    """The land a layer is measured against, as the tools measure it: a unit's outline or a
    property's outer boundary, and its cadastral units (cadastre features with outlines)."""

    geometry: dict
    units: list[dict]


async def unit_land(cadastral_id: str, deps: ToolDeps) -> MapLand | None:
    """The unit's outline; None for an unknown unit or one without an outline. Raises
    WfsError."""
    found = await fetch_unit(cadastral_id, deps)
    if not found.features:
        return None
    unit = found.features[0]
    geometry = unit.get("geometry")
    return MapLand(geometry, [unit]) if geometry else None


async def property_land(cadastral_id: str, deps: ToolDeps) -> MapLand | None:
    """The property's outer boundary, as get_property measures it; None for an unknown unit or
    a failed union. Raises WfsError, or a 409 above MAX_PROPERTY_UNITS (get_property skips
    the lookups then)."""
    prop = await PropertyRef(cadastral_id=cadastral_id).load(deps)
    if not prop.units:
        return None
    if len(prop.units) > deps.settings.max_property_units:
        raise HTTPException(status_code=409, detail=MSG_TOO_MANY_UNITS)
    boundary = property_boundary(prop)
    return MapLand(boundary, prop.units) if boundary else None


async def land_layer(
    cadastral_id: str,
    deps: ToolDeps,
    event: str,
    land_of: Callable[[str, ToolDeps], Awaitable[MapLand | None]],
    features_of: Callable[[MapLand, ToolDeps], Awaitable[dict | None]],
    service_down: str,
) -> dict:
    """The FeatureCollection ``features_of`` gives for the land ``land_of`` gives (empty
    without land), logged as ``event``. A failed cadastre lookup is a 503 with the cadastre's
    message, a failed layer lookup a 503 with ``service_down``."""
    started = time.perf_counter()
    record: dict = {"cadastral_id": None, "feature_count": 0, "status": 200}
    try:
        valid_id = normalize_id(cadastral_id)
        if valid_id is None:  # the raw value is not logged
            raise HTTPException(status_code=422, detail=MSG_INVALID_ID)
        record["cadastral_id"] = valid_id

        try:
            land = await land_of(valid_id, deps)
        except WfsError:
            raise HTTPException(status_code=503, detail=MSG_CADASTRE_DOWN) from None
        geojson = None
        if land is not None:
            try:
                geojson = await features_of(land, deps)
            except WfsError:
                raise HTTPException(status_code=503, detail=service_down) from None
        if geojson is None:
            geojson = {**EMPTY_COLLECTION, "features": []}
        record["feature_count"] = len(geojson["features"])
        return {"cadastral_id": valid_id, "geojson": geojson}
    except HTTPException as exc:
        record["status"] = exc.status_code
        raise
    finally:
        record["duration_ms"] = round((time.perf_counter() - started) * 1000)
        level = logging.INFO if record["status"] == 200 else logging.WARNING
        log.log(level, event, extra={"fields": record})
