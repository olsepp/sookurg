"""The shape and limits of saved measurements (spec 11 §4, spec 12 §7, spec 14 §7)."""

import copy
import json
from collections.abc import Callable
from typing import Any

import pytest
from pydantic import ValidationError

from app.history.measurements import (
    MAX_AREA_POINTS,
    MAX_AREAS,
    MAX_LINE_POINTS,
    MAX_LINES,
    MAX_NAME_CHARS,
    MAX_NOTE_CHARS,
    MAX_NOTES,
    MAX_RING_CORNERS,
    Measurements,
)

KEY = "stand:21401:001:0123/14#0.0"


def ring(corners: int = 5) -> list[list[float]]:
    """A closed ring with ``corners`` entries (the last repeats the first)."""
    open_ = [[2728551.2 + i, 7962913.4 + (i % 2) * 10] for i in range(corners - 1)]
    return [*open_, open_[0]]


def border_area(**border: Any) -> dict:
    return {
        "drawn": [[24.51, 58.06], [24.515, 58.065], [24.52, 58.06]],
        "border": {
            "name": "eraldis 14",
            "ring": ring(),
            "direction": "forward",
            "start": {"key": KEY, "edge": 3, "fraction": 0.42},
            "end": {"key": KEY, "edge": 0, "fraction": 0.07},
            **border,
        },
    }


def line(points: int = 2) -> dict:
    return {
        "points": [[24.51 + i / 1000, 58.06 + i / 500] for i in range(points - 1)]
        + [[24.52, 58.07]]
    }


def ordinary(points: int = 3) -> dict:
    return {"points": [[24.51 + i / 1000, 58.06 + (i % 2) / 1000] for i in range(points)]}


def note(text: str = "tormimurd, ~20 puud\nkevadel koristada", **changes: Any) -> dict:
    return {
        "point": [24.5132, 58.0641],
        "text": text,
        "created": "2026-11-24T09:12:03.512000Z",
        "edited": "2026-11-25T14:40:51.008000Z",
        **changes,
    }


def valid(scope: str = "ky:21401:001:0123") -> dict:
    return {
        "version": 3,
        "scope": scope,
        "lines": [line(), line(4)],
        "areas": [ordinary(), border_area()],
        "notes": [note(), note("kraav", edited=None)],
    }


def parse(body: dict) -> Measurements:
    return Measurements.model_validate_json(json.dumps(body))


def changed(change: Callable[[dict], object]) -> dict:
    body = copy.deepcopy(valid())
    change(body)
    return body


@pytest.mark.parametrize(
    "scope", ["ky:21401:001:0123", "kinnistu:641740", "otsing:Kõnnu|Tõrva", "otsing:Kõnnu|"]
)
def test_valid_objects_are_stored_as_received(scope: str) -> None:
    parsed = parse(valid(scope))
    assert parsed.stored() == valid(scope)
    assert not parsed.empty


def test_integer_coordinates_are_numbers_too() -> None:
    body = changed(lambda b: b.update(lines=[{"points": [[24, 58], [25, 59]]}]))
    assert parse(body).stored()["lines"] == [{"points": [[24, 58], [25, 59]]}]


def test_the_empty_set() -> None:
    assert parse({"version": 3, "scope": "ky:A", "lines": [], "areas": [], "notes": []}).empty


def test_only_notes_is_not_empty() -> None:
    body = {"version": 3, "scope": "ky:A", "lines": [], "areas": [], "notes": [note()]}
    assert not parse(body).empty


def test_dates_are_stored_as_iso_strings() -> None:
    """Pydantic writes the dates in its own form; the frontend reads both."""
    body = changed(
        lambda b: b.update(
            notes=[note(created="2026-11-24T09:12:03.512Z", edited="2026-11-25T16:40:51+02:00")]
        )
    )
    stored = parse(body).stored()["notes"][0]
    assert stored["created"] == "2026-11-24T09:12:03.512000Z"
    assert stored["edited"] == "2026-11-25T16:40:51+02:00"


def set_note(**changes: Any) -> Callable[[dict], object]:
    return lambda b: b["notes"][0].update(changes)


