"""Species sites and forest compensation zones in the protection lookup (spec 09 §5–§7): the
field helpers, ``in_listed_area`` and the species grouping on hand-made features, and the five
samples against the values measured in docs/data-notes.md §6.4."""

import json

import httpx
import pytest
from shapely.geometry import LineString, box

from app.tools import protection
from app.tools.protection import listed_share, lookup, map_features, observed, species_names, taxon
from app.tools.protection import summary as protection_summary
from tests.test_protection import (
    feature,
    make_deps,
    point,
    property_land,
    sample,
    square,
    unit_land,
)

# --- The field helpers (§5.2) -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("nimi", "expected"),
    [
        ("Ficedula parva (väike-kärbsenäpp)", ("väike-kärbsenäpp", "Ficedula parva")),
        (
            "Lobaria pulmonaria (harilik kopsusamblik)",
            ("harilik kopsusamblik", "Lobaria pulmonaria"),
        ),
        ("  Grus grus  (sookurg) ", ("sookurg", "Grus grus")),
        ("Lobaria sp.", ("Lobaria sp.", None)),
        ("(sookurg)", ("(sookurg)", None)),  # no Latin name before the brackets
        ("Grus grus ()", ("Grus grus ()", None)),
        ("", (None, None)),
        (None, (None, None)),
    ],
)
def test_species_names(nimi, expected) -> None:
    assert species_names(nimi) == expected


@pytest.mark.parametrize(
    ("tyyp", "expected"),
    [
        ("424 Linnud", "linnud"),
        ("113 Katteseemnetaimed", "katteseemnetaimed"),
        ("Samblikud", "samblikud"),
        ("300 ", None),
        (None, None),
    ],
)
def test_taxon(tyyp, expected) -> None:
    assert taxon(tyyp) == expected


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("2022.04.19", "2022-04-19"),
        ("2009", "2009"),
        (None, None),
        ("19.04.2022", None),
        ("2022-04", None),
        (2009, None),
    ],
)
def test_observed(value, expected) -> None:
    assert observed(value) == expected


# --- Hand-made features ---------------------------------------------------------------------------

LAND = square(0, 0, 200, 100)  # 2 ha, in local metres around (25, 58)


def server(layers: dict[str, list[dict]]):
    def handler(request: httpx.Request) -> httpx.Response:
        layer = request.url.params["typeNames"].removeprefix("eelis:")
        return httpx.Response(
            200, json={"type": "FeatureCollection", "features": layers.get(layer, [])}
        )

    return handler


async def hand_made(settings, layers: dict[str, list[dict]], **overrides) -> tuple[dict, dict]:
    deps, _ = make_deps(settings, server(layers), **overrides)
    found = await lookup(LAND, deps)
    assert found is not None
    return protection_summary(found, deps.settings), map_features(found)


def zone(n: int, geometry: dict, ala_tyyp: str = "SKV väljaspool Natura", **props) -> dict:
    return feature(
        "toetus_mets",
        n,
        geometry,
        id=900 + n,
        kr_kood=f"NMT00000{n}",
        tunnus="10000:000:0001",
        ala_nr=n,
        tyyp="Natura metsatoetus",
        ala_tyyp=ala_tyyp,
        voond_liik="Sihtkaitsevöönd",
        pindala_ha=0.16,
        aasta="2026",
        **props,
    )


def site(layer: str, n: int, geometry: dict, nimi: str, tyyp: str, seen: str | None) -> dict:
    return feature(
        layer,
        n,
        geometry,
        id=800 + n,
        kr_kood=f"KLO91{n:05}",
        liik_id=7000 + n,
        aluskaart="admin",
        nimi=nimi,
        tyyp=tyyp,
        vaatluskpv=seen,
    )


