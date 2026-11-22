"""Nature protection near a piece of land: protected areas, their zones, Natura 2000 sites, key
habitats and protected objects from EELIS (Keskkonnaagentuur), spec 08 §5; the sites of
category III protected species and forest compensation zones, spec 09 §5.

Not a tool of its own: ``get_cadastral_unit`` and ``get_property`` add ``summary`` to their
results, and the map endpoints send ``map_features``. Layers and fields:
docs/data-notes.md §6.

The land is a unit's outline or a property's outer boundary (GeoJSON, EPSG:4326). Every layer is
asked for the features in the land's bounding box grown by ``PROTECTION_RADIUS_M``; the real
overlap and distance are then measured in local metres (§5.3). A failed layer fails the whole
lookup (``WfsError``): a partial answer could make "nothing protected" out of a missing layer.
"""

import asyncio
import logging
import math
import re
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Literal

import shapely
from shapely.geometry import shape
from shapely.geometry.base import BaseGeometry

from app.config import Settings
from app.tools.base import Citation, ToolDeps, utc_timestamp
from app.wfs.client import WfsError, WfsResult

log = logging.getLogger("app.tools.protection")

SOURCE = "Keskkonnaagentuur, EELIS"
CITATION = Citation(SOURCE)  # no detail: EELIS has no one data date (spec 08 §6.3)

Kind = Literal[
    "object",
    "object_zone",
    "key_habitat",
    "species_site",
    "compensation_zone",
    "strict_zone",
    "limited_zone",
    "protected_area",
    "conservation_area",
    "natura_habitats",
    "natura_birds",
]
Relation = Literal["overlaps", "borders", "nearby"]

# Metres per degree for the local projection (spec 08 §5.3): x = lon · 111 320 · cos(lat₀),
# y = lat · 110 574, with lat₀ the land's middle latitude. Well under 1 % off at property size.
M_PER_DEG_LON_AT_EQUATOR = 111_320
M_PER_DEG_LAT = 110_574


@dataclass(frozen=True)
class Layer:
    name: str  # the EELIS feature type without the ``eelis:`` prefix
    kind: Kind
    zone: str | None = None  # strict zones: "looduslik" / "hooldatav"
    group: str | None = None  # species sites: "loomad" / "taimed" / "seened ja samblikud"

    @property
    def type_name(self) -> str:
        return f"eelis:{self.name}"


# In this order, smallest first: the order of the map features and of the map popup (§5.1).
LAYERS: tuple[Layer, ...] = (
    Layer("kr_yksikobjektid", "object"),
    Layer("kr_yksikobjekti_kaitsetsoon", "object_zone"),
    Layer("kr_vep", "key_habitat"),
    Layer("kr_loomad_iii", "species_site", group="loomad"),
    Layer("kr_taimed_iii", "species_site", group="taimed"),
    Layer("kr_seened_samblikud_iii", "species_site", group="seened ja samblikud"),
    Layer("toetus_mets", "compensation_zone"),
    Layer("kr_looduslik_skv", "strict_zone", zone="looduslik"),
    Layer("kr_hooldatav_skv", "strict_zone", zone="hooldatav"),
    Layer("kr_piirang", "limited_zone"),
    Layer("kr_kaitseala", "protected_area"),
    Layer("kr_hoiuala", "conservation_area"),
    Layer("kr_loodusala", "natura_habitats"),
    Layer("kr_linnuala", "natura_birds"),
)

LABELS: dict[Kind, str] = {
    "object": "kaitstav looduse üksikobjekt",  # used only when the object has no type
    "object_zone": "üksikobjekti kaitsetsoon",
    "key_habitat": "vääriselupaik",
    "species_site": "kaitsealuse liigi leiukoht",  # used only when the site has no name
    "compensation_zone": "metsatoetuse vöönd",  # used only when the zone has no voond_liik
    "strict_zone": "sihtkaitsevöönd",
    "limited_zone": "piiranguvöönd",
    "protected_area": "kaitseala",  # used for VP, PS, VK and anything unknown
    "conservation_area": "hoiuala",
    "natura_habitats": "Natura 2000 loodusala",
    "natura_birds": "Natura 2000 linnuala",
}
# kr_kaitseala.tyyp -> label. VP, PS and VK: meaning unknown, "kaitseala" (spec 08 §13.1).
PROTECTED_AREA_TYPES = {
    "KLKA": "looduskaitseala",
    "KMKA": "maastikukaitseala",
    "KRP": "rahvuspark",
    "KP": "kaitsealune park",
}
AREA_KINDS: frozenset[Kind] = frozenset(
    {
        "strict_zone",
        "limited_zone",
        "protected_area",
        "conservation_area",
        "natura_habitats",
        "natura_birds",
    }
)
ZONE_KINDS: frozenset[Kind] = frozenset({"strict_zone", "limited_zone"})
NATURA_KINDS: frozenset[Kind] = frozenset({"natura_habitats", "natura_birds"})
# The public area layers a compensation zone is compared with (spec 09 §5.2). Natura sites
# don't count: they say nothing about a zone.
LISTED_AREA_KINDS: frozenset[Kind] = frozenset(
    {"strict_zone", "limited_zone", "protected_area", "conservation_area"}
)
RELATION_ORDER: dict[Relation, int] = {"overlaps": 0, "borders": 1, "nearby": 2}
VALID_CONTRACT = "On kehtiv leping"

