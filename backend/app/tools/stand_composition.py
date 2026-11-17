"""get_stand_composition: species composition of one forest stand, by storey.

The stand is named as list_forest_stands shows it (``SJ286-14`` or ``14``); internal stand
IDs never reach the model. Data: docs/data-notes.md §3. Values are passed through as the
register has them, even when they disagree with the stand (e.g. ages). The stand's polygon
goes to the map (``ToolOutput.map``) so it can be highlighted.
"""

import asyncio
import math
import re
from collections import defaultdict
from dataclasses import replace

from app.tools.base import (
    Citation,
    Tool,
    ToolDeps,
    ToolOutput,
    estonian_date,
    feature_collection,
    round_ha,
    to_date,
    unit_map,
    utc_timestamp,
)
from app.tools.forest_stands import SOURCE, map_properties, service_unavailable, stand_name
from app.tools.units import unit_outline
from app.tools.validation import invalid_cadastral_id, normalize_id, shown
from app.wfs.client import WfsError

NAME = "get_stand_composition"
STAND_LAYER = "metsaregister:eraldis"
ELEMENT_LAYER = "metsaregister:eraldis_element"
# ``shape`` is the forest register's geometry field (the cadastre's is ``geom``): naming it in
# propertyName makes the stand come back with its polygon, for the map.
GEOMETRY_FIELD = "shape"
STAND_FIELDS = (
    "id",
    "kvartali_nr",
    "eraldise_nr",
    "pindala",
    "keskm_vanus",
    "invent_kp",
    "peapuuliik_kood",
    GEOMETRY_FIELD,
)

# Quarter names seen in the register: SJ286, T12, T208 (checked 2026-11-13 on 25k stands).
STAND = re.compile(r"^(?:([A-Z]{1,4}\d{1,5})-)?(\d{1,5})$", re.ASCII)
# "-" is a stand not divided into storeys (e.g. a young stand); it is the stand itself, so it
# comes first, before single trees (Y) left from the previous stand.
STOREY_ORDER = ("-", "1", "2", "J", "Y", "A")

DESCRIPTION = (
    "Returns the species composition of one forest stand by storey (species, share, age, "
    "height, diameter, volume where public) from the Estonian forest register. Identify the "
    "stand by the cadastral number and its stand name as shown by list_forest_stands "
    '(e.g. "SJ286-14" or "14"). Null values are not in the public data.'
)

INPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "cadastral_id": {
            "type": "string",
            "description": "Cadastral number in the format NNNNN:NNN:NNNN, e.g. 21401:001:0123.",
        },
        "stand": {
            "type": "string",
            "description": (
                'Stand name: "<quarter>-<number>" (e.g. "SJ286-14") or just the stand number '
                '(e.g. "14") for stands without a quarter.'
            ),
        },
    },
    "required": ["cadastral_id", "stand"],
    "additionalProperties": False,
}


def parse_stand(value: object) -> tuple[str | None, int] | None:
    """``"SJ286-14"`` -> ``("SJ286", 14)``, ``"14"`` -> ``(None, 14)``; None if invalid.

    Surrounding spaces are trimmed and the quarter is upper-cased (``sj286-14`` is fine).
    """
    if not isinstance(value, str):
        return None
    match = STAND.fullmatch(value.strip().upper())
    if match is None:
        return None
    return match.group(1), int(match.group(2))


def status_message(tool_input: dict) -> str:
    cadastral_id = normalize_id(tool_input.get("cadastral_id"))
    parsed = parse_stand(tool_input.get("stand"))
    if cadastral_id and parsed:
        return f"Otsin eraldise {stand_name(*parsed)} koosseisu…"
    return "Otsin eraldise koosseisu…"


def invalid_stand(raw: object) -> ToolOutput:
    return ToolOutput(
        is_error=True,
        model_result={
            "error": "invalid_stand",
            "message": (
                'Stand must be "<quarter>-<number>" (e.g. "SJ286-14") or a stand number '
                f"(e.g. \"14\"). Got: '{shown(raw)}'."
            ),
        },
    )


async def run(tool_input: dict, deps: ToolDeps) -> ToolOutput:
    raw_id = tool_input.get("cadastral_id")
    cadastral_id = normalize_id(raw_id)
    if cadastral_id is None:
        return invalid_cadastral_id(raw_id)
    raw_stand = tool_input.get("stand")
    parsed = parse_stand(raw_stand)
    if parsed is None:
        return invalid_stand(raw_stand)
    output = await look_up(cadastral_id, *parsed, deps)
    if not output.map:
        return output
    # Never a stand without its unit: the highlight carries the unit's outline.
    outline = await unit_outline(cadastral_id, deps)
    if outline is None:
        return replace(output, map=())
    return replace(output, map=tuple(replace(u, outline=outline) for u in output.map))


