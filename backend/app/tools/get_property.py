"""get_property: a whole property (kinnistu), all its cadastral units, from any one of them.

Spec 07 §6.1. The model and the user only handle cadastral numbers; the property number is a
lookup key inside the backend (docs/data-notes.md §1.2). Same allow-list as
get_cadastral_unit: no taxable value, no admin IDs, no geometry in the model result.
"""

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
    SOURCE,
    distinct,
    load_property,
    m2_to_ha,
    property_map,
    purposes,
    sum_m2_to_ha,
)
from app.tools.validation import invalid_cadastral_id, normalize_id
from app.wfs.client import WfsError

NAME = "get_property"

DESCRIPTION = (
    "Returns a whole property (kinnistu) from the Estonian cadastre: every cadastral unit "
    "(katastriüksus) it consists of, with total area, land-cover totals including forest "
    "land, ownership, and a list of the units. Takes the cadastral number of any one of its "
    "units. Use it when the user wants the whole property, or chose one of find_properties' "
    "matches (pass a cadastral number of that match). A unit without a property is returned "
    "as a property of one unit."
)

INPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "cadastral_id": {
            "type": "string",
            "description": (
                "Cadastral number of any unit of the property, format NNNNN:NNN:NNNN, e.g. "
                "20301:002:0962."
            ),
        }
    },
    "required": ["cadastral_id"],
    "additionalProperties": False,
}


def status_message(tool_input: dict) -> str:
    return "Otsin kinnistu katastriüksusi…"


async def run(tool_input: dict, deps: ToolDeps) -> ToolOutput:
    raw = tool_input.get("cadastral_id")
    cadastral_id = normalize_id(raw)
    if cadastral_id is None:
        return invalid_cadastral_id(raw)

    try:
        prop = await load_property(cadastral_id, deps)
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
                "cadastral_id": cadastral_id,
                "message": "No valid cadastral unit with this number in the cadastre.",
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
        "last_changed": last_changed,
        "source": SOURCE,
        "fetched_at": fetched_at,
    }
    changed = estonian_date(last_changed)
    return ToolOutput(
        model_result=model_result,
        map=property_map(prop),
        citation=Citation(SOURCE, f"muudetud {changed}" if changed else None),
    )


tool = Tool(
    name=NAME,
    description=DESCRIPTION,
    input_schema=INPUT_SCHEMA,
    status_message=status_message,
    run=run,
)
