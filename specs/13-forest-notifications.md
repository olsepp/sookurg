# Spec 13: Forest notifications (metsateatised) on the map and in answers

> Thirteenth step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Builds on
> [spec 08](08-nature-protection.md) (a layer the map loads itself, a summary in the unit and
> property results) and idea 4 of [docs/future-ideas.md](../docs/future-ideas.md).
> Goal: a forest owner, or someone looking at land, sees which stands have a valid forest
> notification, of what kind and until when, on the map and in the bot's answers.

## 1. Goal

Mari asks "Räägi kinnistust 855106". The answer has today's summary plus one or two sentences:
the property has 6 valid forest notifications, all on unit 86301:004:0446: two for lageraie
(stands 3 and 7, 1,42 ha), two for sanitaarraie, one for harvendusraie and one for aegjärkne
raie, 6,53 ha in all, valid until 12–13 October 2028. She opens the map. The new
"Metsateatised" checkbox, under "Eraldised", is off. She ticks it, and the six stands are
hatched, with a legend underneath. She clicks stand 7, and its popup ends with "Metsateatis: lageraie, kehtib
12.10.2028-ni".

Jaan looks at unit 21401:001:0123. It has no valid notification. The bot says nothing about
notifications, and the checkbox says "Kehtivaid pole".

Mari then asks "Kas eraldisel 2 on raieteatis?". The bot answers from the summary it already
has: a harvendusraie notification for 2,77 ha, valid until 13.10.2028. The register gives no
volume for it.

## 2. Scope

### In
- Data findings in `docs/data-notes.md`, with fixtures (§4).
- A notification lookup in the backend from `metsaregister:teatis`: every valid notification
  **that lies on the land shown**, one unit or a whole property. It is found by its shape, not
  by the cadastral number it was filed for, so notifications filed before a unit was split or
  merged are found too (§5).
- `get_cadastral_unit` and `get_property` include a notification summary in their result, and
  cite the forest register (§6).
- Two map endpoints for the notification layer of a unit and of a property (§7).
- Map: a "Metsateatised" checkbox and layer, loaded when the map gets a unit or a property,
  **off until the user ticks it**; a legend; a popup; a line in the stand popup (§8).
- Only valid notifications, never expired ones (§5.1).
- System prompt rules and glossary (§10).
- Docs (§12).

### Out
- **Old notifications** (`teatis_arhiiv`, 821,576 rows): what was notified on the land before.
  A later spec can add history on request.
- **Raadamise teatised** (`raadatud_metsateatised`): the layer answers 401 (not public). Clearing
  notifications that are in `teatis` (work type RD, §3) are in.
