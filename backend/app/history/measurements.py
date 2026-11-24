"""The measurements saved with a conversation (spec 11 §4, spec 12 §7, spec 14 §7): shape
and limits.

The frontend (``lib/map/saved.ts``) builds this object from the finished lines, areas and
notes on the map and rebuilds them from it. The backend checks the shape, the types and the
limits only, not the geometry (crossings, areas): the frontend checks that on restore.

Version 3 (spec 14) adds the notes: a point, a text and two dates. Each line is stored as its
points (2 or more), as in version 2. ``PUT`` accepts version 3 only; objects of version 1
(lines as ``from`` / ``to``, before spec 12) and version 2 (no notes, before spec 14) stay in
the database and are returned by ``GET`` as they are, and the frontend still reads them.
"""

from typing import Annotated, Any, Literal

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

# Mirror the frontend's MAX_MEASUREMENTS, MAX_AREAS and MAX_LINE_POINTS (lib/map/measure.ts)
# and MAX_NOTES and MAX_NOTE_CHARS (lib/map/notes.ts): keep in step.
MAX_LINES = 5
MAX_AREAS = 3
MAX_LINE_POINTS = 100
MAX_NOTES = 50
MAX_NOTE_CHARS = 500  # code points; the browser's maxlength counts UTF-16 units, never fewer

MAX_AREA_POINTS = 1000  # far above real use; drawing has no cap
MAX_RING_CORNERS = 20_000  # a kinnistu boundary can have thousands
MAX_NAME_CHARS = 200
MAX_KEY_CHARS = 200  # an outline key, e.g. "stand:21401:001:0123/14#0.0"

SCOPE_PREFIXES = ("ky:", "kinnistu:", "otsing:")

# A finite number: JSON integers are accepted too, booleans and strings aren't.
Number = Annotated[float, Field(strict=True, allow_inf_nan=False)]
# `[x, y]`: `[lon, lat]`, or a view coordinate (EPSG:3857) in a ring.
Pair = Annotated[list[Number], Field(min_length=2, max_length=2)]


class _Strict(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)


class Line(_Strict):
    points: Annotated[list[Pair], Field(min_length=2, max_length=MAX_LINE_POINTS)]


class OrdinaryArea(_Strict):
    points: Annotated[list[Pair], Field(min_length=3, max_length=MAX_AREA_POINTS)]


class BorderPosition(_Strict):
    key: Annotated[str, StringConstraints(min_length=1, max_length=MAX_KEY_CHARS)]
    edge: Annotated[int, Field(ge=0)]
    fraction: Annotated[float, Field(strict=True, ge=0, lt=1)]


class AreaBorder(_Strict):
    name: Annotated[str, StringConstraints(min_length=1, max_length=MAX_NAME_CHARS)]
    # Closed: the last corner repeats the first, so it has len(ring) - 1 edges.
    ring: Annotated[list[Pair], Field(min_length=4, max_length=MAX_RING_CORNERS)]
    direction: Literal["forward", "backward"]
    start: BorderPosition
    end: BorderPosition

    @model_validator(mode="after")
    def positions_on_the_ring(self) -> AreaBorder:
        edges = len(self.ring) - 1
        if self.start.edge >= edges or self.end.edge >= edges:
            raise ValueError("edge is not on the ring")
        return self


class BorderArea(_Strict):
    drawn: Annotated[list[Pair], Field(min_length=2, max_length=MAX_AREA_POINTS)]
    border: AreaBorder


class Note(_Strict):
    point: Pair
    # As typed, with the ends trimmed by the frontend; may hold line breaks.
    text: Annotated[str, StringConstraints(min_length=1, max_length=MAX_NOTE_CHARS)]
    created: AwareDatetime
    edited: AwareDatetime | None

    @field_validator("text")
    @classmethod
    def not_blank(cls, text: str) -> str:
        if not text.strip():
            raise ValueError("blank text")
        return text


class Measurements(_Strict):
    version: Literal[3]
    scope: str
    lines: Annotated[list[Line], Field(max_length=MAX_LINES)]
    areas: Annotated[list[OrdinaryArea | BorderArea], Field(max_length=MAX_AREAS)]
    notes: Annotated[list[Note], Field(max_length=MAX_NOTES)]

    @model_validator(mode="after")
    def known_scope(self) -> Measurements:
        prefix = next((p for p in SCOPE_PREFIXES if self.scope.startswith(p)), None)
        if prefix is None or len(self.scope) == len(prefix):
            raise ValueError("unknown scope")
        return self

    @property
    def empty(self) -> bool:
        return not self.lines and not self.areas and not self.notes

    def stored(self) -> dict[str, Any]:
        """The object to store: as received, but the dates as Pydantic writes them (UTC as
        ``Z``, microseconds), which may differ from the strings sent."""
        return self.model_dump(mode="json")
