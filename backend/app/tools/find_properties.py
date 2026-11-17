"""find_properties: find properties (kinnistud) by name, optionally narrowed by a place.

Spec 07 §5. Two steps: the units with this name (no geometry, at most SEARCH_FETCH_LIMIT
rows), grouped by property; then, for 1–SEARCH_MAX_PROPERTIES properties, every unit of
those properties with its outline, so counts and areas are complete. Searching in the
cadastre: docs/data-notes.md §1.1.
"""

from collections import Counter

from app.tools.base import (
    Citation,
    MapUpdate,
    Tool,
    ToolDeps,
    ToolOutput,
    feature_collection,
    search_scope,
    utc_timestamp,
)
from app.tools.property_search import search_filter, units_filter
from app.tools.units import (
    GEOMETRY_FIELD,
    LAYER,
    SOURCE,
    by_cadastral_id,
    distinct,
    property_key,
    sum_m2_to_ha,
    unit_id,
)
from app.tools.validation import invalid_name, invalid_place, normalize_place_name
from app.wfs.client import WfsError, WfsResult

NAME = "find_properties"
SEARCH_FIELDS = (
    "tunnus",
    "l_aadress",
    "kinnistu",
    "mk_nimi",
    "ov_nimi",
    "ay_nimi",
    "omvorm",
    "pindala",
    "mets",
    "muudet",
)
MAX_IDS_PER_MATCH = 10
MAX_MUNICIPALITIES = 15

DESCRIPTION = (
    "Finds Estonian properties (kinnistud) by their name, e.g. a farm name like 'Kõnnu', in "
    "the national cadastre (Maa- ja Ruumiamet), optionally narrowed by a place. Matches the "
    "cadastral units' names exactly (any letter case) and groups them by property. Use it "
    "when the user names their land or farm without giving a cadastral number. Returns up "
    "to 8 numbered matches with their cadastral numbers, location, area and forest land; "
    "or too_many (ask for the place); or found: false. With prefix_match: true, the names "
    "only start with the given name."
)

INPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "name": {
            "type": "string",
            "description": "The property's name as the user gave it, e.g. 'Kõnnu'.",
        },
        "place": {
            "type": "string",
            "description": (
                "A municipality, settlement or county in the nominative ('Tõrva', not "
                "'Tõrva vallas'), the most specific one the user gave (a village over a "
                "municipality); '' when the user gave none."
            ),
        },
    },
    "required": ["name", "place"],
    "additionalProperties": False,
}

NOT_FOUND_MESSAGE = (
    "No cadastral unit has this name{where}. Suggest checking the spelling and the place, or "
    "giving the cadastral number."
)
TOO_MANY_MESSAGE = (
    "Too many matches to list. Ask the user for the municipality or village; name the most "
    "common municipalities if they are given."
)


def status_message(tool_input: dict) -> str:
    name = normalize_place_name(tool_input.get("name"))
    if not name:
        return "Otsin kinnistut…"
    place = normalize_place_name(tool_input.get("place"))
    return f"Otsin kinnistut „{name}“ ({place})…" if place else f"Otsin kinnistut „{name}“…"


def service_unavailable() -> ToolOutput:
    return ToolOutput(
        is_error=True,
        model_result={
            "error": "service_unavailable",
            "message": "The cadastre service did not respond. Try again later.",
            "source": SOURCE,
        },
    )


async def run(tool_input: dict, deps: ToolDeps) -> ToolOutput:
    raw_name, raw_place = tool_input.get("name"), tool_input.get("place")
    name = normalize_place_name(raw_name)
    if name is None:
        return invalid_name(raw_name)
    if not isinstance(raw_place, str):
        return invalid_place(raw_place)
    place = ""
    if raw_place.strip():
        place = normalize_place_name(raw_place) or ""
        if not place:
            return invalid_place(raw_place)

    url, limit = deps.settings.cadastre_wfs_url, deps.settings.search_fetch_limit
    try:
        # Safe to quote: name and place passed the allow-list above (see property_search).
        found = await deps.wfs.get_features(
            url, LAYER, search_filter(name, place), SEARCH_FIELDS, count=limit
        )
        prefix = False
        if not found.features and place:
            # Only with a place: a bare prefix would match thousands of roads (§5.3).
            prefix = True
            found = await deps.wfs.get_features(
                url, LAYER, search_filter(name, place, prefix=True), SEARCH_FIELDS, count=limit
            )
    except WfsError:
        return service_unavailable()

    base = {"name": name, "place": place or None}
    rows = [r for f in found.features if unit_id(r := f.get("properties") or {})]
    if not rows:
        where = " in this place" if place else ""
        return ToolOutput(
            model_result={
                "found": False,
                **base,
                "message": NOT_FOUND_MESSAGE.format(where=where),
                "source": SOURCE,
                "fetched_at": utc_timestamp(found.fetched_at),
            }
        )

    matched = number_matched(found)
    groups = group(rows)
    # Not every row read: the matches can't all be known, so it's too many either way.
    all_read = matched <= len(found.features)
    if not all_read or len(groups) > deps.settings.search_max_properties:
        return too_many(base, prefix, matched, groups if all_read else None, found)

    property_ids = sorted(pid for pid, _ in groups if pid)
    loose_units = sorted(unit for pid, unit in groups if not pid)
    try:
        units = await deps.wfs.get_features(
            url,
            LAYER,
            units_filter(property_ids, loose_units),
            (*SEARCH_FIELDS, GEOMETRY_FIELD),
        )
    except WfsError:
        return service_unavailable()

    # Step 2 has every unit with its outline; step 1's rows only stand in for a unit that
    # step 2 missed (changed in between).
    features = {r["tunnus"]: {"properties": r, "geometry": None} for r in rows}
    for feature in units.features:
        props = feature.get("properties") or {}
        if unit_id(props):
            features[props["tunnus"]] = feature
    complete = group([f["properties"] for f in features.values()])
    matches = ordered([complete[key] for key in groups if key in complete])

    model_matches = [summarize(n, unit_rows) for n, unit_rows in enumerate(matches, start=1)]
    updates: tuple[MapUpdate, ...] = ()
    if len(matches) > 1:
        outlines = feature_collection(
            [
                (
                    features[row["tunnus"]].get("geometry"),
                    {
                        "n": match["n"],
                        "name": match["name"],
                        "municipality": match["municipality"],
                        "cadastral_id": row["tunnus"],
                    },
                )
                for match, unit_rows in zip(model_matches, matches, strict=True)
                for row in unit_rows
            ]
        )
        if outlines:
            updates = (MapUpdate("matches", search_scope(name, place), outlines),)

    return ToolOutput(
        model_result={
            "found": True,
            "prefix_match": prefix,
            "match_count": len(matches),
            "matches": model_matches,
            "source": SOURCE,
            "fetched_at": utc_timestamp(min(found.fetched_at, units.fetched_at)),
        },
        map=updates,
        citations=(Citation(SOURCE),),
    )


