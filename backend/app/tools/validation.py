"""Input checks shared by the tools. Only values that pass these go into a CQL filter."""

import math
import re
import string
import unicodedata

from app.tools.base import ToolOutput

# ASCII digits only: \d alone would also accept other Unicode digits.
CADASTRAL_ID = re.compile(r"^\d{5}:\d{3}:\d{4}$", re.ASCII)
ASCII_DIGITS = frozenset(string.digits)
PROPERTY_ID = re.compile(r"^\d{1,10}$", re.ASCII)


def normalize_id(value: object) -> str | None:
    """The validated cadastral number, or None. Only surrounding spaces are forgiven."""
    if not isinstance(value, str):
        return None
    value = value.strip()
    return value if CADASTRAL_ID.fullmatch(value) else None


def normalize_property_id(value: object) -> str | None:
    """A property number (``kinnistu``) as the cadastre returns it, if it is 1–10 digits.

    The value comes from the service, not the user, but it goes into a CQL filter, so it is
    checked like any other input.
    """
    return value if isinstance(value, str) and PROPERTY_ID.fullmatch(value) else None


# Estonia's box (spec 15 §5.1): a position outside it is refused before any request.
ESTONIA_LON = (21.5, 28.5)
ESTONIA_LAT = (57.3, 59.9)


def normalize_position(lon: object, lat: object) -> tuple[float, float] | None:
    """A position (``lon``, ``lat``, as numbers or the query's strings) inside Estonia's box,
    or None: not a number, not finite, or outside. Only these floats, formatted by the code,
    ever go into a CQL filter."""
    values = []
    for raw in (lon, lat):
        if isinstance(raw, bool):
            return None
        try:
            value = float(raw)  # type: ignore[arg-type]
        except TypeError, ValueError:
            return None
        if not math.isfinite(value):
            return None
        values.append(value)
    x, y = values
    if not (ESTONIA_LON[0] <= x <= ESTONIA_LON[1] and ESTONIA_LAT[0] <= y <= ESTONIA_LAT[1]):
        return None
    return x, y


def shown(value: object, limit: int = 60) -> str:
    """The raw input, shortened, for an error message."""
    text = value if isinstance(value, str) else repr(value)
    return text[:limit]


def invalid_cadastral_id(raw: object) -> ToolOutput:
    return ToolOutput(
        is_error=True,
        model_result={
            "error": "invalid_cadastral_id",
            "message": (
                "Cadastral number must have the format NNNNN:NNN:NNNN, e.g. "
                f"21401:001:0123. Got: '{shown(raw)}'."
            ),
        },
    )


PLACE_NAME_MAX_CHARS = 60
PLACE_NAME_PUNCTUATION = frozenset(" -.")


def normalize_place_name(value: object) -> str | None:
    """A property name or place name that is safe in a CQL string, or None.

    Trimmed, whitespace collapsed, NFC (so "õ" is one letter), 1–60 characters, and only
    Unicode letters, ASCII digits, space, "-" and ".". The allow-list is what makes the value
    safe to quote in CQL: no quote can get through, and no ``LIKE`` wildcard (``%``, ``_``).
    """
    if not isinstance(value, str):
        return None
    text = " ".join(unicodedata.normalize("NFC", value).split())
    if not 1 <= len(text) <= PLACE_NAME_MAX_CHARS:
        return None
    if all(c.isalpha() or c in ASCII_DIGITS or c in PLACE_NAME_PUNCTUATION for c in text):
        return text
    return None


def invalid_property_id(raw: object) -> ToolOutput:
    return ToolOutput(
        is_error=True,
        model_result={
            "error": "invalid_property_id",
            "message": (
                "The property number (kinnistu number) must be 1–10 digits, e.g. 641740. "
                f"Got: '{shown(raw)}'."
            ),
        },
    )


def invalid_property_lookup() -> ToolOutput:
    return ToolOutput(
        is_error=True,
        model_result={
            "error": "invalid_input",
            "message": "Give exactly one of cadastral_id and property_id, and '' for the other.",
        },
    )


def invalid_name(raw: object) -> ToolOutput:
    return ToolOutput(
        is_error=True,
        model_result={
            "error": "invalid_name",
            "message": (
                "The property name must be 1–60 characters of letters, digits, spaces, '-' "
                f"and '.', e.g. 'Kõnnu' or 'Surju metskond 4'. Got: '{shown(raw)}'."
            ),
        },
    )


def invalid_place(raw: object) -> ToolOutput:
    return ToolOutput(
        is_error=True,
        model_result={
            "error": "invalid_place",
            "message": (
                "The place must be a municipality, settlement or county name in the "
                "nominative, 1–60 characters of letters, digits, spaces, '-' and '.', e.g. "
                f"'Tõrva', or '' for none. Got: '{shown(raw)}'."
            ),
        },
    )
