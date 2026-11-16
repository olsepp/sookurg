"""Cadastral units and the properties they belong to: what the cadastre tools share.

Field names and units: docs/data-notes.md §1. A property (``kinnistu``) is one or more
cadastral units; a unit whose ``kinnistu`` is null is a property of its own (§1.2).
"""

from collections.abc import Iterable

from app.tools.validation import normalize_id, normalize_property_id

LAYER = "kataster:ky_kehtiv"
SOURCE = "Maa- ja Ruumiamet, katastriregister"
# The cadastre's geometry field: naming it in propertyName brings the outlines along.
GEOMETRY_FIELD = "geom"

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


def m2_to_ha(value: object) -> float | None:
    """m² -> ha, 2 decimals. None (= none of this land) stays None, never 0."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return round(value / 10_000, 2)


def sum_m2_to_ha(values: Iterable[object]) -> float | None:
    """The sum of m² values in ha, 2 decimals; None when none of them is a number."""
    numbers = [v for v in values if isinstance(v, int | float) and not isinstance(v, bool)]
    return m2_to_ha(sum(numbers)) if numbers else None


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


def distinct(values: Iterable[object]) -> list[str]:
    """The non-empty strings among ``values``, each once, in order."""
    return list(dict.fromkeys(v for v in values if isinstance(v, str) and v))


def unit_id(props: dict) -> str | None:
    """A unit's validated cadastral number (it may go into a filter), or None."""
    return normalize_id(props.get("tunnus"))


def property_key(props: dict) -> tuple[str | None, str]:
    """What groups a unit into a property: ``(property_id, "")`` for a unit of a property,
    ``(None, cadastral_id)`` for a unit without one (a property of its own). A malformed
    ``kinnistu`` counts as none: it could not go into a filter."""
    property_id = normalize_property_id(props.get("kinnistu"))
    return (property_id, "") if property_id else (None, props.get("tunnus") or "")


def by_cadastral_id(rows: Iterable[dict]) -> list[dict]:
    """Rows sorted by cadastral number, smallest first."""
    return sorted(rows, key=lambda r: r.get("tunnus") or "")
