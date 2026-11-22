"""Valid forest notifications (metsateatised) on a piece of land, from the forest register's
``metsaregister:teatis`` layer (spec 13 §5).

Not a tool of its own: ``get_cadastral_unit`` and ``get_property`` add ``summary`` to their
results, and the map endpoints send ``map_features``. Layer and fields: docs/data-notes.md §7.

The land is a unit's outline or a property's outer boundary (GeoJSON, EPSG:4326). The layer is
asked for the rows in the land's bounding box (no radius), and a row counts when its polygon
reaches more than ``PROTECTION_EDGE_M`` into the land: the polygons are stand shapes that
follow the unit boundaries, so neighbours' rows touch the land. The rows are found by shape,
not by ``katastri_nr``, which is the number a notification was filed for and may belong to a
unit that has since been split or merged (§7.2). Measuring reuses protection's helpers.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime
from typing import Literal
from zoneinfo import ZoneInfo

from shapely.geometry.base import BaseGeometry

from app.config import Settings
from app.tools import forest_stands, protection
from app.tools.base import Citation, ToolDeps, round_ha, to_date, utc_timestamp
from app.tools.protection import Land, feature_shape, land_shape, to_local
from app.wfs.client import WfsError

LAYER = "metsaregister:teatis"
SOURCE = forest_stands.SOURCE  # "Keskkonnaagentuur, metsaregister"
CITATION = Citation(SOURCE)  # no detail: notifications are filed day by day
# The fields asked for (``propertyName``): never the decision text (``otsuse_pohjendus``,
# spec 13 §4), nor the owner's property name.
FIELDS = (
    "shape",
    "teatise_nr",
    "katastri_nr",
    "kvartali_nr",
    "eraldise_nr",
    "pindala",
    "too_kood",
    "raiutav_maht",
    "otsus_kinnitatud_kp",
    "kehtiv_kuni",
)
ESTONIAN_TIME = ZoneInfo("Europe/Tallinn")

Group = Literal["clear_cut", "regeneration", "tending", "other"]  # the legend groups (§8.3)

# too_kood -> (Estonian name, legend group). The register has no code list for them; the
# meanings come from the decision texts and the shapes (spec 13 §3). Unknown: the code, "other".
WORK_TYPES: dict[str, tuple[str, Group]] = {
    "LR": ("lageraie", "clear_cut"),
    "AR": ("aegjärkne raie", "regeneration"),
    "HL": ("häilraie", "regeneration"),
    "VE": ("veeriraie", "regeneration"),
    "VR": ("valikraie", "regeneration"),
    "HR": ("harvendusraie", "tending"),
    "SR": ("sanitaarraie", "tending"),
    "KR": ("kujundusraie", "other"),
    "TR": ("trassiraie", "other"),
    "RD": ("raadamine", "other"),
}


@dataclass(frozen=True)
class Notification:
    """One row on the land: one stand's work (spec 13 §5.2), and its polygon as sent."""

    number: str | None
    cadastral_id: str | None  # the unit of the land it lies on (a property's: overlaps most)
    filed_for: str | None  # ``katastri_nr`` when it differs from ``cadastral_id``
    stand: str | None  # "HA160-15", "7"; None for stand number 0 or none
    work_code: str | None
    work_type: str | None
    group: Group
    area_ha: float | None
    volume_m3: int | None
    decided: str | None  # ISO date in Estonian time
    valid_until: str | None  # ISO date
    geometry: dict
    order: tuple  # by cadastral number, stand (quarter, number; none last), number

    def entry(self) -> dict:
        """§5.2's keys; ``filed_for`` only when set. No ``work_code`` (the model gets names)."""
        entry: dict = {"number": self.number, "cadastral_id": self.cadastral_id}
        if self.filed_for is not None:
            entry["filed_for"] = self.filed_for
        return entry | {
            "stand": self.stand,
            "work_type": self.work_type,
            "area_ha": self.area_ha,
            "volume_m3": self.volume_m3,
            "decided": self.decided,
            "valid_until": self.valid_until,
        }


@dataclass(frozen=True)
class Notifications:
    """The valid notifications on the land, in order."""

    items: tuple[Notification, ...]
    fetched_at: datetime


