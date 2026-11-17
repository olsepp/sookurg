# Spec 08: Nature protection on the map and in answers

> Eighth step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Builds on
> [spec 07](07-property-search.md). The brief lists "protected areas and restrictions" as a later
> phase (§13.2). This spec brings in the protected areas, zones and objects from the
> Estonian Nature Information System (EELIS), as a map layer and in the bot's answers about a
> cadastral unit or a property.
> Goal: a forest owner looking at their land sees whether any of it is protected, and how, without
> leaving the app; the bot mentions it when it describes the land.

## 1. Goal

Mari asks "Räägi katastriüksusest 21401:001:0123". The answer has today's summary plus one or
two sentences: almost all of the unit (99.7 %) is in Luitemaa looduskaitseala, nearly all of it
in sihtkaitsevööndid (Vanamänniku 48.6 %, Luidete 36.4 % and two smaller ones), and in the
Natura 2000 Luitemaa loodusala and linnuala; 39 vääriselupaika lie on it. She opens the map: the
new "Looduskaitse" layer is already on, with a legend. She clicks inside the unit and a popup
lists what is protected at that point: the kaitseala, its zone and the Natura areas.

Jaan looks at his property 149838. Nothing lies on it, but its boundary runs along Ahja jõe
and Hilba jõe hoiuala and Ihamaru looduskaitseala. The bot says so in one short sentence; on
the map the checkbox is off, and ticking it shows the areas next to the property.

Someone looking at land with nothing within 500 m gets today's answer, and the checkbox says
"Lähedal pole".

## 2. Scope

### In
- Data findings in `docs/data-notes.md`, with fixtures (§4).
- A protection lookup in the backend: what is within `PROTECTION_RADIUS_M` (500 m) of a unit or
  a property, from 10 EELIS layers, with how much of the land each one covers (§5).
- `get_cadastral_unit` and `get_property` include a short protection summary in their result,
  and cite EELIS as a source (§6).
- Two map endpoints for the protection layer of a unit and of a property (§7).
- Map: a "Looduskaitse" layer, loaded when the map gets a unit or a property, switched on by
  itself when something overlaps the land; a legend; a popup on click; the protection at a
  stand's point in the stand popup (§8).
- System prompt rules and glossary (§10).
- Docs (§12).

### Out
- The rules of each protected area (kaitse-eeskiri): EELIS has the areas, not their rules. The
  bot points to Keskkonnaamet and Riigi Teataja (§10).
- Other EELIS layers: locations of protected species (category III; I and II are not public),
  Natura habitat types (`natura_elupaik`), semi-natural communities, objects protected by a
  municipality. A later spec can add them; the layer list is one table in the code (§5.1).
- Protection in the search scope (search matches), and for single stands in the bot's answers
  ("is stand SJ286-14 protected?"): the map popup shows it, the bot doesn't.
- Forest notifications (metsateatised), damage, nesting-season restrictions.
- The protection layer as WMS tiles for all of Estonia.

## 3. Terms

The UI, the prompt and the code use these terms:

| Term in code | Estonian | What it is | EELIS layer |
| --- | --- | --- | --- |
| protected area | kaitseala | a nature reserve (looduskaitseala), landscape protection area (maastikukaitseala), national park (rahvuspark), protected park (kaitsealune park) and older forms | `kr_kaitseala` |
| strict zone | sihtkaitsevöönd | the strictest zone of a kaitseala; natural (looduslik) or managed (hooldatav) | `kr_looduslik_skv`, `kr_hooldatav_skv` |
| limited-management zone | piiranguvöönd | a kaitseala zone where economic activity is allowed with limits | `kr_piirang` |
| conservation area | hoiuala | a lighter form of protection, mainly for Natura 2000 habitats and species | `kr_hoiuala` |
| Natura 2000 site | Natura 2000 loodusala / linnuala | EU network sites: habitats (loodusala), birds (linnuala) | `kr_loodusala`, `kr_linnuala` |
| key habitat | vääriselupaik (VEP) | a small piece of forest with high natural value | `kr_vep` |
| protected object | kaitstav looduse üksikobjekt | a protected tree, boulder, spring, etc. (a point) | `kr_yksikobjektid` |
| object's zone | üksikobjekti kaitsetsoon | the zone around a protected object (usually 50 m) | `kr_yksikobjekti_kaitsetsoon` |