Box = tuple[float, float, float, float]  # minLon, minLat, maxLon, maxLat


# --- The query box --------------------------------------------------------------------------


def search_box(bounds: Box, radius_m: float) -> Box:
    """The land's bounds grown by ``radius_m`` on every side (metres to degrees at the box's
    middle latitude), rounded outward to 6 decimals. The same land always gives the same box,
    so the same request URLs, so the WFS cache serves a tool run and a later map request."""
    min_lon, min_lat, max_lon, max_lat = bounds
    lat0 = (min_lat + max_lat) / 2
    d_lat = radius_m / M_PER_DEG_LAT
    d_lon = radius_m / (M_PER_DEG_LON_AT_EQUATOR * math.cos(math.radians(lat0)))
    return (
        math.floor((min_lon - d_lon) * 1e6) / 1e6,
        math.floor((min_lat - d_lat) * 1e6) / 1e6,
        math.ceil((max_lon + d_lon) * 1e6) / 1e6,
        math.ceil((max_lat + d_lat) * 1e6) / 1e6,
    )


def bbox_filter(box: Box) -> str:
    """The CQL filter for a box. The numbers come from the cadastre's geometry, never from the
    user, and are written in a fixed float format, so nothing else can get into the filter."""
    if not all(math.isfinite(v) for v in box):
        raise ValueError(f"not a box: {box!r}")
    return "BBOX(shape,{:.6f},{:.6f},{:.6f},{:.6f},'EPSG:4326')".format(*box)


# --- Measuring --------------------------------------------------------------------------------


def to_local(geometry: BaseGeometry, lat0: float) -> BaseGeometry:
    """Lon/lat degrees -> local metres around latitude ``lat0`` (spec 08 §5.3)."""
    scale = (M_PER_DEG_LON_AT_EQUATOR * math.cos(math.radians(lat0)), M_PER_DEG_LAT)
    return shapely.transform(geometry, lambda coords: coords * scale)


@dataclass(frozen=True)
class Land:
    """The land in local metres, and the same land shrunk inward by the edge width."""

    shape: BaseGeometry
    inner: BaseGeometry

    @classmethod
    def of(cls, local: BaseGeometry, edge_m: float) -> Land:
        shapely.prepare(local)
        inner = local.buffer(-edge_m)
        shapely.prepare(inner)
        return cls(local, inner)

    @property
    def area_m2(self) -> float:
        return self.shape.area

    def reaches_into(self, feature: BaseGeometry) -> bool:
        """The feature (local metres) reaches more than the edge width into the land: it meets
        the shrunk land. Touching lines and slivers along the boundary don't."""
        return feature.intersects(self.inner)


@dataclass(frozen=True)
class Measure:
    relation: Relation
    distance_m: int  # rounded to 10 m; 0 when touching or overlapping
    overlap_m2: float  # 0 for points


def measure(land: Land, feature: BaseGeometry, radius_m: float, edge_m: float) -> Measure | None:
    """How a feature (in local metres) relates to the land; None when it is farther than
    ``radius_m`` (it was only in the box).

    ``overlaps``: it meets the land shrunk inward by ``edge_m``, i.e. it reaches more than
    ``edge_m`` into the land (a point: it lies in the shrunk land). ``borders``: not that, but
    within ``edge_m`` of the land: boundaries drawn along the same line touch, or overlap by
    slivers (docs/data-notes.md §6.3). ``nearby``: within ``radius_m``. Land narrower than
    twice the edge shrinks to nothing, so nothing overlaps it, it only borders.
    """
    distance = land.shape.distance(feature)
    if distance > radius_m:
        return None
    if land.reaches_into(feature):
        relation: Relation = "overlaps"
    elif distance <= edge_m:
        relation = "borders"
    else:
        relation = "nearby"
    overlap = land.shape.intersection(feature).area if distance == 0 else 0.0
    return Measure(relation, round(distance / 10) * 10, overlap)


