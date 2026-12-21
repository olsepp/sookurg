"""Geometry the services don't provide: a property's outer boundary (the union of its units),
the local metric projection, and how far a point is from an outline."""

import json
import logging
import math

import shapely
from shapely.geometry import Point, mapping, shape
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

log = logging.getLogger("app.tools.geometry")

POLYGONAL = ("Polygon", "MultiPolygon")

# Metres per degree for the local projection (spec 08 §5.3): x = lon · 111 320 · cos(lat₀),
# y = lat · 110 574, with lat₀ the land's middle latitude. Well under 1 % off at property size.
M_PER_DEG_LON_AT_EQUATOR = 111_320
M_PER_DEG_LAT = 110_574

LonLat = tuple[float, float]


def to_local(geometry: BaseGeometry, lat0: float) -> BaseGeometry:
    """Lon/lat degrees -> local metres around latitude ``lat0`` (spec 08 §5.3)."""
    scale = (M_PER_DEG_LON_AT_EQUATOR * math.cos(math.radians(lat0)), M_PER_DEG_LAT)
    return shapely.transform(geometry, lambda coords: coords * scale)


def point_in_outline(point: LonLat, geometry: dict) -> bool:
    """Whether the point lies in a GeoJSON polygon or multipolygon (on its boundary counts;
    in a hole doesn't). Raises on a geometry shapely can't read."""
    return shapely.make_valid(shape(geometry)).covers(Point(point))


def distance_to_outline_m(point: LonLat, geometry: dict) -> float:
    """The shortest distance in metres from the point to a GeoJSON polygon or multipolygon,
    in the local projection around the point's latitude: 0 inside it, the distance to a
    hole's edge in a hole. Raises on a geometry shapely can't read."""
    lat0 = point[1]
    outline = to_local(shapely.make_valid(shape(geometry)), lat0)
    return outline.distance(to_local(Point(point), lat0))


def union_outline(geometries: list[dict]) -> dict | None:
    """The union of GeoJSON polygons as one GeoJSON ``Polygon`` or ``MultiPolygon`` (units in
    two villages need not touch). None, with a warning in the log, if the union fails or is
    empty: the caller then leaves the boundary out and the unit outlines still show."""
    try:
        parts = [shapely.make_valid(shape(g)) for g in geometries if g]
        union = unary_union(parts)
        if union.geom_type not in POLYGONAL:
            # make_valid can turn a degenerate ring into lines or points: keep the areas.
            union = unary_union(
                [g for g in getattr(union, "geoms", [union]) if g.geom_type in POLYGONAL]
            )
        if union.is_empty or union.geom_type not in POLYGONAL:
            log.warning("union_empty", extra={"fields": {"parts": len(parts)}})
            return None
        # Through JSON, so coordinates are lists (as in the services' GeoJSON), not tuples.
        return json.loads(json.dumps(mapping(union)))
    except Exception as exc:  # noqa: BLE001 - shapely/GEOS errors vary; the boundary is optional
        log.warning("union_failed", extra={"fields": {"error": repr(exc)}})
        return None