"Looduskaitse" is the layer's name in the UI and covers all of them. In code: `protection`.

## 4. What the data supports

Checked against the live EELIS WFS on 2026-11-17. T1 moves this into `docs/data-notes.md` (new
§6) and saves fixtures.

- **Service:** `https://gsavalik.envir.ee/geoserver/eelis/ows`, GeoServer WFS 2.0.0, 103 feature
  types, GeoJSON with `outputFormat=application/json`, `srsName=EPSG:4326` gives `[lon, lat]`.
  Licence: CC BY 4.0, attributed to Keskkonnaagentuur unless a layer says otherwise. The same
  service has a WMS; we use the WFS (the bot needs the attributes, and the popup the shapes).
- **Geometry field** is `shape` in all 10 layers used here. A spatial filter works in CQL:
  `BBOX(shape,24.4857,58.1520,24.5314,58.2124,'EPSG:4326')` (lon/lat order with the CRS given).
  Each layer answers in 0.2–0.6 s.
- **The sample units:**

  | Unit | In its bounding box |
  | --- | --- |
  | 21401:001:0123 (state forest, Surju) | Luitemaa looduskaitseala, 2 looduslikud + 4 hooldatavad sihtkaitsevööndid, 1 piiranguvöönd (154 KB), Luitemaa hoiuala, Luitemaa loodusala and linnuala, 44 VEPs |
  | 28401:001:0640 (private, property 149838) | Ahja jõe hoiuala (274 KB), Ihamaru-Tilleoru loodusala (364 KB) |
  | 10501:001:0003 (private) | 1 VEP |
  | 20301:002:0962 (property 641740) | Taagepera mõisa park (kaitseala, type KP) |

  A bounding box also catches areas that don't touch the land, so the backend checks the real
  overlap and distance (§5.3). Measured with shapely (within 500 m):

  | Land | Overlaps | Borders (slivers) | Nearby |
  | --- | --- | --- | --- |
  | 21401:001:0123 (628.7 ha) | Luitemaa LKA 99.7 %; skv Vanamänniku 48.6 %, Luidete 36.4 %, Tolkuse 11.1 %, Kükametsa 3.6 %; Luitemaa loodusala and linnuala 99.7 %; 39 VEPs | Maasikaraba skv (34 m²) | Luitemaa pv and hoiuala (18 m), Uulu-Võiste MKA (140 m), 7 VEPs |
  | property 149838 (33.0 ha) | none | Ahja jõe hoiuala (784 m²), Hilba jõe hoiuala (206 m²), Ihamaru-Tilleoru loodusala (990 m²), Ihamaru LKA and skv (touch) | Palojärve hoiuala and loodusala (432 m), 3 VEPs |
  | property 641740 (3.6 ha) | Taagepera mõisa park 7.1 % (2,580 m²) | | Pilpa LKA and skv, 1 VEP (102 m) |
  | 10501:001:0003 (10.4 ha) | | | 1 VEP (66 m) |

  **Boundaries drawn on the same line overlap by slivers** of up to ~1,000 m² (149838), so a
  minimum area can't tell them from a real overlap; how far the area reaches into the land can
  (§5.3).
