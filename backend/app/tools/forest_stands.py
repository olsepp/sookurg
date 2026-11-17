"""list_forest_stands: the forest stands (eraldised) of a cadastral unit, from the forest register.

Field names and units: docs/data-notes.md §2. Codes are turned into names with the code lists
(§4). Missing values stay null, never 0. Geometry goes to ``ToolOutput.map`` only.
"""

import asyncio
from collections import Counter, defaultdict
from dataclasses import replace
from datetime import UTC, date, datetime

from app.tools.base import (
    Citation,
    Tool,
    ToolDeps,
    ToolOutput,
    feature_collection,
    round_ha,
    to_date,
    unit_map,
    utc_timestamp,
)
from app.tools.units import unit_outline
from app.tools.validation import invalid_cadastral_id, normalize_id
from app.wfs.client import WfsError

NAME = "list_forest_stands"
LAYER = "metsaregister:eraldis"
SOURCE = "Keskkonnaagentuur, metsaregister"
NO_QUARTER = (None, "", "-")  # private stands have no quarter: null or "-"

DESCRIPTION = (
    "Lists the forest stands (eraldised) recorded in the Estonian forest register "
    "(Keskkonnaagentuur) for a cadastral unit, with area, main species, site type, age, height "
    "and inventory date, plus totals by main species. Use it when the user asks about the "
    "forest, stands or tree species on a specific parcel. Null values are not in the public data."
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

NO_STANDS_MESSAGE = "The forest register has no forest stands for this cadastral unit."
SERVICE_DOWN_MESSAGE = "The forest register service did not respond. Try again later."


def today_utc() -> date:
    """Today's date in UTC. A function so tests can fix it."""
    return datetime.now(UTC).date()


def stand_name(quarter: object, number: object) -> str:
    """``SJ286-14``, or just ``14`` for a stand without a quarter."""
    if quarter in NO_QUARTER:
        return str(number)
    return f"{quarter}-{number}"


def map_properties(row: dict, deps: ToolDeps) -> dict:
    """A stand's properties on the map: name, main species (code and name) and area.

    For the species colours, the legend and the popup; never sent to the model.
    """
    code = row.get("peapuuliik_kood")
    return {
        "stand": stand_name(row.get("kvartali_nr"), row.get("eraldise_nr")),
        "main_species_code": code if isinstance(code, str) and code else None,
        "main_species": deps.codes.name("species", code) if code else None,
        "area_ha": round_ha(row.get("pindala")),
    }


def stand_polygons(features: list[dict], deps: ToolDeps, *, per_unit: bool = False) -> dict | None:
    """The stands for the map; with ``per_unit``, each with its unit's ``cadastral_id``."""
    polygons = []
    for feature in features:
        row = feature.get("properties") or {}
        properties = map_properties(row, deps)
        if per_unit:
            properties["cadastral_id"] = row.get("katastri_nr")
        polygons.append((feature.get("geometry"), properties))
    return feature_collection(polygons)


def inventory_citation(first_year: str | None, last_year: str | None) -> Citation:
    """``inventeeritud 2012–2022``, or one year when they are equal."""
    if not first_year or not last_year:
        return Citation(SOURCE)
    years = first_year if first_year == last_year else f"{first_year}–{last_year}"
    return Citation(SOURCE, f"inventeeritud {years}")


def service_unavailable() -> ToolOutput:
    return ToolOutput(
        is_error=True,
        model_result={
            "error": "service_unavailable",
            "message": SERVICE_DOWN_MESSAGE,
            "source": SOURCE,
        },
    )


def ten_years_before(day: date) -> date:
    try:
        return day.replace(year=day.year - 10)
    except ValueError:  # 29 February
        return day.replace(year=day.year - 10, day=28)


def status_message(tool_input: dict) -> str:
    cadastral_id = normalize_id(tool_input.get("cadastral_id"))
    if cadastral_id:
        return f"Otsin metsaeraldisi katastriüksusel {cadastral_id}…"
    return "Otsin metsaeraldisi…"


async def run(tool_input: dict, deps: ToolDeps) -> ToolOutput:
    raw = tool_input.get("cadastral_id")
    cadastral_id = normalize_id(raw)
    if cadastral_id is None:
        return invalid_cadastral_id(raw)
    output = await unit_stands(cadastral_id, deps)
    if not output.map:
        return output
    # Stands are never shown without their unit. Fetched after the stands: when the bot
    # looks up the unit at the same time, its outline is in the cache by now.
    outline = await unit_outline(cadastral_id, deps)
    units = (unit_map("parcel", cadastral_id, outline),) if outline else ()
    return replace(output, map=(*units, *output.map) if units else ())


async def unit_stands(cadastral_id: str, deps: ToolDeps) -> ToolOutput:
    """The tool's work for a validated cadastral number: the model result and the stands
    for the map."""
    url = deps.settings.forest_wfs_url
    # Safe to quote: the value matched the strict pattern (digits and colons only).
    cql_filter = f"katastri_nr='{cadastral_id}'"
    try:
        _, result = await asyncio.gather(
            deps.codes.ensure_loaded(deps.wfs, url),
            deps.wfs.get_features(url, LAYER, cql_filter),
        )
    except WfsError:
        return service_unavailable()

    fetched_at = utc_timestamp(result.fetched_at)
    features = result.features
    if not features:
        return ToolOutput(
            model_result={
                "cadastral_id": cadastral_id,
                "stand_count": 0,
                "message": NO_STANDS_MESSAGE,
                "source": SOURCE,
                "fetched_at": fetched_at,
            }
        )

    rows = [f.get("properties") or {} for f in features]
    model_result = summarize(rows, cadastral_id, deps, fetched_at)
    polygons = stand_polygons(features, deps)
    oldest, newest = model_result["oldest_inventory"], model_result["newest_inventory"]
    return ToolOutput(
        model_result=model_result,
        map=(unit_map("stands", cadastral_id, polygons),) if polygons else (),
        citations=(inventory_citation(oldest and oldest[:4], newest and newest[:4]),),
    )


def summarize(rows: list[dict], cadastral_id: str, deps: ToolDeps, fetched_at: str) -> dict:
    return {
        "cadastral_id": cadastral_id,
        **summary(rows, deps),
        "source": SOURCE,
        "fetched_at": fetched_at,
    }


def summary(rows: list[dict], deps: ToolDeps, *, per_unit: bool = False) -> dict:
    """What a stands result has whether it covers one unit or several: the stands (largest
    first, at most MAX_STANDS_IN_RESULT), totals by main species and the inventory dates.

    With ``per_unit``, every stand starts with its ``cadastral_id``, and only stands with the
    same name in the same unit are duplicates: the same name in two units is normal.
    """
    today = today_utc()
    stands = [stand(row, deps, today) for row in rows]
    units = [row.get("katastri_nr") if per_unit else None for row in rows]
    if per_unit:
        stands = [{"cadastral_id": u, **s} for u, s in zip(units, stands, strict=True)]

    names = Counter((u, s["stand"]) for u, s in zip(units, stands, strict=True))
    for u, s in zip(units, stands, strict=True):
        if names[(u, s["stand"])] > 1:
            s["duplicate_name"] = True

    # Sums from unrounded values, rounded at the end.
    total = 0.0
    by_species: dict[str, float] = defaultdict(float)
    for row, s in zip(rows, stands, strict=True):
        area = row.get("pindala")
        if isinstance(area, int | float) and not isinstance(area, bool):
            total += area
            by_species[s["main_species"] or "unknown"] += area
    area_by_species = {
        species: round(area, 2)
        for species, area in sorted(by_species.items(), key=lambda item: -item[1])
    }

    dates = [s["inventory_date"] for s in stands if s["inventory_date"]]
    # Largest first; sorted() is stable, so equal areas keep the register order.
    ordered = sorted(stands, key=lambda s: -(s["area_ha"] or 0))
    limit = max(deps.settings.max_stands_in_result, 0)
    shown = ordered[:limit]

    return {
        "stand_count": len(stands),
        "total_area_ha": round(total, 2),
        "area_by_main_species_ha": area_by_species,
        "oldest_inventory": min(dates) if dates else None,
        "newest_inventory": max(dates) if dates else None,
        "stands": shown,
        "stands_shown": len(shown),
        "truncated": len(shown) < len(stands),
    }


def stand(row: dict, deps: ToolDeps, today: date) -> dict:
    """One stand for the model (allow-list only)."""
    codes = deps.codes
    inventory_date = to_date(row.get("invent_kp"))
    older = None
    if inventory_date:
        older = date.fromisoformat(inventory_date) < ten_years_before(today)
    return {
        "stand": stand_name(row.get("kvartali_nr"), row.get("eraldise_nr")),
        "area_ha": round_ha(row.get("pindala")),
        "main_species": codes.name("species", row.get("peapuuliik_kood")),
        "site_type": codes.name("site_types", row.get("kasvukoht_kood")),
        "site_class": row.get("boniteedi_kood"),
        "development_class": codes.development_class(row.get("arengukl_kood")),
        "mean_age": row.get("keskm_vanus"),
        "height_m": row.get("korgus"),
        "stocking_pct": storeys(row.get("taius_1"), row.get("taius_2")),
        "growing_stock_m3_ha": storeys(row.get("tagavara_1_ha"), row.get("tagavara_2_ha")),
        "ownership": codes.name("ownership", row.get("omandivorm_kood")),
        "inventory_date": inventory_date,
        "inventory_older_than_10_years": older,
    }


def storeys(first: object, second: object) -> dict | None:
    """``{storey_1, storey_2}``, or None when neither storey has a value."""
    if first is None and second is None:
        return None
    return {"storey_1": first, "storey_2": second}


tool = Tool(
    name=NAME,
    description=DESCRIPTION,
    input_schema=INPUT_SCHEMA,
    status_message=status_message,
    run=run,
)