def feature_shape(geometry: dict | None, lat0: float) -> BaseGeometry | None:
    """A service geometry (GeoJSON, EPSG:4326) in local metres, repaired by ``make_valid``;
    None, with a warning in the log, if it is missing, empty or still fails."""
    if not geometry:
        return None
    try:
        local = to_local(shapely.make_valid(shape(geometry)), lat0)
        if local.is_empty:
            return None
        shapely.prepare(local)
        return local
    except Exception as exc:  # noqa: BLE001 - shapely/GEOS errors vary; drop just this feature
        log.warning("protection_geometry_failed", extra={"fields": {"error": repr(exc)}})
        return None


def land_shape(geometry: dict) -> BaseGeometry | None:
    """The land's polygons (lon/lat), repaired; None when nothing with an area is left."""
    try:
        valid = shapely.make_valid(shape(geometry))
    except Exception as exc:  # noqa: BLE001 - as union_outline: the protection is optional
        log.warning("protection_land_failed", extra={"fields": {"error": repr(exc)}})
        return None
    polygons = [g for g in shapely.get_parts(valid) if g.geom_type in ("Polygon", "MultiPolygon")]
    land = shapely.union_all(polygons) if polygons else None
    return None if land is None or land.is_empty or land.area == 0 else land


# --- Fields of the species and compensation layers (spec 09 §5.2) ------------------------------

SPECIES_NAME = re.compile(r"^(?P<latin>.*\S)\s*\((?P<name>[^()]*\S[^()]*)\)$")
TAXON_CODE = re.compile(r"^\d+\s*")
OBSERVED_DAY = re.compile(r"^(\d{4})\.(\d{2})\.(\d{2})$")
OBSERVED_YEAR = re.compile(r"^\d{4}$")


def species_names(nimi: object) -> tuple[str | None, str | None]:
    """``nimi`` "Ficedula parva (väike-kärbsenäpp)" -> ("väike-kärbsenäpp", "Ficedula parva"):
    the Estonian name and the Latin one. Without brackets: the whole ``nimi`` and None."""
    if not isinstance(nimi, str) or not nimi.strip():
        return None, None
    nimi = nimi.strip()
    if m := SPECIES_NAME.match(nimi):
        return m["name"].strip(), m["latin"]
    return nimi, None


def taxon(tyyp: object) -> str | None:
    """``tyyp`` "424 Linnud" -> "linnud": the taxon group without its code, in lower case."""
    if not isinstance(tyyp, str):
        return None
    return TAXON_CODE.sub("", tyyp.strip()).strip().lower() or None


def observed(vaatluskpv: object) -> str | None:
    """``vaatluskpv`` "2022.04.19" -> "2022-04-19", "2009" -> "2009"; anything else None."""
    if not isinstance(vaatluskpv, str):
        return None
    value = vaatluskpv.strip()
    if m := OBSERVED_DAY.match(value):
        return "-".join(m.groups())
    return value if OBSERVED_YEAR.match(value) else None


def listed_share(zone: BaseGeometry, listed: BaseGeometry | None) -> float:
    """How much of a compensation zone (local metres) lies in the union of the public areas."""
    if listed is None or zone.area == 0:
        return 0.0
    return zone.intersection(listed).area / zone.area


# --- The lookup -------------------------------------------------------------------------------


