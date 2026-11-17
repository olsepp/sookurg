"""Map data the panel fetches itself, without a model call and without SSE.

- ``GET /api/map/stands/{cadastral_id}``: stand polygons for the "Eraldised" checkbox.
- ``GET /api/map/property-stands/{cadastral_id}``: the same for a whole property, from any of
  its units (spec 07 §7).
- ``GET /api/map/stands/{cadastral_id}/{stand}``: one stand's composition for the map popup.
- ``GET /api/map/protection/{cadastral_id}`` and ``/api/map/property-protection/{cadastral_id}``:
  the "Looduskaitse" layer of a unit or of a whole property (spec 08 §7).
"""

import logging
import time
from collections.abc import Awaitable, Callable
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException

from app.api.deps import get_tool_deps
from app.tools import forest_stands, property_stands, protection, stand_composition
from app.tools.base import ToolDeps, ToolOutput
from app.tools.units import PropertyRef, fetch_unit, property_boundary
from app.tools.validation import normalize_id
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
MSG_PROTECTION_DOWN = "Looduskaitse andmete teenus ei vastanud. Proovi hiljem uuesti."
EMPTY_COLLECTION = {"type": "FeatureCollection", "features": []}

# The composition result's fields the popup gets (no source, fetch time or ``found`` flag).
COMPOSITION_FIELDS = ("stand", "area_ha", "mean_age", "inventory_date", "storeys")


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
    return await protection_layer(cadastral_id, deps, "map_protection", unit_land)


@router.get("/api/map/property-protection/{cadastral_id}")
async def property_protection(
    cadastral_id: str, deps: Annotated[ToolDeps, Depends(get_tool_deps)]
) -> dict:
    """The same for the whole property ``cadastral_id`` belongs to, measured against its outer
    boundary (a unit without a property: against that unit); 409 when the property has too
    many units. The same lookups as get_property's."""
    return await protection_layer(cadastral_id, deps, "map_property_protection", property_land)


async def unit_land(cadastral_id: str, deps: ToolDeps) -> dict | None:
    """The unit's outline; None for an unknown unit. Raises WfsError."""
    found = await fetch_unit(cadastral_id, deps)
    return found.features[0].get("geometry") if found.features else None


async def property_land(cadastral_id: str, deps: ToolDeps) -> dict | None:
    """The property's outer boundary, as get_property measures it; None for an unknown unit or
    a failed union. Raises WfsError, or a 409 above MAX_PROPERTY_UNITS (get_property skips
    the lookup then)."""
    prop = await PropertyRef(cadastral_id=cadastral_id).load(deps)
    if not prop.units:
        return None
    if len(prop.units) > deps.settings.max_property_units:
        raise HTTPException(status_code=409, detail=MSG_TOO_MANY_UNITS)
    return property_boundary(prop)


async def protection_layer(
    cadastral_id: str,
    deps: ToolDeps,
    event: str,
    land_of: Callable[[str, ToolDeps], Awaitable[dict | None]],
) -> dict:
    """The protection FeatureCollection for the land ``land_of`` gives, logged as ``event``."""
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
        found = None
        if land is not None:
            try:
                found = await protection.lookup(land, deps)
            except WfsError:
                raise HTTPException(status_code=503, detail=MSG_PROTECTION_DOWN) from None

        geojson = (
            protection.map_features(found)
            if found is not None
            else {**EMPTY_COLLECTION, "features": []}
        )
        record["feature_count"] = len(geojson["features"])
        return {"cadastral_id": valid_id, "geojson": geojson}
    except HTTPException as exc:
        record["status"] = exc.status_code
        raise
    finally:
        record["duration_ms"] = round((time.perf_counter() - started) * 1000)
        level = logging.INFO if record["status"] == 200 else logging.WARNING
        log.log(level, event, extra={"fields": record})