- **Search across land** ("which properties in Tõrva vald have a valid clear-cut
  notification?"): needs a spatial filter, and the layer has no county or municipality.
- **The decision's text** (`otsuse_pohjendus`): not fetched and never shown (§4).
- **Notifications in the stand tools' results** (`list_forest_stands`, `get_stand_composition`):
  the unit and property summary lists them by stand, which is enough for the bot to connect them.
- Notifications in the search scope.
- Filing a notification, or saying whether one would be approved.

## 3. Terms

A **forest notification** (metsateatis) is filed with Keskkonnaamet before most fellings. A
valid one lets the work be done until its `kehtiv_kuni` date. In code: `notification`. In the UI:
"Metsateatis", plural "Metsateatised".

**Work types** (`too_kood`). The register has no code list for them (no `kl_*` layer, §4). The
meanings come from the decision texts and the shapes, so we keep our own table:

| `too_kood` | Estonian | What it is | Valid rows (2026-11-22) | Legend group (§8.3) |
| --- | --- | --- | --- | --- |
| `LR` | lageraie | clear-cut | 68,839 | Lageraie |
| `AR` | aegjärkne raie | shelterwood felling (a turberaie) | 4,040 | Muu uuendusraie |
| `HL` | häilraie | gap felling (a turberaie) | 221 | Muu uuendusraie |
| `VE` | veeriraie | strip felling (a turberaie) | 358 | Muu uuendusraie |
| `VR` | valikraie | selection felling | 363 | Muu uuendusraie |
| `HR` | harvendusraie | thinning | 47,448 | Hooldusraie |
| `SR` | sanitaarraie | sanitary felling | 17,941 | Hooldusraie |
| `KR` | kujundusraie | shaping felling (landscape, habitat) | 6,701 | Muu |
| `TR` | trassiraie | clearing a strip for a line or route | 1,628 | Muu |
| `RD` | raadamine | clearing forest land for another use | 5,256 | Muu |

These ten add up to all 152,795 valid rows. An unknown code is shown as the code itself, in
the "Muu" group.

## 4. What the data supports

Checked against the live forest register WFS on 2026-11-22. T1 moves this into
`docs/data-notes.md` (new §7) and saves fixtures.

- **Layer:** `metsaregister:teatis` on the forest register service (`FOREST_WFS_URL`), 152,795
  rows. It holds **only valid notifications**: the earliest `kehtiv_kuni` was 2026-11-25, three
  days ahead. In a sample of 5,000 rows, `otsus` was `JAH` in every one.
- **Filter by shape, not by number.** `katastri_nr` is always filled, and
  `katastri_nr IN (…)` works, but it is the number the notification **was filed for**:
  - **About 1 % of units with a notification are no longer in the cadastre** (6 of 600 checked),
    as they have been split or merged since. Their land now has other numbers. For example, the
    5 notifications of 65402:002:0100 lie in today's unit 66801:001:2757 (property 26056050).
    Filtering that property by number finds 0, and by shape finds 5.
  - **`kinnistu_nr` is empty in 52,871 rows (35 %)**, all of them in state forest (rows with a
    quarter), so it can't be used either.
  - A spatial filter works on the geometry field `shape`, like EELIS:
    `BBOX(shape,minLon,minLat,maxLon,maxLat,'EPSG:4326')`, in about 0.2 s.
  - **Neighbours' notifications touch the land:** their polygons are stand shapes, which follow
    the unit boundaries. Property 855106's bounding box holds 66 rows. 6 reach into the land,
    7 more only touch its boundary, and the rest lie outside. Protection's 5 m edge (spec 08
    §5.3) separates them: keeping only rows that reach more than 5 m into the land gives
    exactly the 6 on the property. On 18803:003:0119 it gives the same 13 as the number
    filter, and on property 26056050 the 5 above.
- **One row is one stand's work.** `teatise_nr` is unique per row (`50001248681`). An owner who
  files for several stands at once gets consecutive numbers. A stand can have two rows (12
  stands in 5,000 rows): e.g. thinning and sanitary felling.
- **The shape is the stand's.** On 45 rows of three units (LR, SR, HR, AR), the polygon matched
  the stand's exactly (IoU 1.00), and no two rows overlapped. Exceptions:
  - `KR` can be a small part of a stand (5–12 % of it, e.g. 27701:005:0680).
  - `TR` strips are 3–30 m wide and have **stand number 0** (720 rows in all have 0).
  - **4,557 rows have a stand number of 900 or more**, 3,912 of them `RD` (e.g. 902, 905). No
    current stand has these numbers.
  - After a new inventory, the stand numbers may no longer match.

  So the map draws the notification's own polygon, never the stand's, and a stand popup finds
  notifications by where the user clicked, not by stand number (§8.4).
- **Fields:**

  | Field | Meaning | Example | Notes |
  | --- | --- | --- | --- |
  | `teatise_nr` | notification number | `50001248681` | string |
  | `katastri_nr` | cadastral number | `86301:004:0446` | the filter field |
  | `kvartali_nr`, `eraldise_nr` | quarter, stand number | `HA160`, `15` | as in `eraldis`. Private land: no quarter. 0: no stand |
  | `pindala` | area | `0.58` | ha |
  | `too_kood` | work type | `LR` | §3 |
  | `raiutav_maht` | volume to fell | `398` | m³. **Empty in 35,857 rows (23 %)**, e.g. all six on 855106 |
  | `otsus_kinnitatud_kp` | decision time | `2026-10-13T08:39:41.678Z` | UTC timestamp |
  | `kehtiv_kuni` | valid until | `2028-10-12Z` | date. **Always 24 months after the decision** in the sample |
  | `otsus` | decision | `JAH` | always `JAH` here, not used |
  | `otsuse_pohjendus` | decision text | | **not fetched**, see below |
  | `kinnistu_nr`, `kinnistu_nimetus`, `metskond` | | | not used |
  | `sys_id` | | | not used |