def set_border(**changes: Any) -> Callable[[dict], object]:
    return lambda b: b["areas"][1]["border"].update(changes)


INSIDE = [
    lambda b: b.update(lines=[line()] * MAX_LINES),
    lambda b: b.update(lines=[line(MAX_LINE_POINTS)]),
    lambda b: b.update(areas=[ordinary()] * MAX_AREAS),
    lambda b: b["areas"].__setitem__(0, ordinary(MAX_AREA_POINTS)),
    lambda b: b["areas"][1].update(drawn=b["areas"][1]["drawn"][:2]),
    lambda b: b["areas"][1].update(drawn=[[24.5, 58.0]] * MAX_AREA_POINTS),
    set_border(ring=ring(4), start={"key": KEY, "edge": 2, "fraction": 0}),
    set_border(ring=ring(MAX_RING_CORNERS)),
    set_border(name="x"),
    set_border(name="x" * MAX_NAME_CHARS),
    set_border(direction="backward"),
    set_border(end={"key": KEY, "edge": 3, "fraction": 0.9999999}),
    lambda b: b.update(notes=[note()] * MAX_NOTES),
    set_note(text="x" * MAX_NOTE_CHARS),
    set_note(text="õ" * MAX_NOTE_CHARS),
    set_note(text="x"),
    set_note(edited=None),
    set_note(point=[24, 58]),
    set_note(created="2026-11-24T11:12:03+02:00"),
]

OUTSIDE = {
    "too many lines": lambda b: b.update(lines=[line()] * (MAX_LINES + 1)),
    "line of 1 point": lambda b: b.update(lines=[line(1)]),
    "line of no points": lambda b: b.update(lines=[{"points": []}]),
    "too many line points": lambda b: b.update(lines=[line(MAX_LINE_POINTS + 1)]),
    "version 1 line": lambda b: b.update(lines=[{"from": [24.5, 58.0], "to": [24.6, 58.1]}]),
    "too many areas": lambda b: b.update(areas=[ordinary()] * (MAX_AREAS + 1)),
    "2 points": lambda b: b["areas"].__setitem__(0, ordinary(2)),
    "too many points": lambda b: b["areas"].__setitem__(0, ordinary(MAX_AREA_POINTS + 1)),
    "1 drawn": lambda b: b["areas"][1].update(drawn=b["areas"][1]["drawn"][:1]),
    "too many drawn": lambda b: b["areas"][1].update(drawn=[[24.5, 58.0]] * (MAX_AREA_POINTS + 1)),
    "ring of 3": set_border(ring=ring(3), start={"key": KEY, "edge": 0, "fraction": 0}),
    "ring too long": set_border(ring=ring(MAX_RING_CORNERS + 1)),
    "empty name": set_border(name=""),
    "long name": set_border(name="x" * (MAX_NAME_CHARS + 1)),
    "direction": set_border(direction="sideways"),
    "edge past the ring": set_border(start={"key": KEY, "edge": 4, "fraction": 0}),
    "negative edge": set_border(end={"key": KEY, "edge": -1, "fraction": 0}),
    "fractional edge": set_border(end={"key": KEY, "edge": 1.5, "fraction": 0}),
    "fraction 1": set_border(end={"key": KEY, "edge": 0, "fraction": 1}),
    "negative fraction": set_border(end={"key": KEY, "edge": 0, "fraction": -0.1}),
    "empty key": set_border(end={"key": "", "edge": 0, "fraction": 0}),
    "version 1": lambda b: b.update(version=1),
    "version 1 whole": lambda b: b.update(
        version=1, lines=[{"from": [24.5, 58.0], "to": [24.6, 58.1]}]
    ),
    "version 2": lambda b: b.update(version=2),
    "version 2 whole": lambda b: (b.update(version=2), b.pop("notes")),
    "version 4": lambda b: b.update(version=4),
    "no notes": lambda b: b.pop("notes"),
    "too many notes": lambda b: b.update(notes=[note()] * (MAX_NOTES + 1)),
    "long note": set_note(text="x" * (MAX_NOTE_CHARS + 1)),
    "empty note": set_note(text=""),
    "blank note": set_note(text="  \n\t \n"),
    "note text not a string": set_note(text=12),
    "note point of 3": set_note(point=[24.5, 58.0, 0]),
    "note point string": set_note(point=["24.5", 58.0]),
    "no time zone": set_note(created="2026-11-24T09:12:03.512"),
    "edited no time zone": set_note(edited="2026-11-25T14:40:51"),
    "date only": set_note(created="2026-11-24"),
    "not a date": set_note(created="eile"),
    "date a number": set_note(created=1764000000),
    "no created": lambda b: b["notes"][0].pop("created"),
    "no edited": lambda b: b["notes"][0].pop("edited"),
    "extra note key": set_note(id=1),
    "note stand": set_note(stand="14"),
    "no version": lambda b: b.pop("version"),
    "unknown scope": lambda b: b.update(scope="vald:Tõrva"),
    "bare prefix": lambda b: b.update(scope="ky:"),
    "scope not a string": lambda b: b.update(scope=1),
    "extra key": lambda b: b.update(colour="red"),
    "extra line key": lambda b: b["lines"][0].update(meters=1414.2),
    "extra area key": lambda b: b["areas"][0].update(squareMeters=12.0),
    "points and drawn": lambda b: b["areas"][1].update(points=b["areas"][0]["points"]),
    "extra border key": set_border(drawn=3),
    "extra position key": set_border(end={"key": KEY, "edge": 0, "fraction": 0, "x": 1}),
    "three numbers": lambda b: b["lines"][0]["points"].__setitem__(1, [24.5, 58.0, 0]),
    "one number": lambda b: b["lines"][0]["points"].__setitem__(1, [24.5]),
    "string number": lambda b: b["lines"][0]["points"].__setitem__(1, ["24.5", 58.0]),
    "boolean number": lambda b: b["lines"][0]["points"].__setitem__(1, [True, 58.0]),
    "no lines": lambda b: b.pop("lines"),
    "lines not a list": lambda b: b.update(lines={}),
}


