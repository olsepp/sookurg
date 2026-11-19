"""The pure history functions: make_title, build_history, final_map_events and final_scope."""

import pytest

from app.db.repo import StoredMessage
from app.history.rules import build_history, final_map_events, final_scope, make_title

# --- make_title -----------------------------------------------------------------------------


def test_short_title_is_kept_with_whitespace_collapsed() -> None:
    assert make_title("  Räägi   katastriüksusest\n21401:001:0123 ") == (
        "Räägi katastriüksusest 21401:001:0123"
    )


def test_long_title_is_cut_at_a_word_boundary() -> None:
    message = "Millised eraldised on katastriüksusel 21401:001:0123 ja milline on nende boniteet?"
    title = make_title(message)
    assert title == "Millised eraldised on katastriüksusel 21401:001:0123 ja…"
    assert len(title) <= 61


def test_cut_exactly_on_a_space_keeps_the_whole_word() -> None:
    message = "a" * 30 + " " + "b" * 29 + " ccc"  # the 61st character is a space
    assert make_title(message) == "a" * 30 + " " + "b" * 29 + "…"


def test_trailing_punctuation_is_dropped_before_the_ellipsis() -> None:
    message = "x" * 58 + ", ja veel palju muud teksti"
    assert make_title(message) == "x" * 58 + "…"


def test_one_long_word_is_cut_mid_word() -> None:
    assert make_title("k" * 80) == "k" * 60 + "…"


# --- build_history --------------------------------------------------------------------------


def turn(question: str, answer: str, **answer_fields: object) -> list[StoredMessage]:
    return [
        StoredMessage(0, "user", question),
        StoredMessage(1, "assistant", answer, **answer_fields),  # type: ignore[arg-type]
    ]


def as_pairs(history: list) -> list[tuple[str, str]]:
    return [(m.role, m.content) for m in history]


def test_history_appends_the_new_message() -> None:
    rows = turn("Mis on eraldis?", "Eraldis on metsa osa.")
    assert as_pairs(build_history(rows, "Aga kvartal?", 40)) == [
        ("user", "Mis on eraldis?"),
        ("assistant", "Eraldis on metsa osa."),
        ("user", "Aga kvartal?"),
    ]
    assert as_pairs(build_history([], "Tere", 40)) == [("user", "Tere")]


def test_history_skips_empty_answers_and_keeps_stopped_partial_ones() -> None:
    rows = (
        turn("Esimene", "", error="Keelemudeli teenus andis vea.")
        + turn("Teine", "   ", stopped=True)
        + turn("Kolmas", "Osaline vas", stopped=True)
        + turn("Neljas", "Vastus koos veaga", error="Vastus jäi pikkuse piirangu tõttu poolikuks.")
    )
    assert as_pairs(build_history(rows, "Viies", 40)) == [
        ("user", "Kolmas"),
        ("assistant", "Osaline vas"),
        ("user", "Neljas"),
        ("assistant", "Vastus koos veaga"),
        ("user", "Viies"),
    ]


@pytest.mark.parametrize(("max_messages", "kept"), [(40, 39), (5, 5), (6, 5)])
def test_history_is_trimmed_to_an_odd_length(max_messages: int, kept: int) -> None:
    rows = [m for i in range(30) for m in turn(f"q{i}", f"a{i}")]
    history = build_history(rows, "uus", max_messages)
    assert len(history) == kept
    assert history[0].role == "user"
    assert history[-1].content == "uus"
    assert history[-2].content == "a29"


# --- final_map_events -----------------------------------------------------------------------


def event(layer: str, parcel: str, highlight: str | None = None) -> dict:
    return {
        "layer": layer,
        "cadastral_id": parcel,
        "geojson": {"type": "FeatureCollection", "features": [], "tag": f"{layer}-{highlight}"},
        "highlight": highlight,
    }


def answer(*events: dict) -> StoredMessage:
    return StoredMessage(1, "assistant", "vastus", map_events=list(events))


def test_no_events_gives_nothing() -> None:
    assert final_map_events([]) == []
    assert final_map_events([StoredMessage(0, "user", "Tere"), answer()]) == []


def test_events_of_all_answers_are_combined() -> None:
    parcel, stands = event("parcel", "A"), event("stands", "A")
    stand = event("stand", "A", "SJ286-14")
    messages = [StoredMessage(0, "user", "q"), answer(parcel), StoredMessage(2, "user", "q")]
    messages += [answer(stands, stand)]
    assert final_map_events(messages) == [parcel, stands, stand]


def test_a_parcel_switch_drops_the_old_parcels_events() -> None:
    old = [event("parcel", "A"), event("stands", "A"), event("stand", "A", "1")]
    new_parcel = event("parcel", "B")
    assert final_map_events([answer(*old), answer(new_parcel)]) == [new_parcel]


def test_switching_back_keeps_only_events_after_the_last_switch() -> None:
    a_stands, b_parcel, a_parcel = event("stands", "A"), event("parcel", "B"), event("parcel", "A")
    assert final_map_events([answer(a_stands, b_parcel, a_parcel)]) == [a_parcel]


def test_a_second_stand_event_replaces_the_first() -> None:
    parcel, stands = event("parcel", "A"), event("stands", "A")
    first, second = event("stand", "A", "1"), event("stand", "A", "2")
    assert final_map_events([answer(parcel, stands, first), answer(second)]) == [
        parcel,
        stands,
        second,
    ]


