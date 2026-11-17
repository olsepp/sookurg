# Data notes

What the two public map-data services (WFS) actually return, checked against the live services on 2026-11-08.
Read this before building or changing a tool. Sample responses are saved as test fixtures in
[backend/tests/fixtures/](../backend/tests/fixtures/).

Nature protection (EELIS, a third WFS service, checked 2026-11-17) is in
[§6](#6-nature-protection-eelis-keskkonnaagentuur).

Both services are GeoServer WFS 2.0.0 on `gsavalik.envir.ee`. Both return GeoJSON with
`outputFormat=application/json` and are UTF-8. With `srsName=EPSG:4326`, coordinates come as
`[longitude, latitude]` (e.g. `[24.494, 58.210]`), ready for a web map. No result cap is
advertised (`CountDefault` has no value), and a parcel with 255 stands came back complete in one
response.

**Request safety:** both requests below put the cadastral number into a `CQL_FILTER` string.
Always validate the `NNNNN:NNN:NNNN` format first. An unchecked value containing `'` could change
the query (CQL injection).

## 1. Cadastre: `kataster:ky_kehtiv` (Maa- ja Ruumiamet)

Currently valid cadastral units, one feature per parcel.

```
https://gsavalik.envir.ee/geoserver/kataster/wfs?service=WFS&version=2.0.0
  &request=GetFeature&typeNames=kataster:ky_kehtiv
  &outputFormat=application/json&srsName=EPSG:4326
  &CQL_FILTER=tunnus='21401:001:0123'
```

Fixtures: `kataster/ky_kehtiv_21401-001-0123.json` (found), `kataster/ky_kehtiv_not_found.json` (empty).

| Field | Meaning | Example (21401:001:0123) | Notes |
| --- | --- | --- | --- |
| `tunnus` | cadastral number | `21401:001:0123` | |
| `mk_nimi` / `ov_nimi` / `ay_nimi` | county / municipality / settlement | Pärnu maakond / Häädemeeste vald / Piirumi küla | |
| `l_aadress` | address | Surju metskond 4 | |
| `pindala` | total area | `6348786` | **m²** (= 634.88 ha) |
| `mets`, `haritav`, `rohumaa`, `ouemaa`, `muumaa` | land cover: forest, arable, grassland, yard, other | `5104094`, null, `20516`, null, `1224176` | **m²**; null = none |
| `siht1..3` | land-use purpose codes | `KAITSEALUNE_MAA` | upper-case code, needs a readable name |
| `so_prts1..3` | share of each purpose, % | `100` | |
| `omvorm` | ownership form | Riigiomand | already readable |
| `marked` | free-text note | Pindala on ebatäpne | worth showing |
| `registr`, `muudet` | registered / last changed | `2019-04-16Z`, `2026-10-17Z` | date with a `Z` suffix |
| `kolvik_muudet`, `geom_muudet` | land cover / boundary last changed | | |
| `maks_hind` | taxable value (€) | `317439` | public, but **don't give it to the model**: out of scope (no value estimates) and easy to misread as a market value |
| `kinnistu` | property number (land register) | `5765750` | groups the units of one property (§1.2); null for some units |
| `hkood`, `ads_oid`, `adob_id`, `muutpohjus`, `oiguslik_alus` | admin IDs and legal basis | | not needed |

**Not found:** a valid-format number that doesn't exist returns `200` with `"features": []` and
`numberMatched: 0`, not an error.

### 1.1 Search by name (`l_aadress`)

Checked 2026-11-16. `l_aadress` is the unit's name ("Kõnnu", "Surju metskond 4"), the field
`find_properties` searches.

- **Exact matches are fast:** `l_aadress IN ('Kõnnu')` → 55 units in about 1 s.
- **Names are not unique:** "Kõnnu" 55 units, "Kase" 1,387, names ending in "-Jüri" 649. A name
  alone rarely finds one property; a place is needed.
- **`ILIKE` fails on Estonian letters.** `ILIKE 'kase'` finds the 1,387 "Kase" units, but
  `ILIKE 'Kõnnu'` returns 0, even in the stored case. `strToLowerCase(l_aadress) = 'kõnnu'` works
  but takes about 5 s (no index). So the tool sends case variants with `IN` and never `ILIKE`.
- **Place filters work with `LIKE` and a prefix:** `ov_nimi LIKE 'Tõrva%'` (municipality, stored
  as "Tõrva vald"), `ay_nimi LIKE 'Pilpa%'` (settlement, "Pilpa küla"), `mk_nimi` (county).
  Combined with the name: about 1 s. The prefix also matches **other places that start the same
  way**: `ay_nimi LIKE 'Pilpa%'` with "Kase" finds a unit in Pilpaküla (Peipsiääre vald), not in
  Pilpa küla (Tõrva vald).
- **A name prefix** (`l_aadress LIKE 'Ronn%'`) also finds longer names (Ronnipalo, Ronni-Jaani,
  roads like "Kõnnu tee"). With a place it stays small: "Ronn%" in Kanepi → 9 units in 5
  properties.
- **`count`** caps the rows returned while `numberMatched` still reports all matches ("Kase":
  `numberMatched` 1387, 200 features with `count=200`).

Fixtures (first step, no geometry, `count=200`, the fields `find_properties` reads):
`kataster/search_konnu.json` (55 units, all of them), `search_kase.json` (1,387 matched, 200
returned), `search_konnu_torva.json` (one property, 3 units), `search_ronni_kanepi.json` (3 units
in 2 properties, one unit without `kinnistu`), `search_ronn_kanepi_prefix.json` (prefix fallback,
9 units), `search_not_found.json` ("Ronn" in Kanepi, exact: nothing).

### 1.2 Properties (`kinnistu`)

- **`kinnistu` groups units:** `kinnistu='641740'` → 3 units named "Kõnnu" in Tõrva vald, in two
  villages (Taagepera and Pilpa küla); `kinnistu='2359108'` → 4 units named "Kõnnu" in Alutaguse
  vald. About 1–1.5 s. Values are 6–8 digits so far (`641740`, `26601950`).
- **Units of a property can have different names:** property 149838 has two "Ronni" units and a
  "Ronnipalo" unit, in two villages. Grouping always goes by `kinnistu`, never by name.
- **Not all land has one:** 3,023 units with forest land have `kinnistu` null, mostly municipal
  or unregistered land ("Kinnistamata eraomand"), but also some private ones (e.g.
  35402:003:0543 "Ronni", Eraomand). Such a unit is a property of its own.
- **Units of a property need not touch:** the union of 641740's and 149838's units is a
  MultiPolygon of 3 parts; 22627150's 3 units make one Polygon.
- State forest: about 18,500 state-owned units are named "… metskond N". A state property can
  have many units.
- **`kinnistu` is the land register's property number** (kinnistu number), confirmed by
  Oliver on 2026-11-17 on Maa- ja Ruumiamet's public map application: 20301:002:0962 →
  `641740`, 21401:001:0123 → `5765750`. The bot shows it, and `get_property` /
  `list_property_stands` look a property up by it (`kinnistu='N'`).

Fixtures (full features with geometry): `kataster/kinnistu_<number>.json` for 641740 (3 units,
not touching), 149838 (3 units, two names, two villages), 22627150 (3 touching units), 116038
and 268738 (1 unit each; with 149838 and 35402:003:0543 they are the prefix search's matches);
`kataster/ky_kehtiv_20301-002-0962.json` (a unit of 641740) and
`ky_kehtiv_35402-003-0543.json` (a unit without `kinnistu`). Queries without geometry
(`propertyName=tunnus,kinnistu`) are served from these by the fake WFS, which emulates
`propertyName`.

**Ownership vs. stand visibility:** a parcel with forest land (`mets` > 0) can still have no stands
in the forest register (§2, "Private stands"). Cadastre `omvorm` values seen: Eraomand, Riigiomand,
Munitsipaalomand, Kinnistamata eraomand, Segaomand, Avalik-õiguslik omand (also spelled
Avalik-oiguslik omand), Omandi ulatus selgitamisel, and empty.

## 2. Forest stands: `metsaregister:eraldis` (Keskkonnaagentuur)

Valid forest stands. **Stands carry the cadastral number**, so no spatial query is needed.

```
https://gsavalik.envir.ee/geoserver/metsaregister/ows?service=WFS&version=2.0.0
  &request=GetFeature&typeNames=metsaregister:eraldis
  &outputFormat=application/json&srsName=EPSG:4326
  &cql_filter=katastri_nr='21401:001:0123'
```

Sample: 21401:001:0123 (state forest) → 255 stands in 27 quarters, 354 KB with geometry.

| Field | Meaning | Example | Notes |
| --- | --- | --- | --- |
| `id` | stand ID | `1688553` | internal; links to `eraldis_element.eraldis_id`. Users never see it. |
| `katastri_nr` | cadastral number | `21401:001:0123` | the filter field |
| `kvartali_nr`, `eraldise_nr` | quarter, stand number | `SJ286`, `14` | how people name a stand: **SJ286-14** |
| `pindala` | area | `1.1` | **ha** (the cadastre uses m²) |
| `invent_kp` | inventory date | `2012-01-01Z` | public → "older than 10 years" check is possible |
| `peapuuliik_kood` | main species | `MA` | code (kl_puuliik) |
| `kasvukoht_kood` | site type | `SM` | code (kl_kasvukoht) |
| `omandivorm_kood` | ownership form | `R` | code (kl_omandivorm) |
| `boniteedi_kood` | site class | `4` | |
| `arengukl_kood` | development class | `K` | code, no classifier layer (§4) |
| `keskm_vanus` | mean age | `98` | can differ from the composition rows' `vanus` (§3) |
| `korgus` | height, m | `17.5` | |
| `taius_1`, `rpindala_1` | stocking %, basal area (1st storey) | `48`, `15.5` | `_2` = 2nd storey |
| `tagavara_1_ha`, `_2_ha`, `_y_ha`, `_s_ha`, `_l_ha` | growing stock m³/ha | `125` | `_1`/`_2` = storeys. `_y` is **not** a total (SJ286-14: `_1` 125, `_y` 0); probably single trees (storey code Y). `_s`, `_l` unconfirmed. Mostly empty for private persons' stands (below) |
| `keskm_raievanus`, `juurdekasv`, `kuivendatud`, `tuleohu_kood`, `liitus_a`, `puude_arv*` | felling age, increment, drained, fire risk, closure, tree counts | | |
| `sys_id`, `versioon`, `registreerimise_kp`, `vkood`, `mkood` | system fields | | not needed |

**Stand numbers repeat across quarters.** On the sample parcel, stand number 14 appears 6 times;
quarter + number is unique (0 duplicates of 255). Private stands have no quarter (below), so the
number is all there is, and it can repeat too.

**Private stands** (checked 2026-11-13 on samples of 200–300 stands and 120 private parcels):
- They are present. Stands by ownership code: R 653k, F (private person) 576k, J (company) 522k,
  A 7.9k, Y 6.5k, M 4.8k, others < 300; 1.77M in total.
- **F stands lack most measurements**, for old and new inventories alike: `taius_*`, `rpindala_*`,
  `tagavara_1_ha`, `juurdekasv`, `keskm_raievanus` are filled in ~2 % of rows. Filled: area,
  inventory date, site type, main species, site class, development class, height (~98 %), mean
  age (~90 %). J stands are nearly as complete as state stands.
- **`kvartali_nr` is null or `-`** for private stands, so a stand is named by its number alone.
- **Stand numbers can repeat** within a private parcel: 2 of 120 parcels, both an old and a newer
  row with the same number (e.g. 30101:001:0044: stand 13 inventoried 2002-06-20 with quarter `-`,
  and 2021-02-26 with quarter null).
- **No stands at all** for 13 of 120 private parcels with ≥ 3 ha forest land (e.g. 20301:001:0027).
  Also common for municipal, mixed and "Omandi ulatus selgitamisel" parcels. The register just has
  no stand data for them; there is no flag that says why.
- Sample private parcels with stands: 10501:001:0003 (7 F stands).

**Several units at once** (checked 2026-11-16): `katastri_nr IN ('…','…')` works and returns the
stands of all units in one response (property 149838's 3 units: 28 stands in about 2 s). **The
same stand number occurs in two units of one property**: stands 1 and 2 are in both
35402:003:0542 and 28401:001:0640 (private, no quarter). Fixtures, one per unit (the fake WFS
combines them for `IN`): `metsaregister/eraldis_28401-001-0640.json` (21 stands),
`eraldis_35402-002-0664.json` (5), `eraldis_35402-003-0542.json` (2). Property 641740 (Kõnnu,
Tõrva vald) has no stands at all.

**Quarter names** (checked 2026-11-13 on 25,000 stands sampled across the register): `SJ286`
style (two letters + 3 digits) by far most common, also `T12`, `T208`, `T3`; otherwise null or
`-`. The stand name pattern `^[A-Z]{1,4}\d{1,5}$` for the quarter covers all of them.

## 3. Stand composition: `metsaregister:eraldis_element`

One row per species per storey of a stand. **No geometry.**

```
...&typeNames=metsaregister:eraldis_element&outputFormat=application/json&cql_filter=eraldis_id=1688553
```

Fields: `eraldis_id` (= `eraldis.id`), `rinne_kood` (storey), `puuliik_kood` (species),
`osakaal` (share), `vanus`, `korgus`, `diameeter`, `rinnaspindala`, `tagavara`, `arv`,
`enamus` (dominant in its storey), `sunniaasta`, `paritolu`.

Sample SJ286-14: one row, storey 1, `MA` 100 %, age 87, 16 m, 24 cm, 125 m³/ha, enamus = true.

**Ages can disagree with the stand.** SJ286-14 has `keskm_vanus` = 98 on the stand but `vanus` = 87
here (inventory 2012); 87 + 14 years would be 101, so neither is simply "projected to today". This
is the register's data, not ours to fix: show the values as they are, with the inventory date, and
point out the difference when both are shown.

**Private persons' stands:** composition rows are present with species, share, age and height
(~90–100 %), but `diameeter`, `rinnaspindala`, `tagavara` and `arv` are filled in only ~5 %.
`osakaal` is a percentage: a storey's shares add up to 100, and values 1–9 occur.

**The same species can appear twice in one storey**, as separate generations with their own age
(e.g. 30101:001:0044 stand 24: storey 1 has MA 75 % age 65 and MA 5 % age 90). The tool keeps them
as separate rows and adds them up for the composition formula, so each code appears once.

Storey `A` (põõsa, shrubs) holds shrub species such as `KD` kadakas, `PK` paakspuu, `SP` sarapuu,
usually at 100 % with no age.

Storey `-` is a stand **not divided into storeys**, e.g. a young stand on a regeneration area
(22401:003:0169 stand 12, inventory 2024: `-` LM 60 % + KS 40 %, age 2, 1000 trees, `enamus` on
LM; `keskm_vanus` null). It is the stand itself, so the tool lists it first, before the single
trees (`Y`: three 75-year-old birches and one alder left from the previous stand).

`osakaal` = 0 occurs: a species present below 1 % (the one alder above, `arv` = 1). It is left
out of the composition formula; the popup shows it as "< 1 %".

## 4. Code lists

The forest register uses codes everywhere. The service has four classifier layers, each a small
table of `kood` → `kirjeldus` without geometry (checked 2026-11-13):

| Layer | Rows | Used by | Examples |
| --- | --- | --- | --- |
| `metsaregister:kl_puuliik` | 30 | `peapuuliik_kood`, `puuliik_kood` | MA mänd, KU kuusk, KS kask, HB haab, LM sanglepp, LV hall lepp |
| `metsaregister:kl_kasvukoht` | 28 | `kasvukoht_kood` | SM sambliku, PH pohla, MS mustika, JK jänesekapsa, MO mustika-kõdusoo |
| `metsaregister:kl_omandivorm` | 12 | `omandivorm_kood` | R Riigiomand, F Eraomand, füüsiline isik, J Eraomand, juriidiline isik, M Munitsipaalomand |
| `metsaregister:kl_rinne` | 6 | `rinne_kood` | 1 esimene, 2 teine, J järelkasvu, Y üksikpuude, A põõsa, `-` |

Names are lower case except ownership forms. There is **no layer for `arengukl_kood`**
(development class). Codes in use: `A`, `S`, `N`, `L`, `K`, `V`, `Y`, `-`. Per the forest
management guide (Metsa korraldamise juhend): A lage ala, S selguseta ala (confirmed 2026-11-13:
the guide's annex defines it as a regenerating area with at least 500 viable saplings per ha),
N noorendik, L latimets, **K keskealine mets**, V valmiv mets, **Y küps mets**.

**Codes outside the lists occur.** 10501:001:0003 has stands with `kasvukoht_kood` = `KS`, which
is not in `kl_kasvukoht` (it is the species code for kask). The tools pass unknown codes through
as they are.

Cadastre purpose codes (`siht*`) are ASCII upper case with the diacritics dropped (`ARIMAA`,
`ULDKASUTATAV_MAA`); spec 02 maps them with a generic rule plus 6 overrides.

## Open questions

Answered 2026-11-13: private stands (§2), classifier layers (§4). Ages that disagree are treated as
a register data issue to point out, not something to resolve (§3).

1. **A parcel with no forest:** fetch one as a fixture (`mets` null or 0, no stands).
2. ~~Quarter name format~~: answered 2026-11-13 (§2).
3. **`KS` as a site type code** (§4): a register data issue or an old code? Not in `kl_kasvukoht`.

## 5. Basemap tiles (Maa- ja Ruumiamet)

Checked 2026-11-13. Tile service at `https://tiles.maaamet.ee/tm/tms/1.0.0/` (list of layers at
that URL; WMTS capabilities at `https://tiles.maaamet.ee/tm/wmts?service=WMTS&request=GetCapabilities`).

- Each map comes in two projections: `@LEST` (EPSG:3301, the Estonian grid) and, for some, `@GMC`
  (EPSG:3857, Web Mercator). Web Mercator layers: `kaart` (map, .png), `hallkaart` (grey map),
  `foto` (orthophoto, .jpg), `hybriid` (labels for over the photo, .png). Only-`@LEST` layers
  include `epk_v` (Põhikaart), `reljeef`, `topo`.
- **TMS y-axis** (counted from the bottom): the sample parcel's zoom-10 tile is
  `kaart@GMC/10/581/716.png`; the XYZ index 307 returns an empty 116-byte PNG. Zoom 18 works.
- `Access-Control-Allow-Origin: *`, `Cache-Control: max-age=432000` (5 days).

## 6. Nature protection: EELIS (Keskkonnaagentuur)

Checked 2026-11-17 (spec 08). This is the WFS of the Estonian Nature Information System (EELIS):

```
https://gsavalik.envir.ee/geoserver/eelis/ows?service=WFS&version=2.0.0
  &request=GetFeature&typeNames=eelis:kr_kaitseala
  &outputFormat=application/json&srsName=EPSG:4326
  &CQL_FILTER=BBOX(shape,24.4857,58.1520,24.5314,58.2124,'EPSG:4326')
```

- GeoServer WFS 2.0.0, 103 feature types, GeoJSON as above (`[lon, lat]` with
  `srsName=EPSG:4326`). Licence CC BY 4.0, attributed to Keskkonnaagentuur unless a layer says
  otherwise. The same service has a WMS; we use the WFS (the bot needs the attributes, the map
  popup the shapes).
- **No layer carries a cadastral number**, so the query is spatial. The geometry field is `shape`
  in all 10 layers we use, and `BBOX(shape,minLon,minLat,maxLon,maxLat,'EPSG:4326')` works in
  CQL (lon/lat order with the CRS given). Each layer answers in 0.1–0.6 s.
- **A box returns whole features**, not cut to the box: a hoiuala along a river comes in full.
  Largest so far: Ihamaru-Tilleoru loodusala 392 KB, Ahja jõe hoiuala 295 KB, Luitemaa
  piiranguvöönd 165 KB, Hilba jõe hoiuala 152 KB (compact JSON, one feature each).
- The box also catches features that don't come near the land, so the backend measures the
  real overlap and distance with shapely (spec 08 §5.3). It is even a little generous: three
  saved features lie up to 0.0003° (~20 m) outside the box asked for (probably the box grows
  when the service turns it into its own grid). The fake WFS keeps to the box exactly.

### 6.1 Layers and fields

All layers also have `sys_id`, `versioon`, `id` and sometimes admin fields (`aluskaart`); not
needed, except `id` to link zones (below). The GeoServer feature ID (`kr_kaitseala.578`) is
unique within a layer.

| Layer | What | Geometry | Fields we use |
| --- | --- | --- | --- |
| `kr_kaitseala` | kaitseala (nature reserve, landscape protection area, national park, protected park, older forms) | (Multi)Polygon | `id`, `nimi`, `tyyp`, `kr_kood` (`KLO1000282`), `valitseja` (Keskkonnaamet) |
| `kr_looduslik_skv`, `kr_hooldatav_skv` | sihtkaitsevöönd, natural / managed | (Multi)Polygon | `nimi` ("Luitemaa LKA, Luidete skv."), `tyyp` (`KLKA;S`, `KLKA;H`), `kr_kood`, `valitseja`, `ala_id` |
| `kr_piirang` | piiranguvöönd | (Multi)Polygon | as the zones above; `tyyp` `KLKA;P` |
| `kr_hoiuala` | hoiuala | (Multi)Polygon | `nimi`, `kr_kood` (`KLO2000250`), `valitseja`; `tyyp` is always `H` |
| `kr_loodusala`, `kr_linnuala` | Natura 2000 site: habitats / birds | (Multi)Polygon | `nimi`, `kr_kood` (`RAH0000615`), `rah_kood` (EU site code, `EE0040351`); no `valitseja`; `tyyp` `7` / `6` |
| `kr_vep` | vääriselupaik (key habitat) | (Multi)Polygon | `nimi` ("VEP nr.152066"), `kr_kood`, `staatus`, `veptyyp` ("Männikud ja männisegametsad"); also `tyyp` "Vääriselupaik" and `vepkaasnev` (null so far) |
| `kr_yksikobjektid` | kaitstav looduse üksikobjekt (protected tree, boulder, spring…) | **Point or Polygon** | `id`, `nimi` ("Karu käpajälgedega mänd"), `tyyp` ("üksikpuu (puu)", "rändrahn (rändrahn)", "allikas (pinnavorm)"; 1,065 rows), `kr_kood`, `valitseja` |
| `kr_yksikobjekti_kaitsetsoon` | the protection zone around an object | Polygon | `nimi` ("Varangu Siniallikate piiranguvöönd"), `ala_id`, `voond_ulat` (zone width in m: 50, 10, **or null**) |

- **`ala_id` links a zone to its kaitseala's `id`** (the Luitemaa skv and pv zones →
  473975017, Luitemaa looduskaitseala). Zones exist for `KLKA`, `KMKA` (Uulu-Võiste MKA, Leina
  skv., `KMKA;S`) and `KRP`. In `kr_yksikobjekti_kaitsetsoon`, `ala_id` is the object's `id`
  (Põdra kivi's zone → 856).
- **`kr_kaitseala.tyyp`** in 841 rows: `KP` 318 (kaitsealune park), `KLKA` 245
  (looduskaitseala), `KMKA` 150 (maastikukaitseala), `VP` 61, `PS` 57, `KRP` 6 (rahvuspark),
  `VK` 4. `VP` and `PS` are mostly old parks, groups of old trees and avenues ("Meeksi park",
  "Jõepere põlispuud"); `VK` is mixed ("Kivisaare liigikaitseala", "Võhandu jõe ürgorg"). Their
  exact meaning is unknown; we label them "kaitseala".
- **Protected objects are not always points:** "Kullamäe männid" (a group of pines, `tyyp`
  "puuderühm, salu (puu)", near 10501:001:0003) is a Polygon, and its zone has `voond_ulat`
  null.
- **`kr_vep.staatus`:** "On kehtiv leping" 463, "Ei ole kehtivat lepingut" 17,015 of 17,478.
- A loodusala and a linnuala often cover the same area under the same `rah_kood` (Luitemaa,
  EE0040351).

### 6.2 Samples

Fixtures: `eelis/<layer>_<sample>.json` (layer without `eelis:`), the full responses of all 10
layers for the land's bounding box grown by 600 m (a margin over the 500 m radius), empty ones
included. 1.4 MB in all: 21401-001-0123 483 KB, 149838 903 KB, 641740 50 KB, 10501-001-0003
6 KB. The fake WFS emulates `BBOX` over them.

| Sample | Land | In the box |
| --- | --- | --- |
| `21401-001-0123` | unit 21401:001:0123 (state forest, Surju), 628.7 ha | Luitemaa LKA and Uulu-Võiste MKA, 3 looduslikud + 5 hooldatavad skv, 2 pv, Luitemaa hoiuala, Luitemaa and Uulu-Võiste loodusala, Luitemaa linnuala, 46 VEPs |
| `149838` | property 149838 (union of 28401:001:0640, 35402:002:0664, 35402:003:0542), 33.0 ha | Ihamaru LKA with a skv and a pv, Ahja jõe, Hilba jõe and Palojärve hoiuala, Ihamaru-Tilleoru and Palojärve loodusala, 19 VEPs, a boulder and its zone |
| `641740` | property 641740 (union of 20301:002:0961, 0962, 0963), 3.6 ha | Taagepera mõisa park (`KP`), Pilpa LKA and its skv, 5 VEPs |
| `10501-001-0003` | unit 10501:001:0003 (private), 10.4 ha | 1 VEP, Kullamäe männid (Polygon) and its zone |

Measured with shapely in local metres (spec 08 §5.3), within 500 m:

| Land | Overlaps | Borders (slivers) | Nearby |
| --- | --- | --- | --- |
| 21401:001:0123 | Luitemaa LKA 99.7 %; skv Vanamänniku 48.6 %, Luidete 36.4 %, Tolkuse 11.1 %, Kükametsa 3.6 %; Luitemaa loodusala and linnuala 99.7 %; 39 VEPs | Maasikaraba skv (34 m²) | Luitemaa pv and hoiuala (20 m), Uulu-Võiste MKA, its Leina skv and loodusala (140 m), Piirumi skv (430 m), 7 VEPs |
| property 149838 | none | Ahja jõe hoiuala (784 m²), Hilba jõe hoiuala (206 m²), Ihamaru-Tilleoru loodusala (990 m²), Ihamaru LKA and skv (touch) | Palojärve hoiuala and loodusala (430 m), 3 VEPs |
| property 641740 | Taagepera mõisa park 7.1 % (2,580 m²) | | Pilpa LKA and skv (100 m), 1 VEP |
| 10501:001:0003 | | | 1 VEP (70 m) |

The boulder near 149838 and Kullamäe männid near 10501:001:0003 are in the 600 m box but more
than 500 m away.

### 6.3 Overlap or border: the 5 m edge

**Boundaries drawn along the same line overlap by slivers**: a protected area's outline and a
cadastral unit's differ by a few metres, so the area "overlaps" the unit by a strip of up to
~1,000 m² (property 149838). A minimum area can't tell that from a real overlap; how far the
area reaches into the land mostly can. Spec 08 counts an area as overlapping only if it meets
the land shrunk inward by 5 m (`PROTECTION_EDGE_M`).

Checked on all cadastral units around the three samples with areas (1,032 unit × area pairs
within 5 m of each other; how deep the area reaches into the unit, by bisection on
`land.buffer(-d)`):

- Below 2 m: 257 pairs (touching lines and thin slivers). 50 m or more: 397 (real overlaps).
  In between the depths are **spread out, with no clear gap**: 2–5 m 145 pairs, 5–10 m 79,
  10–50 m 154.
- Slivers are 2–3.5 m wide on average (2 × area / perimeter of the intersection) but reach
  up to ~8 m deep at points: 35402:002:0050 (Sandri) × Hilba jõe hoiuala is 5.1 m deep,
  2,445 m² in 5 pieces, mean width 2.1 m → **sorted as overlaps**, though it looks like a sliver.
- **Property 641740's overlap is such a strip too:** Taagepera mõisa park meets units 0961, 0962
  and 0963 in strips 2.8–4.6 m wide on average, at most 3.2, 7.4 and 6.7 m deep. For the
  property it is `overlaps` (7.1 %, via 0962 and 0963); unit 20301:002:0961 on its own has it as
  `borders` (3.2 m deep, 6.6 % of a 0.2 ha unit). Whether the park really reaches into these
  units can't be told from the data.
- 35402:002:0664 (Ronni, in 149838) × Hilba jõe hoiuala: 3.1 m deep, mean width 1.8 m →
  `borders`, as intended.

No other value separates the cases clearly better (a sliver at 5.1 m, a possibly real overlap
at 3.2 m), so **5 m stays** (spec 08 §13.2). The bot reports the share, so such a strip shows
as a small percentage. A later step could judge by the intersection's mean width instead of its
depth.
