"""get_cadastral_unit: look up one cadastral unit in the Maa- ja Ruumiamet cadastre.

Field names and units: docs/data-notes.md §1. The taxable value (maks_hind), admin IDs and
the geometry never go into the model result.
"""

import re

from app.tools.base import Tool, ToolDeps, ToolOutput, utc_timestamp
from app.wfs.client import WfsError

NAME = "get_cadastral_unit"
LAYER = "kataster:ky_kehtiv"
SOURCE = "Maa- ja Ruumiamet, katastriregister"

# ASCII digits only: \d alone would also accept other Unicode digits.
CADASTRAL_ID = re.compile(r"^\d{5}:\d{3}:\d{4}$", re.ASCII)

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


def normalize_id(value: object) -> str | None:
    """The validated cadastral number, or None. Only surrounding spaces are forgiven."""
    if not isinstance(value, str):
        return None
    value = value.strip()
    return value if CADASTRAL_ID.fullmatch(value) else None


def status_message(tool_input: dict) -> str:
    cadastral_id = normalize_id(tool_input.get("cadastral_id"))
    return f"Otsin katastriüksust {cadastral_id}…" if cadastral_id else "Otsin katastriüksust…"


async def run(tool_input: dict, deps: ToolDeps) -> ToolOutput:
    raw = tool_input.get("cadastral_id")
    cadastral_id = normalize_id(raw)
    if cadastral_id is None:
        shown = raw if isinstance(raw, str) else repr(raw)
        return ToolOutput(
            is_error=True,
            model_result={
                "error": "invalid_cadastral_id",
                "message": (
                    "Cadastral number must have the format NNNNN:NNN:NNNN, e.g. "
                    f"21401:001:0123. Got: '{shown[:60]}'."
                ),
            },
        )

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
    return ToolOutput(
        model_result=summarize(feature.get("properties") or {}, cadastral_id, fetched_at),
        geometry=feature.get("geometry"),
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


def m2_to_ha(value: object) -> float | None:
    """m² -> ha, 2 decimals. None (= none of this land) stays None, never 0."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return round(value / 10_000, 2)


def to_date(value: object) -> str | None:
    """``2019-04-16Z`` or ``2024-04-15T11:34:45.031Z`` -> ``2019-04-16``."""
    if not isinstance(value, str):
        return None
    match = re.match(r"\d{4}-\d{2}-\d{2}", value, re.ASCII)
    return match.group(0) if match else None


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


tool = Tool(
    name=NAME,
    description=DESCRIPTION,
    input_schema=INPUT_SCHEMA,
    status_message=status_message,
    run=run,
)