AREAS = {
    "kr_looduslik_skv": [
        feature("kr_looduslik_skv", 1, square(0, 0, 100, 100), id=1, ala_id=5, nimi="X skv.")
    ],
    "kr_piirang": [
        feature("kr_piirang", 1, square(100, 50, 200, 100), id=2, ala_id=5, nimi="X pv.")
    ],
    "kr_loodusala": [
        feature(
            "kr_loodusala", 1, square(140, 0, 200, 50), id=3, nimi="X loodusala", rah_kood="EE1"
        )
    ],
}
ZONES = [
    zone(1, square(10, 10, 50, 50)),  # all in the skv
    zone(2, square(80, 10, 120, 50)),  # half in the skv
    zone(3, square(150, 10, 190, 40)),  # only in a Natura site
    zone(4, square(90, 60, 110, 90)),  # half in the skv, half in the pv: in their union
    zone(5, square(300, 0, 310, 10), ala_tyyp="Natura"),  # nearby, on a neighbour's unit
    zone(6, square(200, 0, 210, 10)),  # bordering
]


async def test_in_listed_area(settings) -> None:
    result, features = await hand_made(settings, {**AREAS, "toetus_mets": ZONES})

    by_ha = {(z["overlap_ha"], z["in_listed_area"]) for z in result["compensation_zones"]}
    assert by_ha == {(0.16, True), (0.16, False), (0.12, False), (0.06, True)}
    zones = [
        f["properties"]
        for f in features["features"]
        if f["properties"]["kind"] == "compensation_zone"
    ]
    assert [z["in_listed_area"] for z in zones] == [True, False, False, True, False, False]
    assert result["compensation_zones_nearby"] == 2


async def test_in_listed_area_without_any_area(settings) -> None:
    result, _ = await hand_made(settings, {"toetus_mets": ZONES[:1]})

    assert result["compensation_zones"][0]["in_listed_area"] is False


async def test_the_listed_area_share_is_a_setting(settings) -> None:
    result, _ = await hand_made(
        settings, {**AREAS, "toetus_mets": [ZONES[1]]}, protection_listed_area_share=0.5
    )

    assert result["compensation_zones"][0]["in_listed_area"] is True  # exactly half


def test_listed_share_of_a_zone_without_area() -> None:

    assert listed_share(LineString([(0, 0), (1, 1)]), box(0, 0, 2, 2)) == 0.0


async def test_compensation_zones_for_the_model(settings) -> None:
    result, _ = await hand_made(settings, {"toetus_mets": ZONES})

    assert result["compensation_zones"][0] == {
        "zone": "sihtkaitsevöönd",
        "scheme": "Natura metsatoetus",
        "area_type": "SKV väljaspool Natura",
        "year": "2026",
        "overlap_pct": 8.0,
        "overlap_ha": 0.16,
        "in_listed_area": False,
    }
    shares = [z["overlap_pct"] for z in result["compensation_zones"]]
    assert shares == sorted(shares, reverse=True) and len(shares) == 4  # largest first


async def test_the_compensation_zone_cap(settings) -> None:
    result, _ = await hand_made(settings, {"toetus_mets": ZONES}, max_protection_areas=2)

    assert len(result["compensation_zones"]) == 2
    assert result["compensation_zones_nearby"] == 2


