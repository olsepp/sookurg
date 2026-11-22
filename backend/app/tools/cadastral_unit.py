"""get_cadastral_unit: look up one cadastral unit in the Maa- ja Ruumiamet cadastre.

Field names and units: docs/data-notes.md §1. The taxable value (maks_hind), admin IDs and
the geometry never go into the model result; the boundary goes to the map (``ToolOutput.map``).
The nature protection on and near the unit comes from EELIS (spec 08 §6.1, ``protection``),
the valid forest notifications on it from the forest register (spec 13 §6.1, ``notifications``).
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
    unit_map,
    utc_timestamp,
)
from app.tools.units import (
    LAND_COVER_FIELDS,
    SOURCE,
    fetch_property_units,
    fetch_unit,
    m2_to_ha,
    outline_of,
    purposes,
    unit_property_id,
)
from app.tools.validation import invalid_cadastral_id, normalize_id
from app.wfs.client import WfsError

NAME = "get_cadastral_unit"
RESULT_KEYS = (
    "found",
    "cadastral_id",
    "county",
    "municipality",
    "settlement",
    "address",
    "area_ha",
    "land_use_purposes",
    "land_cover_ha",
    "ownership",
    "property_id",  # the property (kinnistu) this unit belongs to, or None
    "property_unit_count",  # how many units that property has
    "protection",  # nature protection within the radius (spec 08 §5.4), or None
    "notifications",  # valid forest notifications on the unit (spec 13 §5.3), or None
    "note",
    "registered",
    "last_changed",
    "source",
    "fetched_at",
)

DESCRIPTION = (
    "Looks up an Estonian cadastral unit (katastriüksus) by its cadastral number in the "
    "national cadastre (Maa- ja Ruumiamet). Returns location, total area, land-use purposes, "
    "land-cover areas including forest land, ownership form, and nature protection on and "
    "within 500 m of the unit (EELIS: protected areas and their zones, conservation areas, "
    "Natura 2000 sites, key habitats, protected objects), and valid forest notifications "
    "(metsateatised) on it, by stand: work type, area, volume and validity. Use it whenever "
    "the user mentions a cadastral number or asks about a specific parcel."
)

INPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "cadastral_id": {
            "type": "string",
            "description": "Cadastral number in the format NNNNN:NNN:NNNN, e.g. 21401:001:0123.",
        }
    },
    "required": ["cadastral_id"],
    "additionalProperties": False,
}


def status_message(tool_input: dict) -> str:
    cadastral_id = normalize_id(tool_input.get("cadastral_id"))
    return f"Otsin katastriüksust {cadastral_id}…" if cadastral_id else "Otsin katastriüksust…"


async def run(tool_input: dict, deps: ToolDeps) -> ToolOutput:
    raw = tool_input.get("cadastral_id")
    cadastral_id = normalize_id(raw)
    if cadastral_id is None:
        return invalid_cadastral_id(raw)

    try:
        result = await fetch_unit(cadastral_id, deps)
    except WfsError:
        return ToolOutput(
            is_error=True,
            model_result={
                "error": "service_unavailable",
                "message": "The cadastre service did not respond. Try again later.",
                "source": SOURCE,
            },
        )

    fetched_at = utc_timestamp(result.fetched_at)
    if not result.features:
        return ToolOutput(
            model_result={
                "found": False,
                "cadastral_id": cadastral_id,
                "message": "No valid cadastral unit with this number in the cadastre.",
                "source": SOURCE,
                "fetched_at": fetched_at,
            }
        )

    feature = result.features[0]
    boundary = outline_of(feature, cadastral_id)
    props = feature.get("properties") or {}
    property_id = unit_property_id(props)
    model_result = summarize(props, cadastral_id, fetched_at)
    model_result["property_id"] = property_id
    # All three are extra and never fail the tool; run them at the same time.
    geometry = feature.get("geometry")
    (
        count,
        (model_result["protection"], protected),
        (model_result["notifications"], notified),
    ) = await asyncio.gather(
        property_unit_count(property_id, deps),
        protection.for_tool(geometry, deps),
        notifications.for_tool(geometry, [feature], deps),
    )
    model_result["property_unit_count"] = count
    # Same key order as before, with the property after the ownership.
    model_result = {k: model_result[k] for k in RESULT_KEYS}
    changed = estonian_date(model_result["last_changed"])
    citation = Citation(SOURCE, f"muudetud {changed}" if changed else None)
    return ToolOutput(
        model_result=model_result,
        map=(unit_map("parcel", cadastral_id, boundary),) if boundary else (),
        citations=notifications.citations(citation, notified, protected),
    )


async def property_unit_count(property_id: str | None, deps: ToolDeps) -> int | None:
    """How many units the property has (without outlines; cached). None when the unit has no
    property or the lookup failed: the count is extra, it never fails the tool."""
    if property_id is None:
        return None
    try:
        result = await fetch_property_units(property_id, deps, ("tunnus",))
    except WfsError:
        return None
    return len(result.features) or None


def summarize(props: dict, cadastral_id: str, fetched_at: str) -> dict:
    """Map the cadastre attributes to the compact result for Claude (allow-list only)."""
    return {
        "found": True,
        "cadastral_id": props.get("tunnus") or cadastral_id,
        "county": props.get("mk_nimi"),
        "municipality": props.get("ov_nimi"),
        "settlement": props.get("ay_nimi"),
        "address": props.get("l_aadress"),
        "area_ha": m2_to_ha(props.get("pindala")),
        "land_use_purposes": purposes(props),
        "land_cover_ha": {key: m2_to_ha(props.get(f)) for f, key in LAND_COVER_FIELDS.items()},
        "ownership": props.get("omvorm"),
        "note": props.get("marked"),
        "registered": to_date(props.get("registr")),
        "last_changed": to_date(props.get("muudet")),
        "source": SOURCE,
        "fetched_at": fetched_at,
    }


tool = Tool(
    name=NAME,
    description=DESCRIPTION,
    input_schema=INPUT_SCHEMA,
    status_message=status_message,
    run=run,
)
