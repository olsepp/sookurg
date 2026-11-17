"""list_property_stands: the forest stands of every cadastral unit of a property.

Spec 07 §7. The property's units come from the cadastre (any one unit or the property number
finds them, as in get_property); their stands come from the forest register in one
``katastri_nr IN (…)`` query. The result is list_forest_stands' result for several units:
every stand names its unit, and ``by_unit`` counts the stands per unit. Stands are never
drawn without their units: the map gets the units' outlines and the property boundary first.
"""

import asyncio
from collections import defaultdict

from app.tools import forest_stands
from app.tools.base import MapUpdate, Tool, ToolDeps, ToolOutput, utc_timestamp
from app.tools.forest_stands import (
    SOURCE,
    inventory_citation,
    service_unavailable,
    stand_polygons,
    summary,
)
from app.tools.property_search import quoted
from app.tools.units import (
    PROPERTY_ID_INPUT,
    Property,
    PropertyRef,
    property_boundary,
    property_map,
    property_ref,
)
from app.tools.units import SOURCE as CADASTRE_SOURCE
from app.wfs.client import WfsError

NAME = "list_property_stands"
LAYER = forest_stands.LAYER
MAX_IDS_IN_RESULT = 30  # cadastral numbers listed when a property has too many units

DESCRIPTION = (
    "Lists the forest stands (eraldised) of every cadastral unit of a property (kinnistu) "
    "from the Estonian forest register, in one result: each stand with its cadastral unit, "
    "area, main species, site type, age, height and inventory date, plus totals by main "
    "species and per unit (by_unit). Takes the cadastral number of any unit of the property, "
    "or the property number (kinnistu number); give one and '' for the other. Use it when "
    "the user asks about the forest or stands of a whole property. Null values are not in "
    "the public data."
)

INPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "cadastral_id": {
            "type": "string",
            "description": (
                "Cadastral number of any unit of the property, format NNNNN:NNN:NNNN, e.g. "
                "20301:002:0962; '' when property_id is given."
            ),
        },
        "property_id": PROPERTY_ID_INPUT,
    },
    "required": ["cadastral_id", "property_id"],
    "additionalProperties": False,
}


def status_message(tool_input: dict) -> str:
    return "Otsin kinnistu metsaeraldisi…"


def cadastre_unavailable() -> ToolOutput:
    return ToolOutput(
        is_error=True,
        model_result={
            "error": "service_unavailable",
            "message": "The cadastre service did not respond. Try again later.",
            "source": CADASTRE_SOURCE,
        },
    )


async def run(tool_input: dict, deps: ToolDeps) -> ToolOutput:
    ref = property_ref(tool_input)
    if isinstance(ref, ToolOutput):
        return ref
    return await property_stands(ref, deps, draw_units=True)


async def property_stands(ref: PropertyRef, deps: ToolDeps, *, draw_units: bool) -> ToolOutput:
    """The tool's work for a validated unit or property number. Without ``draw_units`` (the map
    panel's "Eraldised" checkbox, where the units are already drawn), the units are looked up
    without outlines and the map gets only the stands."""
    try:
        prop = await ref.load(deps, None if draw_units else ("tunnus",))
    except WfsError:
        return cadastre_unavailable()

    if not prop.units:
        return ToolOutput(
            model_result={
                "found": False,
                **ref.not_found(),
                "source": CADASTRE_SOURCE,
                "fetched_at": utc_timestamp(prop.fetched_at),
            }
        )
    if prop.property_id is None:
        # A unit without a property: its stands, exactly as list_forest_stands gives them.
        cadastral_id = prop.unit_ids[0]
        if draw_units:
            return await forest_stands.run({"cadastral_id": cadastral_id}, deps)
        return await forest_stands.unit_stands(cadastral_id, deps)

    unit_ids = prop.unit_ids
    if len(unit_ids) > deps.settings.max_property_units:
        return ToolOutput(
            model_result={
                "too_many_units": True,
                "property_id": prop.property_id,
                "unit_count": len(unit_ids),
                "cadastral_ids": unit_ids[:MAX_IDS_IN_RESULT],
                "message": (
                    "The property has too many cadastral units to list all their stands at "
                    "once. Ask which unit to show and use list_forest_stands for it."
                ),
                "source": CADASTRE_SOURCE,
                "fetched_at": utc_timestamp(prop.fetched_at),
            }
        )

    url = deps.settings.forest_wfs_url
    # Safe to quote: every number passed normalize_id (digits and colons only).
    cql_filter = f"katastri_nr IN ({quoted(unit_ids)})"
    try:
        _, result = await asyncio.gather(
            deps.codes.ensure_loaded(deps.wfs, url),
            deps.wfs.get_features(url, LAYER, cql_filter),
        )
    except WfsError:
        return service_unavailable()

    fetched_at = utc_timestamp(min(prop.fetched_at, result.fetched_at))
    features = [f for f in result.features if (f.get("properties") or {}).get("katastri_nr")]
    rows = [f["properties"] for f in features]
    head = {"property_id": prop.property_id, "cadastral_ids": unit_ids}
    if not rows:
        return ToolOutput(
            model_result={
                **head,
                "stand_count": 0,
                "by_unit": by_unit(unit_ids, rows),
                "message": "The forest register has no forest stands for these cadastral units.",
                "source": SOURCE,
                "fetched_at": fetched_at,
            }
        )

    stands = summary(rows, deps, per_unit=True)
    model_result = {
        **head,
        "stand_count": stands.pop("stand_count"),
        "by_unit": by_unit(unit_ids, rows),
        **stands,
        "source": SOURCE,
        "fetched_at": fetched_at,
    }
    oldest, newest = model_result["oldest_inventory"], model_result["newest_inventory"]
    return ToolOutput(
        model_result=model_result,
        map=stands_map(prop, stand_polygons(features, deps, per_unit=True), draw_units),
        citations=(inventory_citation(oldest and oldest[:4], newest and newest[:4]),),
    )


def by_unit(unit_ids: list[str], rows: list[dict]) -> list[dict]:
    """Stands and their area per unit, every unit of the property (0 when it has none)."""
    counts: dict[str, int] = defaultdict(int)
    areas: dict[str, float] = defaultdict(float)
    for row in rows:
        unit = row["katastri_nr"]
        counts[unit] += 1
        area = row.get("pindala")
        if isinstance(area, int | float) and not isinstance(area, bool):
            areas[unit] += area
    return [
        {"cadastral_id": u, "stand_count": counts[u], "area_ha": round(areas[u], 2)}
        for u in unit_ids
    ]


def stands_map(prop: Property, polygons: dict | None, draw_units: bool) -> tuple[MapUpdate, ...]:
    """The stands in the property's scope, after the units they belong to. Nothing when the
    units can't be drawn: stands never show without their units."""
    if polygons is None:
        return ()
    stands = MapUpdate("stands", prop.scope, polygons)
    if not draw_units:
        return (stands,)
    units = property_map(prop, property_boundary(prop))
    return (*units, stands) if units else ()


tool = Tool(
    name=NAME,
    description=DESCRIPTION,
    input_schema=INPUT_SCHEMA,
    status_message=status_message,
    run=run,
)