@pytest.mark.parametrize("change", INSIDE)
def test_just_inside_the_limits(change: Callable[[dict], object]) -> None:
    parse(changed(change))


@pytest.mark.parametrize("change", OUTSIDE.values(), ids=OUTSIDE.keys())
def test_outside_the_limits_or_shape(change: Callable[[dict], object]) -> None:
    with pytest.raises(ValidationError):
        parse(changed(change))


@pytest.mark.parametrize("literal", ["NaN", "Infinity", "-Infinity", "1e400"])
def test_non_finite_numbers_are_refused(literal: str) -> None:
    text = json.dumps(valid()).replace("24.52", literal, 1)
    assert literal in text
    with pytest.raises(ValidationError):
        Measurements.model_validate_json(text)


@pytest.mark.parametrize("literal", ["NaN", "Infinity"])
def test_a_non_finite_point_in_a_multi_point_line_is_refused(literal: str) -> None:
    body = changed(lambda b: b.update(lines=[line(4)]))
    body["lines"][0]["points"][2][0] = 1.25  # a marker to replace
    text = json.dumps(body).replace("1.25", literal, 1)
    with pytest.raises(ValidationError):
        Measurements.model_validate_json(text)


@pytest.mark.parametrize("literal", ["NaN", "Infinity", "-Infinity"])
def test_a_non_finite_note_point_is_refused(literal: str) -> None:
    text = json.dumps(valid()).replace("24.5132", literal, 1)
    assert literal in text
    with pytest.raises(ValidationError):
        Measurements.model_validate_json(text)


def test_non_finite_ring_corner_and_fraction() -> None:
    for path in ('"fraction": 0.42', "2728551.2"):
        replacement = '"fraction": NaN' if path.startswith('"') else "Infinity"
        text = json.dumps(valid()).replace(path, replacement, 1)
        with pytest.raises(ValidationError):
            Measurements.model_validate_json(text)


@pytest.mark.parametrize("body", ["[]", "null", '"x"', "{", ""])
def test_not_an_object(body: str) -> None:
    with pytest.raises(ValidationError):
        Measurements.model_validate_json(body)
