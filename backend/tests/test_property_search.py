"""Name and place validation and the search CQL (spec 07 §5.1, §5.2)."""

import pytest

from app.tools.property_search import (
    name_variants,
    place_variants,
    search_filter,
    units_filter,
)
from app.tools.validation import invalid_name, invalid_place, normalize_place_name

# --- normalize_place_name -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("Kõnnu", "Kõnnu"),
        ("  Surju   metskond\t4 ", "Surju metskond 4"),
        ("Metsa-Jüri", "Metsa-Jüri"),
        ("St. Peterburi", "St. Peterburi"),
        ("Ülemiste", "Ülemiste"),
        ("Šoti", "Šoti"),
        ("Kõnnu", "Kõnnu"),  # o + combining tilde -> one letter (NFC)
        ("x" * 60, "x" * 60),
    ],
)
def test_valid_names(raw: str, expected: str) -> None:
    assert normalize_place_name(raw) == expected


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "   ",
        "x" * 61,
        None,
        12,
        "Kõnnu'",
        "Kõnnu' OR '1'='1",
        'Kõnnu"',
        "Kõnnu%",
        "Kõ_nnu",
        "Kõnnu\\",
        "Kõnnu*",
        "Kõnnu;",
        "Kõnnu(",
        "Kõnnu)",
        "Kõnnu,Kase",
        "Kõnnu/Kase",
        "Kõnnu\nKase\x00",
        "٣",  # a non-ASCII digit
    ],
)
def test_rejected_names(raw: object) -> None:
    assert normalize_place_name(raw) is None


def test_error_results_name_the_problem() -> None:
    name, place = invalid_name("Kõnnu'"), invalid_place("Tõrva%")
    assert name.is_error and name.model_result["error"] == "invalid_name"
    assert place.is_error and place.model_result["error"] == "invalid_place"
    assert "Kõnnu'" in name.model_result["message"]
    assert name.map == () and name.citation is None


# --- Case variants --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("kõnnu", ["kõnnu", "Kõnnu"]),
        ("Kõnnu", ["Kõnnu", "kõnnu"]),
        ("KÕNNU", ["KÕNNU", "kõnnu", "Kõnnu"]),
        ("metsa-jüri", ["metsa-jüri", "Metsa-jüri", "Metsa-Jüri"]),
        ("Surju metskond 4", ["Surju metskond 4", "Surju Metskond 4", "surju metskond 4"]),
    ],
)
def test_name_variants(name: str, expected: list[str]) -> None:
    assert name_variants(name) == expected


@pytest.mark.parametrize(
    ("place", "expected"),
    [
        ("Tõrva", ["Tõrva"]),
        ("tõrva", ["Tõrva"]),
        ("lääne-harju", ["Lääne-harju", "Lääne-Harju"]),
        ("Pilpa küla", ["Pilpa küla", "Pilpa Küla"]),
    ],
)
def test_place_variants(place: str, expected: list[str]) -> None:
    assert place_variants(place) == expected


# --- CQL ------------------------------------------------------------------------------------


def test_exact_search_without_a_place() -> None:
    assert search_filter("kõnnu", "") == "l_aadress IN ('kõnnu','Kõnnu')"


def test_exact_search_with_a_place() -> None:
    assert search_filter("kõnnu", "Tõrva") == (
        "l_aadress IN ('kõnnu','Kõnnu') AND "
        "(ov_nimi LIKE 'Tõrva%' OR ay_nimi LIKE 'Tõrva%' OR mk_nimi LIKE 'Tõrva%')"
    )


def test_prefix_search() -> None:
    assert search_filter("Ronn", "Kanepi", prefix=True) == (
        "(l_aadress LIKE 'Ronn%' OR l_aadress LIKE 'ronn%') AND "
        "(ov_nimi LIKE 'Kanepi%' OR ay_nimi LIKE 'Kanepi%' OR mk_nimi LIKE 'Kanepi%')"
    )


def test_place_with_two_variants() -> None:
    assert search_filter("Kase", "lääne-harju").endswith(
        "AND (ov_nimi LIKE 'Lääne-harju%' OR ay_nimi LIKE 'Lääne-harju%' "
        "OR mk_nimi LIKE 'Lääne-harju%' OR ov_nimi LIKE 'Lääne-Harju%' "
        "OR ay_nimi LIKE 'Lääne-Harju%' OR mk_nimi LIKE 'Lääne-Harju%')"
    )


def test_units_filter() -> None:
    assert units_filter(["149838"], ["35402:003:0543"]) == (
        "kinnistu IN ('149838') OR tunnus IN ('35402:003:0543')"
    )
    assert units_filter(["641740", "2359108"], []) == "kinnistu IN ('641740','2359108')"
    assert units_filter([], ["35402:003:0543"]) == "tunnus IN ('35402:003:0543')"
    with pytest.raises(ValueError):
        units_filter([], [])
