"""Input checks shared by the tools. Only values that pass these go into a CQL filter."""

import re

from app.tools.base import ToolOutput

# ASCII digits only: \d alone would also accept other Unicode digits.
CADASTRAL_ID = re.compile(r"^\d{5}:\d{3}:\d{4}$", re.ASCII)


def normalize_id(value: object) -> str | None:
    """The validated cadastral number, or None. Only surrounding spaces are forgiven."""
    if not isinstance(value, str):
        return None
    value = value.strip()
    return value if CADASTRAL_ID.fullmatch(value) else None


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