- **The decision text is left out.** It averages 1.3 KB of mostly boilerplate per row (the law
  paragraph, how to appeal, the nesting season), and about 12 % of rows carry a warning such as
  "Hoiatus! Tööala kattub kaitstava loodusobjektiga: II kategooria kaitsealune liik: Tetrao
  urogallus (metsis)". The app does not show category I and II species sites (spec 09), so it
  does not show them through this text either. The request lists its fields
  (`propertyName=shape,teatise_nr,…`): property 855106's response shrinks from 15 KB to 5.5 KB.
- **Speed:** one unit (13 rows) answers in about 0.6 s; 26 rows with geometry are 62 KB without
  the field list.
- **Samples** (for fixtures):

  | Sample | What it shows |
  | --- | --- |
  | property 855106 "Abrami" (Lääneranna vald): 86301:004:0445, `…0446`, `…0447` | private, no quarters; 6 rows, all on `0446` (LR ×2, SR ×2, AR, HR), no volumes; the other two units have none |
  | 18803:003:0119 (state, Põhja-Pärnumaa vald) | 13 LR rows with quarters (`HA160-15`) and volumes; `kinnistu_nr` empty |
  | 27701:005:0680 (state, Rapla vald) | KR rows covering part of a stand, and rows whose stand number matches no current stand |
  | property 26056050: unit 66801:001:2757 | 5 rows filed for the former unit 65402:002:0100 |
  | one TR row (stand 0) and one RD row (stand 90x) | T1 picks them |
  | 21401:001:0123, property 149838, 10501:001:0003, property 641740 | no notifications. The existing samples stay valid |

## 5. Notification lookup

A module `tools/notifications.py`, used by the two tools (§6) and the two endpoints (§7). Like
protection, it is not a tool of its own.

### 5.1 Query
- **The land:** as for protection (spec 08 §5.2): one unit's outline, or the property's outer
  boundary (`union_outline`, as the `property` map event). For a property, the unit outlines
  are also kept, to tell which unit a notification lies on (§5.2).
- One request through `WfsClient.get_features`: layer `metsaregister:teatis`,
  `cql_filter = BBOX(shape,minLon,minLat,maxLon,maxLat,'EPSG:4326')` with the land's bounding
  box, **without a radius**, rounded outward to 6 decimals. `propertyName` = `shape` and the
  used fields of §4.
- **CQL safety:** the numbers come from the cadastre's geometry, never from the user, written
  with a fixed float format (`f"{x:.6f}"`), as in protection.
- **The same land gives the same URL:** the tool and the later map request share one function,
  so the map request hits the WFS cache.
- **On the land:** a row is kept when its polygon reaches more than `PROTECTION_EDGE_M` (5 m)
  into the land, i.e. it meets the land shrunk inward by 5 m, measured in local metres as
  protection does (§4). Reuse protection's projection and `make_valid` handling rather than
  copying them. Rows that only touch or lie outside are dropped.
- Rows whose `kehtiv_kuni` is before today (`today_utc()`, as the stand tools use) are dropped,
  in case the layer lags a day.
- A failed request raises `WfsError`. The caller decides what that means (§6, §7).

### 5.2 One notification
Each row becomes:

| Key | From | Notes |
| --- | --- | --- |
| `number` | `teatise_nr` | |
| `cadastral_id` | the land | the shown unit, or the property's unit it overlaps most |
| `filed_for` | `katastri_nr` | only when it differs from `cadastral_id` (a former unit number) |
| `stand` | `kvartali_nr`, `eraldise_nr` | `forest_stands.stand_name` (`HA160-15`, `7`). `null` when the number is 0 or empty |
| `work_code` | `too_kood` | |
| `work_type` | §3's Estonian name | the code when unknown |
| `area_ha` | `pindala` | 2 decimals |
| `volume_m3` | `raiutav_maht` | whole m³, or `null` |
| `decided` | `otsus_kinnitatud_kp` | ISO date, in Estonian time (`Europe/Tallinn`) |
| `valid_until` | `kehtiv_kuni` | ISO date |