@dataclass(frozen=True)
class Found:
    """A feature within the radius: as the service sent it, with its measure."""

    layer: Layer
    feature: dict
    measure: Measure
    # Compensation zones: at least PROTECTION_LISTED_AREA_SHARE of the zone lies in the public
    # areas found (spec 09 §5.2). None for every other kind.
    in_listed_area: bool | None = None

    @property
    def kind(self) -> Kind:
        return self.layer.kind

    @property
    def props(self) -> dict:
        return self.feature.get("properties") or {}

    @property
    def label(self) -> str:
        props = self.props
        if self.kind == "object":
            kind = props.get("tyyp")
            # "üksikpuu (puu)" -> "üksikpuu"
            if isinstance(kind, str) and kind.split(" (")[0].strip():
                return kind.split(" (")[0].strip()
        if self.kind == "protected_area":
            return PROTECTED_AREA_TYPES.get(props.get("tyyp"), LABELS["protected_area"])
        if self.kind == "species_site":
            return self.species or LABELS["species_site"]
        if self.kind == "compensation_zone":
            zone = props.get("voond_liik")
            if isinstance(zone, str) and zone.strip():
                return zone.strip().lower()
        return LABELS[self.kind]

    @property
    def name(self) -> str | None:
        """A species site's Estonian name, a compensation zone's "<scheme> <year>" ("Natura
        metsatoetus 2026"), else ``nimi``."""
        props = self.props
        if self.kind == "species_site":
            return self.species
        if self.kind == "compensation_zone":
            parts = [str(props[key]) for key in ("tyyp", "aasta") if props.get(key)]
            return " ".join(parts) or None
        return props.get("nimi")

    @property
    def code(self) -> str | None:
        """``kr_kood`` (Natura: ``rah_kood``). None for species sites and compensation zones:
        their codes name a record, not anything a reader could look up (spec 09 §6)."""
        if self.kind in ("species_site", "compensation_zone"):
            return None
        return self.props.get("rah_kood" if self.kind in NATURA_KINDS else "kr_kood")

    @property
    def species(self) -> str | None:
        return species_names(self.props.get("nimi"))[0]

    @property
    def species_latin(self) -> str | None:
        return species_names(self.props.get("nimi"))[1]


@dataclass(frozen=True)
class Protection:
    """What the lookup found within the radius, in ``LAYERS`` order."""

    found: tuple[Found, ...]
    land_m2: float
    fetched_at: datetime
    # By ``id``, from everything the box returned: a zone's kaitseala (``ala_id``) and an
    # object zone's object may lie outside the radius, or be cut off in the model summary.
    area_names: dict[object, str]
    object_names: dict[object, str]

    def overlap_pct(self, found: Found) -> float:
        return round(100 * found.measure.overlap_m2 / self.land_m2, 1)

    def zone_area(self, found: Found) -> str | None:
        """A zone's kaitseala (by its ``ala_id``), an object zone's object; else None."""
        ala_id = found.props.get("ala_id")
        if found.kind in ZONE_KINDS:
            return self.area_names.get(ala_id)
        if found.kind == "object_zone":
            return self.object_names.get(ala_id)
        return None


async def fetch_layers(box: Box, deps: ToolDeps) -> list[WfsResult]:
    """Every layer's features in the box, all at once, in ``LAYERS`` order. Raises WfsError
    when any layer fails."""
    cql = bbox_filter(box)
    url = deps.settings.eelis_wfs_url
    return await asyncio.gather(
        *(deps.wfs.get_features(url, layer.type_name, cql_filter=cql) for layer in LAYERS)
    )


async def lookup(land_geometry: dict, deps: ToolDeps) -> Protection | None:
    """What is protected within ``PROTECTION_RADIUS_M`` of the land (a GeoJSON Polygon or
    MultiPolygon in EPSG:4326). None when the land has no area. Raises WfsError when the
    service fails, never returns a partial result."""
    land84 = land_shape(land_geometry)
    if land84 is None:
        return None
    settings = deps.settings
    radius, edge = settings.protection_radius_m, settings.protection_edge_m
    results = await fetch_layers(search_box(land84.bounds, radius), deps)

    lat0 = (land84.bounds[1] + land84.bounds[3]) / 2
    land = Land.of(to_local(land84, lat0), edge)
    found: list[Found] = []
    shapes: list[BaseGeometry] = []  # each found feature in local metres
    names: dict[str, dict[object, str]] = {}
    for layer, result in zip(LAYERS, results, strict=True):
        names[layer.name] = {
            (f.get("properties") or {}).get("id"): (f.get("properties") or {}).get("nimi")
            for f in result.features
        }
        for feature in result.features:
            local = feature_shape(feature.get("geometry"), lat0)
            if local is None:
                continue
            if (m := measure(land, local, radius, edge)) is not None:
                found.append(Found(layer, feature, m))
                shapes.append(local)

    # Compensation zones in a public area, or not (spec 09 §5.2). An area containing a zone is
    # never farther from the land than the zone, so it is among the found.
    listed = [g for f, g in zip(found, shapes, strict=True) if f.kind in LISTED_AREA_KINDS]
    listed_union = shapely.union_all(listed) if listed else None
    share = settings.protection_listed_area_share
    found = [
        replace(f, in_listed_area=listed_share(g, listed_union) >= share)
        if f.kind == "compensation_zone"
        else f
        for f, g in zip(found, shapes, strict=True)
    ]
    return Protection(
        found=tuple(found),
        land_m2=land.area_m2,
        fetched_at=min(r.fetched_at for r in results),
        area_names=names["kr_kaitseala"],
        object_names=names["kr_yksikobjektid"],
    )