BIRD, PLANT, LICHEN = "424 Linnud", "113 Katteseemnetaimed", "300 Samblikud"
FLYCATCHER = "Ficedula parva (väike-kärbsenäpp)"
SPECIES = {
    "kr_loomad_iii": [
        site("kr_loomad_iii", 1, square(0, 0, 40, 100), FLYCATCHER, BIRD, "2019"),  # 20 %
        site("kr_loomad_iii", 2, square(150, 0, 170, 50), FLYCATCHER, BIRD, "2022.04.19"),  # 5 %
        site("kr_loomad_iii", 3, square(250, 0, 260, 10), FLYCATCHER, BIRD, "2024.05.01"),  # near
        # One site shared by two species
        site("kr_loomad_iii", 4, square(0, 0, 100, 100), "Grus grus (sookurg)", BIRD, None),
        site("kr_loomad_iii", 5, square(0, 0, 100, 100), "Lyrurus tetrix (teder)", BIRD, "2021"),
        # One species nearby on two sites: counted once
        site("kr_loomad_iii", 6, square(300, 0, 310, 10), "Crex crex (rukkirääk)", BIRD, "2021"),
        site("kr_loomad_iii", 7, square(0, 300, 10, 310), "Crex crex (rukkirääk)", BIRD, "2020"),
    ],
    "kr_taimed_iii": [
        site(
            "kr_taimed_iii",
            1,
            point(120, 50),
            "Platanthera bifolia (kahelehine käokeel)",
            PLANT,
            "2010.07.07",
        ),
    ],
    "kr_seened_samblikud_iii": [
        site("kr_seened_samblikud_iii", 1, square(180, 80, 190, 90), "Lobaria sp.", LICHEN, "x"),
    ],
}


async def test_one_entry_per_species_on_the_land(settings) -> None:
    result, _ = await hand_made(settings, SPECIES)

    assert result["species"] == [
        {
            "species": "sookurg",
            "species_latin": "Grus grus",
            "group": "loomad",
            "taxon": "linnud",
            "overlap_pct": 50.0,
            "observed": None,
        },
        {
            "species": "teder",
            "species_latin": "Lyrurus tetrix",
            "group": "loomad",
            "taxon": "linnud",
            "overlap_pct": 50.0,
            "observed": "2021",
        },
        {  # the larger share of its two sites on the land, the later of their dates
            "species": "väike-kärbsenäpp",
            "species_latin": "Ficedula parva",
            "group": "loomad",
            "taxon": "linnud",
            "overlap_pct": 20.0,
            "observed": "2022-04-19",
        },
        {
            "species": "Lobaria sp.",
            "species_latin": None,
            "group": "seened ja samblikud",
            "taxon": "samblikud",
            "overlap_pct": 0.5,
            "observed": None,
        },
        {  # a point
            "species": "kahelehine käokeel",
            "species_latin": "Platanthera bifolia",
            "group": "taimed",
            "taxon": "katteseemnetaimed",
            "overlap_pct": 0.0,
            "observed": "2010-07-07",
        },
    ]
    assert result["species_truncated"] is False
    # Rukkirääk once; väike-kärbsenäpp's nearby site doesn't count, it is on the land
    assert result["species_nearby"] == 1


async def test_the_species_cap(settings) -> None:
    result, _ = await hand_made(settings, SPECIES, max_protection_species=2)

    assert [s["species"] for s in result["species"]] == ["sookurg", "teder"]
    assert result["species_truncated"] is True
    assert result["species_nearby"] == 1


async def test_nothing_found_gives_empty_keys(settings) -> None:
    result, _ = await hand_made(settings, {})

    assert {k: result[k] for k in list(result)[6:11]} == {
        "compensation_zones": [],
        "compensation_zones_nearby": 0,
        "species": [],
        "species_truncated": False,
        "species_nearby": 0,
    }


async def test_the_new_keys_come_after_the_objects(settings) -> None:
    result, _ = await hand_made(settings, SPECIES)

    assert list(result) == [
        "radius_m",
        "areas",
        "areas_truncated",
        "key_habitats",
        "objects",
        "objects_truncated",
        "compensation_zones",
        "compensation_zones_nearby",
        "species",
        "species_truncated",
        "species_nearby",
        "source",
        "fetched_at",
    ]


async def test_no_ids_or_codes_of_species_sites_reach_the_model(settings) -> None:
    result, _ = await hand_made(settings, {**SPECIES, "toetus_mets": ZONES})
    sent = json.dumps(result, ensure_ascii=False)

    for key in ("coordinates", "liik_id", "kr_kood", "KLO91", "NMT00", "aluskaart", '"id"'):
        assert key not in sent


