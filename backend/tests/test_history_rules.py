"""The pure history functions: make_title, build_history and final_map_events."""

import pytest

from app.db.repo import StoredMessage
from app.history.rules import build_history, final_map_events, make_title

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
