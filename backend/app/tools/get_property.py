"""get_property: a whole property (kinnistu), all its cadastral units, from any one of them
or from its number.

Spec 07 §6.1. The property number is the land register's (kinnistu number, confirmed in
docs/data-notes.md §1.2). Same allow-list as get_cadastral_unit: no taxable value, no admin
IDs, no geometry in the model result. The nature protection on and near the property's outer
boundary comes from EELIS (spec 08 §6.2, ``protection``), the valid forest notifications on
it from the forest register (spec 13 §6.2, ``notifications``).
"""

import asyncio

from app.tools import notifications, protection
from app.tools.base import (
    Citation,
    Tool,
    ToolDeps,
    ToolOutput,
    estonian_date,
    to_date,
    utc_timestamp,
)
from app.tools.units import (
    LAND_COVER_FIELDS,
    PROPERTY_ID_INPUT,
    SOURCE,
    PropertyRef,
    distinct,
    m2_to_ha,
    property_boundary,
    property_map,
    property_ref,
    purposes,
    sum_m2_to_ha,
)
from app.wfs.client import WfsError

NAME = "get_property"

DESCRIPTION = (
    "Returns a whole property (kinnistu) from the Estonian cadastre: every cadastral unit "
    "(katastriüksus) it consists of, with total area, land-cover totals including forest "
    "land, ownership, a list of the units, nature protection on and within 500 m of the "
    "property, and valid forest notifications (metsateatised) on it, by stand: work type, "
    "area, volume and validity (as get_cadastral_unit). Takes the cadastral number of any "
    "one of its units, or the property number (kinnistu number); give one and '' for the "
    "other. Use it when the user wants the whole property, gives a property number, or "
    "chose one of find_properties' matches (pass a cadastral number of that match). A unit "
    "without a property is returned as a property of one unit."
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
    return "Otsin kinnistu katastriüksusi…"


async def run(tool_input: dict, deps: ToolDeps) -> ToolOutput:
    ref = property_ref(tool_input)
    if isinstance(ref, ToolOutput):
        return ref
    return await get_property(ref, deps)


async def get_property(ref: PropertyRef, deps: ToolDeps) -> ToolOutput:
    try:
        prop = await ref.load(deps)
    except WfsError:
        return ToolOutput(
            is_error=True,
            model_result={
                "error": "service_unavailable",
                "message": "The cadastre service did not respond. Try again later.",
                "source": SOURCE,
            },
        )

    fetched_at = utc_timestamp(prop.fetched_at)
    if not prop.units:
        return ToolOutput(
            model_result={
                "found": False,
                **ref.not_found(),
                "source": SOURCE,
                "fetched_at": fetched_at,
            }
        )

    rows = [f.get("properties") or {} for f in prop.units]
    limit = max(deps.settings.max_units_in_result, 0)
    changes = [d for r in rows if (d := to_date(r.get("muudet")))]
    last_changed = max(changes) if changes else None
    model_result = {
        "found": True,
        "property_id": prop.property_id,
        "names": distinct(r.get("l_aadress") for r in rows),
        "county": " / ".join(distinct(r.get("mk_nimi") for r in rows)) or None,
        "municipalities": distinct(r.get("ov_nimi") for r in rows),
        "settlements": sorted(distinct(r.get("ay_nimi") for r in rows)),
        "unit_count": len(rows),
        "area_ha": sum_m2_to_ha(r.get("pindala") for r in rows),
        "land_cover_ha": {
            key: sum_m2_to_ha(r.get(field) for r in rows)
            for field, key in LAND_COVER_FIELDS.items()
        },
        "ownership": distinct(r.get("omvorm") for r in rows),
        "units": [
            {
                "cadastral_id": r.get("tunnus"),
                "settlement": r.get("ay_nimi"),
                "area_ha": m2_to_ha(r.get("pindala")),
                "forest_ha": m2_to_ha(r.get("mets")),
                "land_use_purposes": purposes(r),
            }
            for r in rows[:limit]
        ],
        "units_truncated": len(rows) > limit,
        "protection": None,
        "notifications": None,
        "last_changed": last_changed,
        "source": SOURCE,
        "fetched_at": fetched_at,
    }
    boundary = property_boundary(prop)
    protected = notified = False
    if len(rows) > deps.settings.max_property_units:
        model_result["protection"] = {"skipped": "too_many_units"}
        model_result["notifications"] = {"skipped": "too_many_units"}
    else:
        # None when the union failed: no land to measure against. The units' own outlines
        # tell which unit a notification lies on.
        (
            (model_result["protection"], protected),
            (model_result["notifications"], notified),
        ) = await asyncio.gather(
            protection.for_tool(boundary, deps),
            notifications.for_tool(boundary, prop.units, deps),
        )
    changed = estonian_date(last_changed)
    citation = Citation(SOURCE, f"muudetud {changed}" if changed else None)
    return ToolOutput(
        model_result=model_result,
        map=property_map(prop, boundary),
        citations=notifications.citations(citation, notified, protected),
    )


tool = Tool(
    name=NAME,
    description=DESCRIPTION,
    input_schema=INPUT_SCHEMA,
    status_message=status_message,
    run=run,
)
