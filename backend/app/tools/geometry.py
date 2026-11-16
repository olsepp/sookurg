"""Geometry the services don't provide: a property's outer boundary, the union of its units."""

import json
import logging

import shapely
from shapely.geometry import mapping, shape
from shapely.ops import unary_union

log = logging.getLogger("app.tools.geometry")

POLYGONAL = ("Polygon", "MultiPolygon")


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