async def look_up(
    cadastral_id: str, quarter: str | None, number: int, deps: ToolDeps
) -> ToolOutput:
    """The tool's work for a validated cadastral number and stand name: the composition for
    the model and the stand's polygon for the map (without its unit's outline)."""
    requested = stand_name(quarter, number)

    # Only validated values: digits and colons, an int, and [A-Z0-9] for the quarter.
    cql_filter = f"katastri_nr='{cadastral_id}' AND eraldise_nr={number}"
    if quarter:
        cql_filter += f" AND kvartali_nr='{quarter}'"

    url = deps.settings.forest_wfs_url
    try:
        _, found = await asyncio.gather(
            deps.codes.ensure_loaded(deps.wfs, url),
            deps.wfs.get_features(url, STAND_LAYER, cql_filter, property_names=STAND_FIELDS),
        )
    except WfsError:
        return service_unavailable()

    stands = [f.get("properties") or {} for f in found.features]
    base = {"cadastral_id": cadastral_id, "stand": requested}
    if not stands:
        return ToolOutput(
            model_result={
                "found": False,
                **base,
                "message": "No stand with this name on this cadastral unit.",
                "source": SOURCE,
                "fetched_at": utc_timestamp(found.fetched_at),
            }
        )
    if len(stands) > 1:
        return ToolOutput(
            model_result={
                "error": "ambiguous_stand",
                **base,
                "message": (
                    "More than one stand matches this name. Ask the user which one they mean."
                ),
                "candidates": [
                    {
                        "stand": stand_name(s.get("kvartali_nr"), s.get("eraldise_nr")),
                        "area_ha": round_ha(s.get("pindala")),
                        "inventory_date": to_date(s.get("invent_kp")),
                    }
                    for s in stands
                ],
                "source": SOURCE,
                "fetched_at": utc_timestamp(found.fetched_at),
            }
        )

    stand = stands[0]
    stand_id = stand.get("id")
    if isinstance(stand_id, bool) or not isinstance(stand_id, int):
        raise ValueError(f"stand without an integer id: {stand_id!r}")
    try:
        elements = await deps.wfs.get_features(url, ELEMENT_LAYER, f"eraldis_id={stand_id}")
    except WfsError:
        return service_unavailable()

    rows = [f.get("properties") or {} for f in elements.features]
    result = {
        "found": True,
        "cadastral_id": cadastral_id,
        "stand": stand_name(stand.get("kvartali_nr"), stand.get("eraldise_nr")),
        "area_ha": round_ha(stand.get("pindala")),
        "mean_age": stand.get("keskm_vanus"),
        "inventory_date": to_date(stand.get("invent_kp")),
        "storeys": storeys(rows, deps),
    }
    if not rows:
        result["message"] = "The register has no composition rows for this stand."
    result["source"] = SOURCE
    # The older of the two requests: the data is at least as fresh as this.
    result["fetched_at"] = utc_timestamp(min(found.fetched_at, elements.fetched_at))

    name = result["stand"]
    polygon = feature_collection([(found.features[0].get("geometry"), map_properties(stand, deps))])
    inventory = estonian_date(result["inventory_date"])
    return ToolOutput(
        model_result=result,
        map=(unit_map("stand", cadastral_id, polygon, highlight=name),) if polygon else (),
        citations=(Citation(SOURCE, f"inventeeritud {inventory}" if inventory else None),),
    )


def storeys(rows: list[dict], deps: ToolDeps) -> list[dict]:
    """Rows grouped by storey, in register storey order; species by share, largest first."""
    groups: dict[object, list[dict]] = defaultdict(list)
    for row in rows:
        groups[row.get("rinne_kood")].append(row)

    def storey_rank(code: object) -> int:
        return STOREY_ORDER.index(code) if code in STOREY_ORDER else len(STOREY_ORDER)

    result = []
    for code in sorted(groups, key=storey_rank):  # stable: unknown storeys keep their order
        members = sorted(groups[code], key=lambda r: -share_or_zero(r.get("osakaal")))
        result.append(
            {
                "storey": deps.codes.name("storeys", code),
                "composition": composition(
                    [(r.get("puuliik_kood"), r.get("osakaal")) for r in members]
                ),
                "species": [
                    {
                        "species": deps.codes.name("species", r.get("puuliik_kood")),
                        "share_pct": r.get("osakaal"),
                        "age": r.get("vanus"),
                        "height_m": r.get("korgus"),
                        "diameter_cm": r.get("diameeter"),
                        "basal_area_m2_ha": r.get("rinnaspindala"),
                        "growing_stock_m3_ha": r.get("tagavara"),
                        "dominant": r.get("enamus"),
                    }
                    for r in members
                ],
            }
        )
    return result


def share_or_zero(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return 0
    return value


def composition(rows: list[tuple[object, object]]) -> str | None:
    """The storey's composition formula in tenths, e.g. ``7MA3KU+KS``.

    ``rows`` are ``(species code, share %)``. Rows of the same species (e.g. two generations
    of pine) are added together, so each code appears once. None if any share or code is
    missing, or the shares don't add up to 100.
    """
    shares: dict[str, float] = {}
    for code, share in rows:
        if not isinstance(code, str) or not code:
            return None
        if isinstance(share, bool) or not isinstance(share, int | float) or share < 0:
            return None
        shares[code] = shares.get(code, 0) + share
    if not shares or not math.isclose(sum(shares.values()), 100):
        return None

    # Largest share first; ties keep the register order (sorted() is stable).
    ordered = sorted(shares.items(), key=lambda item: -item[1])
    tenths = [math.floor(share / 10 + 0.5) for _, share in ordered]  # round half up
    tenths[0] += 10 - sum(tenths)  # the difference goes to the largest share
    if tenths[0] < 1:
        return None

    main = "".join(f"{t}{code}" for (code, _), t in zip(ordered, tenths, strict=True) if t >= 1)
    minor = "".join(
        f"+{code}" for (code, share), t in zip(ordered, tenths, strict=True) if t < 1 and share > 0
    )
    return main + minor


tool = Tool(
    name=NAME,
    description=DESCRIPTION,
    input_schema=INPUT_SCHEMA,
    status_message=status_message,
    run=run,
)