Order: by cadastral number, then stand (quarter, then number; no stand last), then number.

### 5.3 Result for the model
Added as `notifications` to the results of `get_cadastral_unit` and `get_property`:

```jsonc
"notifications": {
  "count": 6,
  "area_ha": 6.53,
  "volume_m3": 0,           // sum of the known volumes
  "volume_missing": 6,      // rows without a volume
  "by_work_type": [         // largest area first
    { "work_type": "harvendusraie", "count": 1, "area_ha": 2.77 },
    { "work_type": "sanitaarraie", "count": 2, "area_ha": 2.05 },
    { "work_type": "lageraie", "count": 2, "area_ha": 1.42 },
    { "work_type": "aegjärkne raie", "count": 1, "area_ha": 0.29 }
  ],
  "valid_until": { "first": "2028-10-12", "last": "2028-10-13" },
  "items": [
    { "number": "50001248941", "cadastral_id": "86301:004:0446", "stand": "2",
      "work_type": "harvendusraie", "area_ha": 2.77, "volume_m3": null,
      "decided": "2026-10-14", "valid_until": "2028-10-13" },
    …
  ],
  "items_truncated": false,
  "source": "Keskkonnaagentuur, metsaregister",
  "fetched_at": "…"
}
```
- At most `MAX_NOTIFICATIONS` (30) items. The totals always cover every row.
- None found: `count: 0`, empty lists, `valid_until: null`.
- Errors (the tool itself still succeeds): `"notifications": { "error": "service_unavailable",
  "message": "The forest register service did not respond.", "source": … }`. For a property
  with more than `MAX_PROPERTY_UNITS` units: `"notifications": { "skipped": "too_many_units" }`.
- Never in the result: geometry, `work_code`, `sys_id`, `otsus`, `otsuse_pohjendus`, the
  property's name.