async def for_tool(land_geometry: dict | None, deps: ToolDeps) -> tuple[dict | None, bool]:
    """``protection`` for a tool's result (spec 08 §6): the summary, ``unavailable()`` when the
    service failed (the tool itself still succeeds), or None when the land has no area. The
    flag is true when something lies within the radius: the tool then cites EELIS."""
    if not land_geometry:
        return None, False
    try:
        found = await lookup(land_geometry, deps)
    except WfsError:
        return unavailable(), False
    if found is None:
        return None, False
    return summary(found, deps.settings), bool(found.found)


# --- For the model (spec 08 §5.4) --------------------------------------------------------------


def summary(protection: Protection, settings: Settings) -> dict:
    """The compact result for Claude: areas, key habitat counts, protected objects, forest
    compensation zones and protected species. Never geometry, ``sys_id``, ``id``,
    ``versioon``, ``aluskaart``, ``liik_id`` or a species site's ``kr_kood``."""
    areas = sorted((f for f in protection.found if f.kind in AREA_KINDS), key=area_order)
    objects = object_entries(protection)
    max_areas, max_objects = settings.max_protection_areas, settings.max_protection_objects
    zones = [f for f in protection.found if f.kind == "compensation_zone"]
    zones_on_land = sorted(
        (f for f in zones if f.measure.relation == "overlaps"), key=lambda f: -f.measure.overlap_m2
    )
    species, species_nearby = species_entries(protection)
    max_species = settings.max_protection_species
    return {
        "radius_m": settings.protection_radius_m,
        "areas": [area_entry(protection, f) for f in areas[:max_areas]],
        "areas_truncated": len(areas) > max_areas,
        "key_habitats": key_habitats(protection),
        "objects": objects[:max_objects],
        "objects_truncated": len(objects) > max_objects,
        # Only the ones on the land: the others lie on neighbours' units (spec 09 §6)
        "compensation_zones": [
            compensation_entry(protection, f) for f in zones_on_land[:max_areas]
        ],
        "compensation_zones_nearby": len(zones) - len(zones_on_land),
        "species": species[:max_species],
        "species_truncated": len(species) > max_species,
        "species_nearby": species_nearby,
        "source": SOURCE,
        "fetched_at": utc_timestamp(protection.fetched_at),
    }


def unavailable() -> dict:
    """``protection`` when the service failed: the tool itself still succeeds."""
    return {
        "error": "service_unavailable",
        "message": "The nature information service (EELIS) did not respond.",
        "source": SOURCE,
    }


def area_order(found: Found) -> tuple:
    """Overlapping first (largest share first), then bordering, then nearby (closest first)."""
    m = found.measure
    first = -m.overlap_m2 if m.relation == "overlaps" else m.distance_m
    return (RELATION_ORDER[m.relation], first, -m.overlap_m2, found.props.get("nimi") or "")


def area_entry(protection: Protection, found: Found) -> dict:
    m = found.measure
    entry: dict = {"type": found.label}
    if found.kind == "strict_zone":
        entry["zone"] = found.layer.zone
    entry["name"] = found.props.get("nimi")
    entry["code"] = found.code
    if found.kind in ZONE_KINDS:
        entry["protected_area"] = protection.zone_area(found)
    entry |= {
        "relation": m.relation,
        "overlap_pct": protection.overlap_pct(found),
        "overlap_ha": round(m.overlap_m2 / 10_000, 2),
        "distance_m": m.distance_m,
    }
    return entry


def key_habitats(protection: Protection) -> dict:
    """Counts only: a state forest can have dozens. ``borders`` counts as nearby."""
    habitats = [f for f in protection.found if f.kind == "key_habitat"]
    overlapping = [f for f in habitats if f.measure.relation == "overlaps"]
    return {
        "overlaps": len(overlapping),
        "overlap_ha": round(sum(f.measure.overlap_m2 for f in overlapping) / 10_000, 2),
        "nearby": len(habitats) - len(overlapping),
        "with_contract": sum(1 for f in overlapping if f.props.get("staatus") == VALID_CONTRACT),
    }