async def test_the_map_features_of_species_sites_and_compensation_zones(settings) -> None:
    _, features = await hand_made(settings, {**SPECIES, "toetus_mets": ZONES})
    props = [f["properties"] for f in features["features"]]

    # In the layer order: animals, plants, fungi and lichens, then the compensation zones
    kinds = [p["kind"] for p in props]
    assert kinds == ["species_site"] * 9 + ["compensation_zone"] * 6
    assert props[0] == {
        "kind": "species_site",
        "label": "väike-kärbsenäpp",
        "name": "väike-kärbsenäpp",
        "species_latin": "Ficedula parva",
        "taxon": "linnud",
        "observed": "2019",
        "relation": "overlaps",
        "distance_m": 0,
        "overlap_pct": 20.0,
    }
    lichen = next(p for p in props if p["name"] == "Lobaria sp.")
    assert "species_latin" not in lichen and "observed" not in lichen
    assert props[9] == {
        "kind": "compensation_zone",
        "label": "sihtkaitsevöönd",
        "name": "Natura metsatoetus 2026",
        "area_type": "SKV väljaspool Natura",
        "in_listed_area": False,
        "relation": "overlaps",
        "distance_m": 0,
        "overlap_pct": 8.0,
    }


async def test_a_species_site_alone_makes_the_tool_cite_eelis(settings) -> None:
    deps, _ = make_deps(settings, server({"kr_loomad_iii": SPECIES["kr_loomad_iii"][5:6]}))

    result, found = await protection.for_tool(LAND, deps)

    assert found is True
    assert result is not None and result["species_nearby"] == 1


# --- The samples (docs/data-notes.md §6.4) ------------------------------------------------------


def species_by_name(result: dict) -> dict[str, dict]:
    return {s["species"]: s for s in result["species"]}


async def test_aneli(settings) -> None:
    result, features = await sample(unit_land("81501:004:0038"), settings)

    (zone_,) = result["compensation_zones"]
    assert zone_ == {
        "zone": "sihtkaitsevöönd",
        "scheme": "Natura metsatoetus",
        "area_type": "SKV väljaspool Natura",
        "year": "2026",
        "overlap_pct": pytest.approx(13.1, abs=0.2),
        "overlap_ha": pytest.approx(3.92, abs=0.05),
        "in_listed_area": False,
    }
    assert result["compensation_zones_nearby"] == 6
    assert [s["species"] for s in result["species"]] == [
        "väike-kärbsenäpp",
        "harilik kopsusamblik",
    ]
    species = species_by_name(result)
    assert species["väike-kärbsenäpp"]["overlap_pct"] == pytest.approx(21.6, abs=0.2)
    assert species["väike-kärbsenäpp"]["observed"] == "2022-04-19"
    assert species["väike-kärbsenäpp"]["group"] == "loomad"
    assert species["harilik kopsusamblik"] == {
        "species": "harilik kopsusamblik",
        "species_latin": "Lobaria pulmonaria",
        "group": "seened ja samblikud",
        "taxon": "samblikud",
        "overlap_pct": pytest.approx(0.9, abs=0.2),
        "observed": "2024-04-12",
    }
    assert result["species_nearby"] == 2  # öösorr, Wulfi turbasammal
    # The public area layers have nothing on the land: Muraka loodusala is 150 m away
    assert [(a["name"], a["relation"]) for a in result["areas"]] == [("Muraka loodusala", "nearby")]
    assert result["areas"][0]["distance_m"] == pytest.approx(150, abs=10)
    overlapping = {
        f["properties"]["kind"]
        for f in features["features"]
        if f["properties"]["relation"] == "overlaps"
    }
    assert overlapping == {"compensation_zone", "species_site"}


