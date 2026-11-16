"""CQL for finding cadastral units by name (spec 07 §5.2). Pure functions, no I/O.

Every value that goes in here must have passed ``validation.normalize_place_name`` (names and
places) or the cadastral-number / property-number patterns: that allow-list is what makes the
plain quoting below safe. The cadastre's ``ILIKE`` fails on Estonian letters, so case
variants are sent with ``IN`` instead (docs/data-notes.md §1.1).
"""

import re

PLACE_FIELDS = ("ov_nimi", "ay_nimi", "mk_nimi")  # municipality, settlement, county
PART_START = re.compile(r"(^|[ -])(\w)")


def upper_first(text: str) -> str:
    return text[:1].upper() + text[1:]


def upper_parts(text: str) -> str:
    """Every part split on spaces and hyphens with its first letter upper case."""
    return PART_START.sub(lambda m: m[1] + m[2].upper(), text)


def _unique(values: list[str]) -> list[str]:
    return list(dict.fromkeys(values))


def name_variants(name: str) -> list[str]:
    """The case variants of a name, as given first: "metsa-jüri" -> "metsa-jüri",
    "Metsa-jüri", "Metsa-Jüri". The same again from the lower-cased name, so "KÕNNU" also
    finds "Kõnnu"."""
    variants = []
    for base in (name, name.lower()):
        variants += [base, upper_first(base), upper_parts(base)]
    return _unique(variants)


def place_variants(place: str) -> list[str]:
    """Place names are stored capitalised ("Tõrva vald", "Lääne-Harju vald"), so only the
    capitalised variants: "lääne-harju" -> "Lääne-harju", "Lääne-Harju"."""
    variants = []
    for base in (place, place.lower()):
        variants += [upper_first(base), upper_parts(base)]
    return _unique(variants)


def quoted(values: list[str] | tuple[str, ...]) -> str:
    return ",".join(f"'{v}'" for v in values)


def place_clause(place: str) -> str:
    """``(ov_nimi LIKE 'Tõrva%' OR ay_nimi LIKE 'Tõrva%' OR mk_nimi LIKE 'Tõrva%')``."""
    terms = [f"{field} LIKE '{v}%'" for v in place_variants(place) for field in PLACE_FIELDS]
    return f"({' OR '.join(terms)})"


def search_filter(name: str, place: str, *, prefix: bool = False) -> str:
    """Step 1: units with this name (or, with ``prefix``, a name starting with it), in a
    municipality, settlement or county starting with ``place`` ("" = anywhere)."""
    variants = name_variants(name)
    if prefix:
        clause = f"({' OR '.join(f"l_aadress LIKE '{v}%'" for v in variants)})"
    else:
        clause = f"l_aadress IN ({quoted(variants)})"
    return f"{clause} AND {place_clause(place)}" if place else clause


def units_filter(property_ids: list[str], cadastral_ids: list[str]) -> str:
    """Step 2: every unit of these properties, plus these units that have no property."""
    parts = []
    if property_ids:
        parts.append(f"kinnistu IN ({quoted(property_ids)})")
    if cadastral_ids:
        parts.append(f"tunnus IN ({quoted(cadastral_ids)})")
    if not parts:
        raise ValueError("units_filter needs at least one property or unit")
    return " OR ".join(parts)
