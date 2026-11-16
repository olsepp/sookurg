"""get_cadastral_unit: look up one cadastral unit in the Maa- ja Ruumiamet cadastre.

Field names and units: docs/data-notes.md §1. The taxable value (maks_hind), admin IDs and
the geometry never go into the model result; the boundary goes to the map (``ToolOutput.map``).
"""

from app.tools.base import (
    Citation,
    Tool,
    ToolDeps,
    ToolOutput,
    estonian_date,
    feature_collection,
    to_date,
    unit_map,
    utc_timestamp,
)
from app.tools.units import LAND_COVER_FIELDS, SOURCE, m2_to_ha, purposes
from app.tools.validation import invalid_cadastral_id, normalize_id
from app.wfs.client import WfsError

NAME = "get_cadastral_unit"
LAYER = "kataster:ky_kehtiv"

DESCRIPTION = (
    "Looks up an Estonian cadastral unit (katastriüksus) by its cadastral number in the "
    "national cadastre (Maa- ja Ruumiamet). Returns location, total area, land-use purposes, "
    "land-cover areas including forest land, and ownership form. Use it whenever the user "
    "mentions a cadastral number or asks about a specific parcel."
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

    # Safe to quote: the value matched the strict pattern above (digits and colons only).
    cql_filter = f"tunnus='{cadastral_id}'"
    try:
        result = await deps.wfs.get_features(deps.settings.cadastre_wfs_url, LAYER, cql_filter)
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
    boundary = feature_collection([(feature.get("geometry"), {"cadastral_id": cadastral_id})])
    model_result = summarize(feature.get("properties") or {}, cadastral_id, fetched_at)
    changed = estonian_date(model_result["last_changed"])
    return ToolOutput(
        model_result=model_result,
        map=(unit_map("parcel", cadastral_id, boundary),) if boundary else (),
        citation=Citation(SOURCE, f"muudetud {changed}" if changed else None),
    )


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