### 5.4 Map features
The lookup also builds a FeatureCollection (EPSG:4326, the service's polygons) with §5.2's keys
as properties, plus `group`: `clear_cut | regeneration | tending | other` (§3's legend groups).

## 6. In the tools

### 6.1 `get_cadastral_unit`
The lookup runs on the unit's outline **at the same time** as the property count and the
protection lookup (one `asyncio.gather`). The summary goes into the result as `notifications`,
after `protection`. A unit without geometry gets `notifications: null`. The tool's map event is
unchanged.

### 6.2 `get_property`
The lookup runs on the property's outer boundary, at the same time as the protection lookup.
With more than `MAX_PROPERTY_UNITS` units, no lookup: `{ "skipped": "too_many_units" }`. If the
union fails, `notifications: null`.

### 6.3 Citations
When the lookup finds at least one notification, the tool adds
`Citation("Keskkonnaagentuur, metsaregister")` (the stand tools' source) after its own and
before EELIS's.

### 6.4 Descriptions
Both tool descriptions add: "and valid forest notifications (metsateatised) on it, by stand:
work type, area, volume and validity".

## 7. Map endpoints

| Endpoint | For |
| --- | --- |
| `GET /api/map/notifications/{cadastral_id}` | unit scope |
| `GET /api/map/property-notifications/{cadastral_id}` | property scope, from any unit (the panel uses the smallest, as for stands and protection) |

- `200 {"cadastral_id": "…", "geojson": <FeatureCollection, empty when none>}`. An unknown unit
  gives an empty collection. In the property endpoint, a unit without a property gives its own
  notifications. The land comes from the same functions as the protection endpoints'
  (`unit_land`, `property_land`).
- `422 "Vigane katastritunnus."`; `503 "Metsaregistri teenus ei vastanud. Proovi hiljem
  uuesti."` or the cadastre's message; `409 "Kinnistul on liiga palju katastriüksusi."`.
- Logged like the protection endpoints (`map_notifications`, `map_property_notifications`), with
  `feature_count`.

## 8. Map

### 8.1 State (`MapState`)
- New: `notifications` (`$state.raw` FeatureCollection | null), `notificationsVisible` (false),
  `notificationsStatus`: `idle | loading | empty | error`. Fetchers are injectable through the
  third argument, like the protection fetchers.
- **Loading:** exactly as protection (spec 08 §8.1). At the end of `apply()`, in unit or
  property scope once the outlines are set, it loads once per scope, whether the panel is open
  or not. This covers replaying a saved chat.
- **Never on by itself:** the checkbox starts off in every scope, and only the user turns it on.
  Loading early only lets the checkbox say "Kehtivaid pole" before it is ticked.
- Empty → `empty`; a failure → `error` (ticking the checkbox again retries).
- Never moves the map, opens the panel or sets `unseen`. A scope switch cancels the request and
  resets all three. Search scope: none.

### 8.2 Checkbox
- "Metsateatised", **between "Eraldised" and "Looduskaitse"**, in unit and property scope.
  While loading: a spinner, "Laen metsateatisi…". When empty: "Kehtivaid pole". On error:
  "Laadimine ebaõnnestus". Disabled exactly when the protection checkbox would be.
- It works with the stands off: the hatched areas over the basemap.

### 8.3 Layer, style and legend
- One vector layer **above the stands**, below the unit outlines, the highlight and the
  measurements. The polygons are the stands' own shapes, so a fill would hide the species
  colours. The layer uses **hatching** (an OpenLayers `CanvasPattern` fill) and an outline.
- **Styles** (one dark colour, `#1c1917`, which no other layer uses for a fill), checked by eye
  in the map task:

  | Group | Codes | Style |
  | --- | --- | --- |
  | Lageraie | LR | outline 2 px, dense diagonal hatch (lines 1.5 px, every 5 px) |
  | Muu uuendusraie | AR, HL, VE, VR | outline 2 px, sparse diagonal hatch (1 px, every 10 px) |
  | Hooldusraie | HR, SR | outline 1.5 px dashed, sparse hatch the other way |
  | Muu | KR, TR, RD, unknown | outline 1.5 px dashed, sparse cross-hatch |

- **Legend** under the checkbox while it is on: one row per group present, with a small hatched
  swatch (CSS `repeating-linear-gradient`), the group's name, the count and the area
  ("Lageraie · 2 · 1,42 ha"), like the species legend.
- Attribution: "Metsateatised: Keskkonnaagentuur (metsaregister)".
- No labels on the map.

### 8.4 Popup
In the select tool, a click goes to, in order: a measuring point, a search marker, a stand
(when the stands are shown, or the highlighted one), then **the notifications under the
pointer** (while the layer is on), then protection.
- **Notification popup:** "Metsateatis" (or "Metsateatised" for more than one at the point),
  then one block per notification:
  - in bold, the work type and the stand: "Lageraie · eraldis 7" (no stand: the work type only);
  - "0,58 ha · 398 m³" (the volume only when known);
  - "Kehtib 12.10.2028-ni · otsus 13.10.2026";
  - "Teatis nr 50001248681".

  When the protection layer is on and features lie at the point, a short "Looduskaitse" section
  follows, as in the stand popup.
- **Stand popup:** when the layer is on and notifications lie under the clicked point, a
  "Metsateatis" section after the composition and before "Looduskaitse": one line each,
  "Lageraie, kehtib 12.10.2028-ni".
- Both come from the loaded features (`forEachFeatureAtPixel` on the notification layer), with
  no request and no matching by stand number (§4).

## 9. Saved chats

Nothing new is stored. The answer text holds what the bot said. The layer loads again when the
chat's `parcel` event is replayed (§8.1), so a reopened chat shows the notifications valid now.

## 10. System prompt

Add to `agent/prompts/system.md`:
- **What the tools now cover:** `get_cadastral_unit` and `get_property` also return
  `notifications`: the valid forest notifications on the land from the forest register. Remove
  "forest notifications" from what the tools don't cover. Add "old (expired) forest
  notifications" there, pointing to register.metsad.ee.
- **When there are some:** one or two sentences after the summary: how many, by work type with
  area, and until when (`valid_until`). Name the stands for lageraie. For many, give the totals
  and the largest work types, not every stand.
- **None** (`count: 0`): say nothing, unless the user asked. Then say the register has no valid
  forest notification for this land.
- **What it means:** a valid notification means Keskkonnaamet has accepted the work, which may
  be done until `valid_until`. **It does not say whether the felling has been done.** Never say
  it has, and never say whether a new notification would be accepted. For filing one, point to
  Keskkonnaamet and the forest portal (register.metsad.ee).
- **Volume:** give `volume_m3` only when known. If `volume_missing` > 0, don't give the sum as
  the total: say the volume is not given for some or all of them.
- **Stands:** `stand` is the stand number in the notification. It may differ from today's stand
  list after a new inventory. `null`: the notification has no stand (e.g. trassiraie).
  `filed_for`: the notification was filed for a former cadastral number, and its land is now
  part of `cadastral_id`. Say so briefly when it comes up.
- **Errors:** `error`: say the notifications could not be checked right now. `skipped`: as for
  protection, offer to check one unit.
- **Source:** name Keskkonnaagentuur (metsaregister).
- **Map:** the "Metsateatised" checkbox (off until ticked) shows them, hatched. Clicking one
  shows its details. Add it to the list of checkboxes. When the land has notifications, the bot
  may say they can be shown with that checkbox.
- **Glossary:** metsateatis (extend the entry), and the ten work types of §3.

## 11. Settings

| Setting | Default | Notes |
| --- | --- | --- |
| `MAX_NOTIFICATIONS` | `30` | items listed for the model |

The layer uses the existing `FOREST_WFS_URL`, and a property the existing `MAX_PROPERTY_UNITS`.

## 12. Tests and docs

- No test calls the live service. New fixtures `tests/fixtures/metsaregister/teatis_<sample>.json`:
  the full bounding-box responses for §4's samples (neighbours' rows included, so the 5 m rule
  is tested on real data), saved with T1's field list. Also the cadastre fixtures the new
  samples need (`ky_kehtiv_86301-004-0446.json`, `kinnistu_855106.json`,
  `kinnistu_26056050.json`, …). The fake WFS gets a `teatis` branch that **emulates `BBOX`** as
  its `eelis:` branch does: every saved row whose own bounding box meets the requested one.
  When no saved row does, the result is empty, so the existing samples have none. It also
  emulates `propertyName`.
- Unit tests for §5: the row mapping (stand 0, stand 9xx, unknown code, missing volume, the
  decision date across midnight UTC, `filed_for`), on the land or not (inside, a neighbour
  touching the boundary, a sliver under 5 m, partly inside), which unit of a property, the
  order, the totals with the cap, dropping a row valid until yesterday, the CQL string.
- Tool tests: both tools with notifications, without, with the service down (the tool
  succeeds), and a property over the unit limit. The citation only when something is found.
- Endpoint tests as for protection. Frontend: state tests (loads once per scope, stays off
  until ticked, empty, error and retry, reset on a scope switch, replay), the legend and popup text functions,
  and the checkbox in the panel.
- Docs: `docs/data-notes.md` §7, backend README (notifications in the two tools, the
  endpoints, the setting), CLAUDE.md (notifications are loaded by the map like protection,
  never as a map event), `docs/future-ideas.md` idea 4 marked as spec 13 (history and search
  across land stay as ideas).

## 13. Open questions

None of these blocks the work. Each has a default, which the implementation follows.

1. **Checkbox off by default** (decided with Oliver, 2026-11-22). Turning it on by itself
   later would change one rule in §8.1.
2. **Work type meanings:** inferred from the decision texts (TR: "trassiraie"; HL: "häilraie";
   VE: "veerraie"; KR: "kujundusraie") and the shapes. Default: §3's table. Revisit if the
   register publishes a code list.
3. **Stand numbers of 900 and up** (mostly raadamine): default, show them as given ("eraldis
   902"). If they turn out to be internal numbers, show no stand for them.
4. **Validity:** default, trust `kehtiv_kuni`, and drop rows only once it is past (§5.1).
5. **Large boxes:** a property whose units lie far apart has a large bounding box, so the
   request also returns many neighbours' rows (dropped by the 5 m rule). Default: one box, as
   for protection. If it proves slow, query one box per unit (one request each, at the same time).
6. **Partly on the land:** a notification filed for a former unit can lie partly on this land.
   Default: kept, with its full area. The popup and the model get its own `area_ha`, not the
   part on the land.