# --- One row --------------------------------------------------------------------------------


def work_type(code: object) -> tuple[str | None, Group]:
    """``LR`` -> ("lageraie", "clear_cut"); an unknown code -> (the code, "other")."""
    if not isinstance(code, str) or not code.strip():
        return None, "other"
    code = code.strip()
    return WORK_TYPES.get(code, (code, "other"))


def stand_of(quarter: object, number: object) -> str | None:
    """The stand's name as the stand tools give it; None when the number is 0 or missing (a
    trassiraie strip has no stand). Numbers of 900 and up are shown as given (spec 13 §13.3)."""
    if number in (None, "", 0, "0"):
        return None
    return forest_stands.stand_name(quarter, number)


def decided_date(value: object) -> str | None:
    """``2026-11-17T22:42:42.745Z`` -> ``2026-11-18``: the decision's date in Estonian time.
    A value that is not a timestamp: its date part as given, if any."""
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        return to_date(value)
    if moment.tzinfo is None:
        return moment.date().isoformat()
    return moment.astimezone(ESTONIAN_TIME).date().isoformat()


def whole_m3(value: object) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return round(value)


def stand_order(quarter: object, number: object) -> tuple:
    """Stands by quarter, then number; rows without a stand last."""
    if not isinstance(number, int) or number == 0:
        return (1, "", 0)
    return (0, quarter if isinstance(quarter, str) else "", number)


def notification(feature: dict, cadastral_id: str | None) -> Notification:
    """A service row as §5.2's notification, on the unit ``cadastral_id``."""
    props = feature.get("properties") or {}
    filed_for = props.get("katastri_nr")
    name, group = work_type(props.get("too_kood"))
    number = props.get("teatise_nr")
    number = str(number) if number not in (None, "") else None
    quarter, stand_nr = props.get("kvartali_nr"), props.get("eraldise_nr")
    cadastral_id = cadastral_id or filed_for
    return Notification(
        number=number,
        cadastral_id=cadastral_id,
        filed_for=filed_for if filed_for and filed_for != cadastral_id else None,
        stand=stand_of(quarter, stand_nr),
        work_code=props.get("too_kood"),
        work_type=name,
        group=group,
        area_ha=round_ha(props.get("pindala")),
        volume_m3=whole_m3(props.get("raiutav_maht")),
        decided=decided_date(props.get("otsus_kinnitatud_kp")),
        valid_until=to_date(props.get("kehtiv_kuni")),
        geometry=feature.get("geometry"),
        order=(cadastral_id or "", *stand_order(quarter, stand_nr), number or ""),
    )


def still_valid(valid_until: str | None, today: date) -> bool:
    """Valid through ``valid_until`` (included). A row without a date: kept (the layer holds
    only valid notifications); one valid until yesterday: dropped, should the layer lag."""
    return valid_until is None or valid_until >= today.isoformat()


# --- The lookup -------------------------------------------------------------------------------


@dataclass(frozen=True)
class UnitShape:
    cadastral_id: str
    shape: BaseGeometry  # local metres


def unit_shapes(units: Sequence[dict], lat0: float) -> list[UnitShape]:
    """The land's units (cadastre features) in local metres, those with an outline."""
    shapes = []
    for unit in units:
        cadastral_id = (unit.get("properties") or {}).get("tunnus")
        outline = land_shape(unit["geometry"]) if unit.get("geometry") else None
        if cadastral_id and outline is not None:
            shapes.append(UnitShape(cadastral_id, to_local(outline, lat0)))
    return shapes


def unit_of(row: BaseGeometry, units: list[UnitShape]) -> str | None:
    """The unit the row overlaps most; the only one without measuring."""
    if len(units) == 1:
        return units[0].cadastral_id
    best = max(units, key=lambda u: u.shape.intersection(row).area, default=None)
    return best.cadastral_id if best is not None else None