async def test_aneli_as_a_property(settings) -> None:
    unit, _ = await sample(unit_land("81501:004:0038"), settings)
    whole, _ = await sample(property_land("2333908"), settings)

    for key in ("compensation_zones", "compensation_zones_nearby", "species", "species_nearby"):
        assert whole[key] == unit[key]


async def test_10501_001_0003_has_a_zone_not_on_the_public_layers(settings) -> None:
    result, _ = await sample(unit_land("10501:001:0003"), settings)

    (zone_,) = result["compensation_zones"]
    assert zone_["zone"] == "sihtkaitsevöönd"
    assert zone_["area_type"] == "SKV väljaspool Natura"
    assert zone_["overlap_pct"] == pytest.approx(8.0, abs=0.2)
    assert zone_["overlap_ha"] == pytest.approx(0.83, abs=0.02)
    assert zone_["in_listed_area"] is False
    assert result["compensation_zones_nearby"] == 2
    assert result["species"] == []
    assert result["species_nearby"] == 1  # sulgjas õhik, 70 m


async def test_21401_001_0123_has_birds_but_no_zone(settings) -> None:
    result, features = await sample(unit_land("21401:001:0123"), settings)

    assert result["compensation_zones"] == []
    assert result["compensation_zones_nearby"] == 36
    species = species_by_name(result)
    assert list(species)[:4] == sorted(["sookurg", "väikekoovitaja", "rüüt", "teder"])
    for name in ("sookurg", "väikekoovitaja", "rüüt", "teder"):
        assert species[name]["overlap_pct"] == pytest.approx(11.1, abs=0.2)
        assert species[name]["observed"] == "2021-05-30"
    for name in ("hoburästas", "musträhn"):
        assert species[name]["overlap_pct"] == pytest.approx(0.1, abs=0.1)
    assert species["Lindbergi turbasammal"]["group"] == "taimed"
    assert len(species) == 7 and result["species_truncated"] is False
    assert result["species_nearby"] == 9
    # Near the state forest: 27 zones inside the public areas, 9 "SKV väljaspool Natura" not
    listed = [
        (f["properties"]["area_type"], f["properties"]["in_listed_area"])
        for f in features["features"]
        if f["properties"]["kind"] == "compensation_zone"
    ]
    assert sorted(set(listed)) == [("Natura", True), ("SKV väljaspool Natura", False)]
    assert sum(1 for _, inside in listed if inside) == 27


async def test_property_149838_has_fish_and_orchids(settings) -> None:
    result, _ = await sample(property_land("149838"), settings)

    assert result["compensation_zones"] == []
    assert result["compensation_zones_nearby"] == 3
    species = species_by_name(result)
    assert list(species) == [
        "kahelehine käokeel",
        "vööthuul-sõrmkäpp",
        "võldas",
        "euroopa harjus",
        "kahkjaspunane sõrmkäpp",
    ]
    assert species["kahelehine käokeel"]["overlap_pct"] == pytest.approx(1.4, abs=0.2)
    assert species["võldas"]["overlap_pct"] == pytest.approx(0.5, abs=0.2)
    assert species["võldas"]["observed"] == "2024-07-08"  # the later of 2002 and 2024
    assert species["võldas"]["taxon"] == "kalad"
    # Its dated site only borders; the one on the land has no date
    assert species["euroopa harjus"]["observed"] is None
    assert result["species_nearby"] == 7


async def test_property_641740_has_a_stork_nearby(settings) -> None:
    result, features = await sample(property_land("641740"), settings)

    assert result["compensation_zones"] == [] and result["compensation_zones_nearby"] == 0
    assert result["species"] == [] and result["species_nearby"] == 1
    (stork,) = [f for f in features["features"] if f["properties"]["kind"] == "species_site"]
    assert stork["geometry"]["type"] == "Point"
    assert stork["properties"]["name"] == "valge-toonekurg"
    assert "observed" not in stork["properties"]
    assert stork["properties"]["distance_m"] == pytest.approx(310, abs=10)