def number_matched(result: WfsResult) -> int:
    """All matches, also those beyond ``count``; the rows read if the service didn't say."""
    matched = result.data.get("numberMatched")
    if isinstance(matched, int) and not isinstance(matched, bool):
        return matched
    return len(result.features)


def group(rows: list[dict]) -> dict[tuple[str | None, str], list[dict]]:
    """Rows by property (``units.property_key``), each property's units smallest first."""
    groups: dict[tuple[str | None, str], list[dict]] = {}
    for row in rows:
        groups.setdefault(property_key(row), []).append(row)
    return {key: by_cadastral_id(unit_rows) for key, unit_rows in groups.items()}


def ordered(matches: list[list[dict]]) -> list[list[dict]]:
    """By municipality, then settlement, then the smallest cadastral number (§5.4)."""

    def key(unit_rows: list[dict]) -> tuple[str, str, str]:
        municipalities = sorted(distinct(r.get("ov_nimi") for r in unit_rows))
        settlements = sorted(distinct(r.get("ay_nimi") for r in unit_rows))
        return (
            municipalities[0] if municipalities else "",
            settlements[0] if settlements else "",
            unit_rows[0].get("tunnus") or "",
        )

    return sorted(matches, key=key)


def summarize(n: int, unit_rows: list[dict]) -> dict:
    """One match for the model (allow-list only)."""
    ids = [r["tunnus"] for r in unit_rows]
    match = {
        "n": n,
        "property_id": property_key(unit_rows[0])[0],
        "name": " / ".join(distinct(r.get("l_aadress") for r in unit_rows)) or None,
        "county": " / ".join(distinct(r.get("mk_nimi") for r in unit_rows)) or None,
        "municipality": " / ".join(distinct(r.get("ov_nimi") for r in unit_rows)) or None,
        "settlements": sorted(distinct(r.get("ay_nimi") for r in unit_rows)),
        "unit_count": len(unit_rows),
        "cadastral_ids": ids[:MAX_IDS_PER_MATCH],
        "area_ha": sum_m2_to_ha(r.get("pindala") for r in unit_rows),
        "forest_ha": sum_m2_to_ha(r.get("mets") for r in unit_rows),
        "ownership": " / ".join(distinct(r.get("omvorm") for r in unit_rows)) or None,
    }
    if len(ids) > MAX_IDS_PER_MATCH:
        match["cadastral_ids_truncated"] = True
    return match


def too_many(
    base: dict,
    prefix: bool,
    matched: int,
    groups: dict[tuple[str | None, str], list[dict]] | None,
    found: WfsResult,
) -> ToolOutput:
    """No list and no map: the bot asks for the place. ``groups`` is None when not every
    row was read, so the property count and municipalities would be guesses."""
    municipalities = None
    if groups is not None:
        counts = Counter(
            m for rows in groups.values() for m in distinct(r.get("ov_nimi") for r in rows)
        )
        top = sorted(counts.items(), key=lambda item: (-item[1], item[0]))[:MAX_MUNICIPALITIES]
        municipalities = [{"name": m, "property_count": c} for m, c in top]
    return ToolOutput(
        model_result={
            "found": True,
            "too_many": True,
            **base,
            "prefix_match": prefix,
            "unit_count": matched,
            "property_count": len(groups) if groups is not None else None,
            "municipalities": municipalities,
            "message": TOO_MANY_MESSAGE,
            "source": SOURCE,
            "fetched_at": utc_timestamp(found.fetched_at),
        },
        citations=(Citation(SOURCE),),
    )


tool = Tool(
    name=NAME,
    description=DESCRIPTION,
    input_schema=INPUT_SCHEMA,
    status_message=status_message,
    run=run,
)