async def lookup(
    land_geometry: dict, units: Sequence[dict], deps: ToolDeps
) -> Notifications | None:
    """The valid notifications that reach more than ``PROTECTION_EDGE_M`` into the land (a
    GeoJSON Polygon or MultiPolygon in EPSG:4326). ``units`` are the land's cadastral units
    (cadastre features with ``tunnus`` and geometry): the unit itself, or a property's units.
    None when the land has no area. Raises WfsError when the service fails."""
    land84 = land_shape(land_geometry)
    if land84 is None:
        return None
    box = protection.search_box(land84.bounds, 0)
    result = await deps.wfs.get_features(
        deps.settings.forest_wfs_url,
        LAYER,
        cql_filter=protection.bbox_filter(box),
        property_names=FIELDS,
    )

    lat0 = (land84.bounds[1] + land84.bounds[3]) / 2
    land = Land.of(to_local(land84, lat0), deps.settings.protection_edge_m)
    shapes = unit_shapes(units, lat0)
    today = forest_stands.today_utc()
    found = []
    for feature in result.features:
        local = feature_shape(feature.get("geometry"), lat0)
        if local is None or not land.reaches_into(local):
            continue
        row = notification(feature, unit_of(local, shapes))
        if still_valid(row.valid_until, today):
            found.append(row)
    found.sort(key=lambda n: n.order)
    return Notifications(tuple(found), result.fetched_at)


async def for_tool(
    land_geometry: dict | None, units: Sequence[dict], deps: ToolDeps
) -> tuple[dict | None, bool]:
    """``notifications`` for a tool's result (spec 13 §6): the summary, ``unavailable()`` when
    the service failed (the tool itself still succeeds), or None when the land has no area.
    The flag is true when at least one was found: the tool then cites the forest register."""
    if not land_geometry:
        return None, False
    try:
        found = await lookup(land_geometry, units, deps)
    except WfsError:
        return unavailable(), False
    if found is None:
        return None, False
    return summary(found, deps.settings), bool(found.items)


def citations(own: Citation, notified: bool, protected: bool) -> tuple[Citation, ...]:
    """A unit or property tool's citations: its own (the cadastre's), then the forest
    register's when notifications were found, then EELIS's when protection was (spec 13
    §6.3)."""
    return (
        own,
        *((CITATION,) if notified else ()),
        *((protection.CITATION,) if protected else ()),
    )


# --- For the model (spec 13 §5.3) ---------------------------------------------------------------


def summary(found: Notifications, settings: Settings) -> dict:
    """The compact result for Claude: totals over every row, by work type, the validity range
    and at most ``MAX_NOTIFICATIONS`` items. Never geometry, ``work_code``, ``sys_id``, the
    decision or its text."""
    items = found.items
    by_type: dict[str | None, list[Notification]] = {}
    for item in items:
        by_type.setdefault(item.work_type, []).append(item)
    work_types = [
        {"work_type": name, "count": len(rows), "area_ha": area_sum(rows)}
        for name, rows in by_type.items()
    ]
    work_types.sort(key=lambda e: (-e["area_ha"], e["work_type"] or ""))
    dates = sorted(item.valid_until for item in items if item.valid_until)
    cap = settings.max_notifications
    return {
        "count": len(items),
        "area_ha": area_sum(items),
        "volume_m3": sum(item.volume_m3 for item in items if item.volume_m3 is not None),
        "volume_missing": sum(1 for item in items if item.volume_m3 is None),
        "by_work_type": work_types,
        "valid_until": {"first": dates[0], "last": dates[-1]} if dates else None,
        "items": [item.entry() for item in items[:cap]],
        "items_truncated": len(items) > cap,
        "source": SOURCE,
        "fetched_at": utc_timestamp(found.fetched_at),
    }


def area_sum(rows: Sequence[Notification]) -> float:
    return round(sum(row.area_ha or 0 for row in rows), 2)


def unavailable() -> dict:
    """``notifications`` when the service failed: the tool itself still succeeds."""
    return {
        "error": "service_unavailable",
        "message": "The forest register service did not respond.",
        "source": SOURCE,
    }


# --- For the map (spec 13 §5.4) -----------------------------------------------------------------


def map_features(found: Notifications) -> dict:
    """Every notification on the land as one FeatureCollection, each polygon as the service
    sent it, with §5.2's keys and its legend ``group``; empty when there are none."""
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": item.geometry,
                "properties": item.entry() | {"work_code": item.work_code, "group": item.group},
            }
            for item in found.items
        ],
    }