- **Fields** (all layers also have `sys_id`, `versioon`, `id`, admin fields; not needed):
  - `kr_kaitseala`: `id`, `nimi`, `tyyp`, `kr_kood` (`KLO1000282`), `valitseja` (Keskkonnaamet).
    `tyyp` in 841 rows: `KP` 318 (protected park), `KLKA` 245 (looduskaitseala), `KMKA` 150
    (maastikukaitseala), `VP` 61, `PS` 57, `KRP` 6 (rahvuspark), `VK` 4. `VP` and `PS` are
    mostly old parks, groups of old trees and avenues ("Meeksi park", "Jõepere põlispuud");
    `VK` is mixed ("Kivisaare liigikaitseala", "Võhandu jõe ürgorg"). Their exact meaning is an
    open question (§13); the label is the generic "kaitseala" for them.
  - zones (`kr_looduslik_skv`, `kr_hooldatav_skv`, `kr_piirang`): `nimi` ("Luitemaa LKA,
    Luidete skv."), `tyyp` (`KLKA;S`, `KLKA;H`, `KLKA;P`), `kr_kood`, `valitseja`, and **`ala_id`
    = the `id` of their kaitseala**. Zones exist only for KLKA, KMKA and KRP.
  - `kr_hoiuala`: `nimi`, `kr_kood` (`KLO2000250`), `valitseja`.
  - `kr_loodusala`, `kr_linnuala`: `nimi`, `kr_kood` (`RAH0000615`), `rah_kood` (the EU site
    code, `EE0040351`). No `valitseja`. A loodusala and a linnuala often share the same area and
    code.
  - `kr_vep`: `nimi` ("VEP nr.152066"), `kr_kood`, `staatus` ("On kehtiv leping" 463 / "Ei ole
    kehtivat lepingut" 17,015 of 17,478), `veptyyp` ("Männikud ja männisegametsad").
  - `kr_yksikobjektid` (Point): `nimi` ("Karu käpajälgedega mänd"), `tyyp` ("üksikpuu (puu)",
    "rändrahn (rändrahn)", "allikas (pinnavorm)", …; 1,065 rows), `kr_kood`, `valitseja`.
  - `kr_yksikobjekti_kaitsetsoon` (Polygon): `nimi` ("Varangu Siniallikate piiranguvöönd"),
    `ala_id` = the object's `id`, `voond_ulat` (zone width, m; 50).
- **Sizes:** a large area comes whole, not cut to the box: Ahja jõe hoiuala 274 KB, Ihamaru-
  Tilleoru loodusala 364 KB. The sample unit's whole bounding box is about 400 KB in all layers.

## 5. Protection lookup

A module `tools/protection.py`, used by the two tools (§6) and the two endpoints (§7). It is not
a tool of its own: the model gets protection only as part of a unit or property answer.

### 5.1 Layers
One table in the code, in this order (it is also the popup's order, smallest first, §8.4):

| `kind` | Layer(s) | Label (Estonian) |
| --- | --- | --- |
| `object` | `kr_yksikobjektid` | the object's type from `tyyp`, the part before " (" ("üksikpuu", "rändrahn") |
| `object_zone` | `kr_yksikobjekti_kaitsetsoon` | "üksikobjekti kaitsetsoon" |
| `key_habitat` | `kr_vep` | "vääriselupaik" |
| `strict_zone` | `kr_looduslik_skv`, `kr_hooldatav_skv` | "sihtkaitsevöönd" (`zone`: "looduslik" / "hooldatav") |
| `limited_zone` | `kr_piirang` | "piiranguvöönd" |
| `protected_area` | `kr_kaitseala` | by `tyyp`: KLKA "looduskaitseala", KMKA "maastikukaitseala", KRP "rahvuspark", KP "kaitsealune park", else "kaitseala" |
| `conservation_area` | `kr_hoiuala` | "hoiuala" |
| `natura_habitats` | `kr_loodusala` | "Natura 2000 loodusala" |
| `natura_birds` | `kr_linnuala` | "Natura 2000 linnuala" |

### 5.2 Query
- The land: one unit's outline, or a property's outer boundary (`union_outline`, as the
  `property` map event). Its bounding box, grown by `PROTECTION_RADIUS_M` on every side
  (metres to degrees at the box's middle latitude), rounded outward to 6 decimals.
- One request per layer, all at once (`asyncio.gather`), through `WfsClient.get_features` with
  `cql_filter = BBOX(shape,minLon,minLat,maxLon,maxLat,'EPSG:4326')`. No `propertyName`
  (the geometry is needed).
- **CQL safety:** the numbers come from the cadastre's geometry, never from the user; they are
  written with a fixed float format (`f"{x:.6f}"`), so nothing else can get into the filter.
- The same land gives the same box and so the same URLs: a tool run and a later map request hit
  the WFS cache, and the service is asked once.
- **A failed layer fails the lookup:** if any request raises `WfsError`, the lookup returns an
  error, not a partial result, so the bot never says "nothing protected" because a layer was
  missing.
- Settings: `EELIS_WFS_URL`.

### 5.3 Overlap and distance
For each feature, with `shapely` (already a dependency):
- Project the land and the feature to local metres: `x = lon · 111 320 · cos(lat₀)`,
  `y = lat · 110 574`, `lat₀` the land's middle latitude. Accurate to well under 1 % at the size
  of a property; no projection library needed.
- `overlap_m2`: area of the intersection (polygons; 0 for points). `distance_m`: distance from
  the land, rounded to 10 m (0 when they touch or overlap).
- `relation`:
  - `overlaps`: the feature meets the land **shrunk inward by `PROTECTION_EDGE_M` (5 m)**
    (`land.buffer(-5)`), i.e. it reaches more than 5 m into the land; for a point, it lies in
    the shrunk land;
  - `borders`: not `overlaps`, and `distance_m` ≤ `PROTECTION_EDGE_M` (boundaries drawn on the
    same line touch, or overlap by slivers; §4);
  - `nearby`: `distance_m` ≤ `PROTECTION_RADIUS_M`;
  - farther: dropped (it was only in the box).
- A strip of land narrower than 10 m shrinks to nothing, so nothing overlaps it, only borders.
  Accepted: such land is roads and ditches, not forest.
- `overlap_pct`: `overlap_m2` as a share of the land's area, 1 decimal; `overlap_ha`: 2 decimals.
- Invalid geometries go through `shapely.make_valid` first; a feature whose geometry still fails
  is dropped and logged (like `union_outline`).

### 5.4 Result for the model
Added as `protection` to the results of `get_cadastral_unit` and `get_property` (§6):

```jsonc
"protection": {
  "radius_m": 500,
  "areas": [            // every kind except key_habitat, object, object_zone
    { "type": "looduskaitseala", "name": "Luitemaa looduskaitseala", "code": "KLO1000282",
      "relation": "overlaps", "overlap_pct": 99.7, "overlap_ha": 626.58, "distance_m": 0 },
    { "type": "sihtkaitsevöönd", "zone": "looduslik", "name": "Luitemaa LKA, Vanamänniku skv.",
      "protected_area": "Luitemaa looduskaitseala",            // zones: their kaitseala, or null
      "relation": "overlaps", "overlap_pct": 48.6, "overlap_ha": 305.44, "distance_m": 0 },
    { "type": "Natura 2000 loodusala", "name": "Luitemaa loodusala", "code": "EE0040351", … },
    { "type": "piiranguvöönd", "name": "Luitemaa LKA, Luitemaa pv.", "relation": "nearby",
      "overlap_pct": 0.0, "overlap_ha": 0.0, "distance_m": 20, … }
  ],
  "areas_truncated": false,
  "key_habitats": { "overlaps": 39, "overlap_ha": …, "nearby": 7, "with_contract": … },
  "objects": [         // protected objects and their zones, by distance
    { "type": "rändrahn", "name": "Tõllukivi", "relation": "nearby", "distance_m": 120,
      "land_in_zone": false } ],                               // the land touches the object's zone
  "objects_truncated": false,
  "source": "Keskkonnaagentuur, EELIS",
  "fetched_at": "…"
}
```
- `areas`: `overlaps` first (largest share first), then `borders`, then `nearby` (closest
  first); at most `MAX_PROTECTION_AREAS` (15). Areas with nothing within the radius are absent;
  `areas: []` means none.
- `key_habitats`: counts only (a state forest can have dozens). `overlaps` / `nearby`: how many
  VEPs have that relation (`borders` counts as `nearby`); `overlap_ha`: the sum of the
  overlapping ones' `overlap_m2`, in ha, 2 decimals; `with_contract`: how many of the
  overlapping ones have `staatus` "On kehtiv leping". All zero when there are none.
- `objects`: every object within the radius, by distance, at most `MAX_PROTECTION_OBJECTS`
  (10). Each has `type` (§5.1's label), `name`, `relation`, `distance_m` and `land_in_zone`:
  true when the object's zone (the `kr_yksikobjekti_kaitsetsoon` feature whose `ala_id` is the
  object's `id`) has `relation: "overlaps"`. A zone whose object is not in the result is listed
  as an object of its own: `type` "üksikobjekti kaitsetsoon", its own name, `land_in_zone` true
  if it overlaps.
- Areas: `type` is §5.1's label; `code` is `kr_kood` (Natura: `rah_kood`); `zone` only for
  strict zones; `protected_area` only for zones: the name of the kaitseala in the same lookup
  whose `id` is the zone's `ala_id`, else null.
- Errors (the tool itself still succeeds): `"protection": { "error": "service_unavailable",
  "message": "The nature information service (EELIS) did not respond.", "source": … }`; for a
  property over `MAX_PROPERTY_UNITS`: `"protection": { "skipped": "too_many_units" }`.
- Never in the result: geometry, `sys_id`, `id`, `versioon`, `aluskaart`.

### 5.5 Map features
The lookup also builds one FeatureCollection (EPSG:4326, as the service sent it, not cut) of
every feature within the radius. Properties (allow-list):

| Property | All | Notes |
| --- | --- | --- |
| `kind` | ✓ | §5.1 |
| `label` | ✓ | §5.1's Estonian label |
| `name` | ✓ | |
| `code` | | `kr_kood`; for Natura `rah_kood` |
| `manager` | | `valitseja` |
| `zone` | | strict zones: "looduslik" / "hooldatav" |
| `protected_area` | | zones: their kaitseala's name; object zones: their object's name |
| `contract` | | key habitats: `true` / `false` |
| `habitat_type` | | key habitats: `veptyyp` |
| `zone_width_m` | | object zones: `voond_ulat` |
| `relation`, `distance_m`, `overlap_pct` | ✓ | §5.3, measured against the scope's land |

## 6. In the tools

### 6.1 `get_cadastral_unit`
After the unit is found, the protection lookup runs on its outline, **at the same time** as the
property count (§6.3 of spec 07). Its summary goes into the result as `protection`, after
`property_unit_count`. A unit without geometry gets `protection: null`. The tool's map event is
unchanged: the protection layer goes to the map through the endpoint (§7, §8.1), not as a map
event.

### 6.2 `get_property`
The lookup runs on the property's outer boundary (the same union as the `property` event; a
unit without a property: its outline). With more than `MAX_PROPERTY_UNITS` units, no lookup:
`protection: { "skipped": "too_many_units" }`. If the union fails, `protection: null`.

### 6.3 Citations
`ToolOutput.citation` becomes `citations: tuple[Citation, ...]`, emitted as `source` events in
order, right after the tool's map events (as today). Every tool passes its one citation in a
tuple; `get_cadastral_unit` and `get_property` add `Citation("Keskkonnaagentuur, EELIS")` when
the protection lookup found something within the radius. No detail (EELIS has no one data
date).

## 7. Map endpoints

| Endpoint | For |
| --- | --- |
| `GET /api/map/protection/{cadastral_id}` | unit scope |
| `GET /api/map/property-protection/{cadastral_id}` | property scope, from any unit (the panel uses the smallest, as for stands) |

- `200 {"cadastral_id": "…", "geojson": <FeatureCollection, empty when nothing is within the
  radius>}`. An unknown unit gives an empty collection, like the stands endpoint. In the
  property endpoint, a unit without a property gives its own protection (as
  `property-stands` does), measured against that unit.
- `422 "Vigane katastritunnus."`; `503 "Looduskaitse andmete teenus ei vastanud. Proovi hiljem
  uuesti."` (EELIS) or the cadastre's message; `409 "Kinnistul on liiga palju
  katastriüksusi."`.
- They run the same lookups as the tools (shared WFS client and cache), logged like
  `map_stands` (`map_protection`, `map_property_protection`), with `feature_count`.

## 8. Map

### 8.1 State (`MapState`)
- New: `protection` (`$state.raw` FeatureCollection | null), `protectionVisible` (false),
  `protectionStatus`: `idle | loading | empty | error`.
- **Loading:** at the end of `apply()`, when the scope is a unit or a property, the unit
  outlines (`parcel`) are set, and the protection for this scope is neither loaded nor loading,
  the state loads it (unit scope: the unit's endpoint; property scope: the property endpoint
  with the smallest cadastral number, as `#standsRequest` picks it). This covers a `parcel`
  event and a `stand` event whose `outline` became the parcel (a stand link that switched the
  map). It loads whether the panel is open or not. Injectable fetchers, like `fetchStands`.
  Later events in the same scope don't load again. Replaying a saved chat goes through
  `apply()`, so it loads the same way; nothing new is stored.
- **On by itself:** when the answer has a feature with `relation: "overlaps"`, set
  `protectionVisible = true`. Only nearby or bordering features: loaded, checkbox off.
- Empty → `empty`; a failure → `error` (ticking the checkbox again retries).
- Protection never moves the map (no `fitTarget`; a kaitseala can be much larger than the
  land), doesn't open the panel and doesn't set `unseen`.
- A scope switch cancels the request and resets all three, like the stands. Search scope: none.

### 8.2 Layer and checkbox
- Checkbox "Looduskaitse" under "Eraldised", in unit and property scope. "Looduskaitse
  (laen…)" while loading; "Lähedal pole" when empty; "Laadimine ebaõnnestus" on error; disabled
  only while loading or empty.
- Two vector layers: areas (polygons) **below the stands**, so the stand colours stay on top;
  protected objects (points) above the unit outlines and below the highlight.
- **Styles:** outline-led, light fills, so the stands and basemap stay readable, and none of the
  colours already used for search matches (blue), measuring (fuchsia) or the highlight (red).
  A starting point, checked by eye in T8:

  | Kind | Style |
  | --- | --- |
  | kaitseala | dark green outline 2 px, no fill |
  | sihtkaitsevöönd | dark red-brown outline 1.5 px, fill at 20 % |
  | piiranguvöönd | amber outline 1.5 px, fill at 12 % |
  | hoiuala | teal outline 2 px, dashed |
  | Natura 2000 loodusala / linnuala | olive outline 1.5 px, dotted (a shared area is drawn twice; fine) |
  | vääriselupaik | dark green fill at 35 %, thin outline |
  | üksikobjekt | a small square marker; its zone a thin dashed circle-like outline |

- **Legend** under the checkbox while it is on: one row per kind present (kaitseala types share
  one row "Kaitseala"), like the species legend.
- Attribution on the layer: "Looduskaitse: Keskkonnaagentuur (EELIS)".
- Names as labels: none (the areas are large, their names would repeat); the popup has them.

### 8.3 Fitting and opening
Unchanged: the map zooms to the land, never to the protection layer.

### 8.4 Popup
In the select tool, a click goes to, in order: a measuring point, a search marker, a stand (when
the stands are shown, or the highlighted one), then the **protection features under the
pointer** (only while the layer is on).
- **Protection popup:** "Looduskaitse" and a list of every feature at that point, in §5.1's
  order (smallest first). Each: the label and name in bold, then one line of detail:
  - zones: "<kaitseala name> · looduslik/hooldatav";
  - key habitat: habitat type, "kehtiv leping" or "lepingut pole";
  - object: its zone width;
  - the code;
  - the relation to the land: "katab 62 % katastriüksusest" / "… kinnistust", "piirneb",
    "300 m kaugusel".
- **Stand popup:** when the protection layer is on and features lie under the clicked point,
  a short "Looduskaitse" section after the composition: label and name per line.
- The point list comes from the loaded features (`forEachFeatureAtPixel` on the protection
  layers); no request.

## 9. Saved chats

Nothing new is stored. The answer text holds what the bot said; the map layer is loaded again
when the chat's `parcel` event is replayed (§8.1).

## 10. System prompt

Add to `agent/prompts/system.md`:
- **What the tools now cover:** `get_cadastral_unit` and `get_property` report nature protection
  within 500 m (EELIS, Keskkonnaagentuur): kaitsealad and their zones, hoiualad, Natura 2000
  sites, vääriselupaigad and protected single objects. Update "What you can do right now"; in
  what the tools don't cover, replace "protection restrictions" with "the rules of a protected
  area (kaitse-eeskiri), protected species sites".
- **Overlapping areas:** when `areas` has `overlaps`, add one or two sentences after the
  summary: type and name, and the share of the land (`overlap_pct`), zones first, as they
  matter most for forestry. Natura and hoiuala in the same sentence. Several zones: name the
  largest and say how many others.
- **Bordering and nearby:** one short sentence at most, only for kaitseala, hoiuala and Natura
  (e.g. „Kinnistu piirneb Ahja jõe ja Hilba jõe hoiualaga.“). Never list every one.
- **Vääriselupaigad:** counts only ("katastriüksusel on 39 vääriselupaika, neist 2 lepinguga").
- **Objects:** name the ones in or touching the land (`relation` overlaps, `land_in_zone`),
  briefly.
- **Nothing found** (`areas: []`, zero key habitats, no objects): say nothing, unless the user
  asked about protection; then say nothing within 500 m was found in EELIS.
- **What it means:** the data has the areas, not their rules. The bot may explain the zone types
  in general terms (glossary), says that the exact restrictions are in the area's protection
  rules (kaitse-eeskiri) in Riigi Teataja, and that Keskkonnaamet decides on felling in
  protected areas. Never say what may or may not be done on this land.
- **Errors:** `error`: say the protection data could not be checked right now. `skipped`: say
  protection was not checked for a property this large, and offer to check one unit.
- **Source:** name Keskkonnaagentuur (EELIS) when giving protection data.
- **Map:** the "Looduskaitse" checkbox shows the areas; clicking one shows its details.
- **Glossary:** kaitseala, sihtkaitsevöönd, piiranguvöönd, hoiuala, Natura 2000 (loodusala,
  linnuala), vääriselupaik, kaitstav looduse üksikobjekt.

## 11. Settings

| Setting | Default | Notes |
| --- | --- | --- |
| `EELIS_WFS_URL` | `https://gsavalik.envir.ee/geoserver/eelis/ows` | |
| `PROTECTION_RADIUS_M` | `500` | what counts as near |
| `PROTECTION_EDGE_M` | `5` | reaching no more than this into the land is `borders`, not `overlaps` (§5.3) |
| `MAX_PROTECTION_AREAS` | `15` | areas listed for the model |
| `MAX_PROTECTION_OBJECTS` | `10` | objects listed for the model |

## 12. Tests and docs

- No test calls the live service. New fixtures in `tests/fixtures/eelis/`, one file per layer
  and sample (`<layer>_<sample>.json`, the full bounding-box responses for 21401:001:0123,
  property 149838, 10501:001:0003 and property 641740). The fake WFS gets an `eelis:` branch
  that **emulates `BBOX`**: it serves every saved feature of the layer (deduplicated by `id`)
  whose own bounding box meets the requested one. Unknown filters stay a 400.
- Unit tests for §5.3 on hand-made geometries (overlap, sliver, border, near, too far, a point
  inside, an invalid polygon) and for the box (radius in degrees, rounding outward, the CQL
  string).
- Docs: `docs/data-notes.md` §6 (EELIS), backend README (protection in the two tools, the
  endpoints, settings, `citations`), CLAUDE.md (protection is loaded by the map, not sent as a
  map event; the lookup's no-partial-results rule), `forest-chatbot-spec.md` §13.2 partly done.

## 13. Open questions

None of these blocks the work: each has a decided default, which the implementation follows.

1. **`tyyp` codes `VP`, `PS`, `VK`** of `kr_kaitseala`: meaning unknown. Default: the label
   "kaitseala" (the names say what they are). Revisit if the EELIS classifier turns up.
2. **The 5 m edge:** right for the four samples (§4). Default: 5 m. T1 checks two or three more
   units; if one is sorted wrongly, note it in the data notes and keep 5 m unless a value fits
   all samples clearly better.
3. **Large areas:** a hoiuala along a river comes whole (274 KB). Default: no cutting. A later
   step can cut geometry to a window around the land (`clip_by_rect`) if it proves slow.
4. **VEP contract meaning:** default: the bot reports the register's status as it is and points
   to Keskkonnaamet for what it means.