def object_entries(protection: Protection) -> list[dict]:
    """Protected objects within the radius, closest first. ``land_in_zone``: the object's zone
    (the object zone whose ``ala_id`` is the object's ``id``) overlaps the land. A zone whose
    object is not within the radius is listed on its own."""
    objects = [f for f in protection.found if f.kind == "object"]
    zones = [f for f in protection.found if f.kind == "object_zone"]
    object_ids = {f.props.get("id") for f in objects}
    overlapping_zones = {f.props.get("ala_id") for f in zones if f.measure.relation == "overlaps"}
    listed = objects + [f for f in zones if f.props.get("ala_id") not in object_ids]
    listed.sort(key=lambda f: (f.measure.distance_m, f.props.get("nimi") or ""))
    return [
        {
            "type": f.label,
            "name": f.props.get("nimi"),
            "relation": f.measure.relation,
            "distance_m": f.measure.distance_m,
            "land_in_zone": (
                f.props.get("id") in overlapping_zones
                if f.kind == "object"
                else f.measure.relation == "overlaps"
            ),
        }
        for f in listed
    ]


def compensation_entry(protection: Protection, found: Found) -> dict:
    props, m = found.props, found.measure
    return {
        "zone": found.label,
        "scheme": props.get("tyyp"),
        "area_type": props.get("ala_tyyp"),
        "year": props.get("aasta"),
        "overlap_pct": protection.overlap_pct(found),
        "overlap_ha": round(m.overlap_m2 / 10_000, 2),
        "in_listed_area": found.in_listed_area,
    }


def species_entries(protection: Protection) -> tuple[list[dict], int]:
    """One entry per species with a site on the land: its largest share and its latest
    observation, largest share first. And how many species have sites only nearby (or
    bordering). A species is known by its Latin name, else its Estonian one; several species
    can share one site, one species can have several sites (spec 09 §6)."""
    sites = [f for f in protection.found if f.kind == "species_site"]
    on_land: dict[str, dict] = {}
    for site in sites:
        if site.measure.relation != "overlaps":
            continue
        pct, seen = protection.overlap_pct(site), observed(site.props.get("vaatluskpv"))
        entry = on_land.setdefault(
            species_key(site),
            {
                "species": site.label,
                "species_latin": site.species_latin,
                "group": site.layer.group,
                "taxon": taxon(site.props.get("tyyp")),
                "overlap_pct": pct,
                "observed": seen,
            },
        )
        entry["overlap_pct"] = max(entry["overlap_pct"], pct)
        if seen is not None and (entry["observed"] is None or seen > entry["observed"]):
            entry["observed"] = seen  # "2022-04-19" and "2009" compare right as text
    nearby = {species_key(f) for f in sites if f.measure.relation != "overlaps"} - set(on_land)
    entries = sorted(on_land.values(), key=lambda e: (-e["overlap_pct"], e["species"]))
    return entries, len(nearby)


def species_key(site: Found) -> str:
    return site.species_latin or site.label


# --- For the map (spec 08 §5.5) -----------------------------------------------------------------


def map_features(protection: Protection) -> dict:
    """Every feature within the radius as one FeatureCollection, geometry as the service sent
    it (not cut), with allow-listed properties; ``features`` is empty when nothing is near."""
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": f.feature.get("geometry"),
                "properties": map_properties(protection, f),
            }
            for f in protection.found
        ],
    }


def map_properties(protection: Protection, found: Found) -> dict:
    props, m = found.props, found.measure
    optional = {
        "code": found.code,
        "manager": props.get("valitseja"),
        "zone": found.layer.zone,
        "protected_area": protection.zone_area(found),
        "contract": (
            props.get("staatus") == VALID_CONTRACT if found.kind == "key_habitat" else None
        ),
        "habitat_type": props.get("veptyyp") if found.kind == "key_habitat" else None,
        "zone_width_m": props.get("voond_ulat") if found.kind == "object_zone" else None,
    }
    if found.kind == "species_site":  # spec 09 §7.1
        optional |= {
            "species_latin": found.species_latin,
            "taxon": taxon(props.get("tyyp")),
            "observed": observed(props.get("vaatluskpv")),
        }
    if found.kind == "compensation_zone":
        optional |= {"area_type": props.get("ala_tyyp"), "in_listed_area": found.in_listed_area}
    return {
        "kind": found.kind,
        "label": found.label,
        "name": found.name,
        **{key: value for key, value in optional.items() if value is not None},
        "relation": m.relation,
        "distance_m": m.distance_m,
        "overlap_pct": protection.overlap_pct(found),
    }