def test_kept_events_stay_in_their_original_order() -> None:
    # The parcel came again after the stands: it is the last one, so the map zooms to it.
    stands, stand = event("stands", "A"), event("stand", "A", "1")
    parcel_1, parcel_2 = event("parcel", "A"), event("parcel", "A")
    assert final_map_events([answer(parcel_1, stands, stand, parcel_2)]) == [
        stands,
        stand,
        parcel_2,
    ]


def test_user_messages_are_ignored() -> None:
    stray = StoredMessage(0, "user", "q", map_events=[event("parcel", "X")])
    parcel = event("parcel", "A")
    assert final_map_events([stray, answer(parcel)]) == [parcel]


# --- final_map_events with scopes (spec 07 §8.1, §9.1) ---------------------------------------


def scoped(layer: str, scope: str, units: tuple[str, ...] = (), highlight: str | None = None):
    """A map event as stored since spec 07. ``units`` become the features' cadastral numbers
    (the unit outlines of a ``parcel`` event)."""
    unit = scope.removeprefix("ky:") if scope.startswith("ky:") else None
    features = [{"type": "Feature", "properties": {"cadastral_id": u}} for u in units]
    return {
        "layer": layer,
        "scope": scope,
        "cadastral_id": unit,
        "geojson": {"type": "FeatureCollection", "features": features, "tag": f"{layer}-{scope}"},
        "highlight": highlight,
    }


PROPERTY = "kinnistu:641740"
UNITS = ("20301:002:0961", "20301:002:0962", "20301:002:0963")


def property_map() -> list[dict]:
    return [scoped("parcel", PROPERTY, UNITS), scoped("property", PROPERTY)]


def test_a_stand_of_one_of_the_property_units_stays_in_the_property() -> None:
    parcel, boundary = property_map()
    stands = scoped("stands", PROPERTY)
    stand = scoped("stand", "ky:20301:002:0962", highlight="4")
    assert final_map_events([answer(parcel, boundary, stands), answer(stand)]) == [
        parcel,
        boundary,
        stands,
        stand,
    ]


@pytest.mark.parametrize("layer", ["parcel", "stands"])
def test_a_unit_parcel_or_stands_event_switches_even_for_a_unit_of_the_property(
    layer: str,
) -> None:
    unit_event = scoped(layer, "ky:20301:002:0962", ("20301:002:0962",))
    assert final_map_events([answer(*property_map()), answer(unit_event)]) == [unit_event]


def test_a_stand_of_a_unit_outside_the_property_switches() -> None:
    stand = scoped("stand", "ky:21401:001:0123", highlight="SJ286-14")
    assert final_map_events([answer(*property_map()), answer(stand)]) == [stand]


def test_the_property_exception_needs_the_unit_among_the_parcel_outlines() -> None:
    # Property stands alone (no parcel event): the property's units are not known.
    stands = scoped("stands", PROPERTY)
    stand = scoped("stand", "ky:20301:002:0962", highlight="4")
    assert final_map_events([answer(stands, stand)]) == [stand]


def test_a_unit_scope_does_not_take_another_units_stand() -> None:
    parcel = scoped("parcel", "ky:A", ("A",))
    stand = scoped("stand", "ky:B", highlight="1")
    assert final_map_events([answer(parcel, stand)]) == [stand]


def test_a_search_followed_by_a_property_switches() -> None:
    matches = scoped("matches", "otsing:Kõnnu|Tõrva", UNITS)
    assert final_map_events([answer(matches), answer(*property_map())]) == property_map()


def test_old_events_without_scope_switch_to_and_from_new_ones() -> None:
    old = event("parcel", "21401:001:0123")
    same_unit = scoped("stands", "ky:21401:001:0123")
    assert final_map_events([answer(old, same_unit)]) == [old, same_unit]
    assert final_map_events([answer(old), answer(*property_map())]) == property_map()
    assert final_map_events([answer(*property_map()), answer(old)]) == [old]


def test_switching_back_to_the_property_keeps_only_the_new_events() -> None:
    unit = scoped("parcel", "ky:20301:002:0962", ("20301:002:0962",))
    parcel, boundary = property_map()
    again = scoped("parcel", PROPERTY, UNITS)
    events = [parcel, boundary, unit, again]
    assert final_map_events([answer(*events)]) == [again]


# --- final_scope (spec 11 §4.3) ---------------------------------------------------------------


def test_final_scope_without_events_is_none() -> None:
    assert final_scope([]) is None
    assert final_scope([StoredMessage(0, "user", "Tere"), answer()]) is None


def test_final_scope_of_one_scope() -> None:
    assert final_scope([answer(*property_map())]) == PROPERTY
    assert final_scope([answer(event("parcel", "21401:001:0123"))]) == "ky:21401:001:0123"


def test_final_scope_follows_a_switch() -> None:
    unit = scoped("parcel", "ky:20301:002:0962", ("20301:002:0962",))
    assert final_scope([answer(*property_map()), answer(unit)]) == "ky:20301:002:0962"
    other = scoped("parcel", "ky:B", ("B",))
    assert final_scope([answer(scoped("parcel", "ky:A", ("A",))), answer(other)]) == "ky:B"


def test_final_scope_keeps_the_property_for_a_stand_of_one_of_its_units() -> None:
    stand = scoped("stand", "ky:20301:002:0962", highlight="4")
    assert final_scope([answer(*property_map()), answer(stand)]) == PROPERTY
