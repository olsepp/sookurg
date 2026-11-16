# Data notes

What the two public map-data services (WFS) actually return, checked against the live services on 2026-11-08.
Read this before building or changing a tool. Sample responses are saved as test fixtures in
[backend/tests/fixtures/](../backend/tests/fixtures/).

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
| `kinnistu` | property number (probably) | `5765750` | groups the units of one property (§1.2); null for some units |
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
- **What `kinnistu` is, is not yet confirmed.** Name and values suggest the land register's
  property number. To check on Maa- ja Ruumiamet's public map application (which shows a unit's
  kinnistu number): 20301:002:0962 → `kinnistu` `641740`, 21401:001:0123 → `5765750`. Until it
  is confirmed, `kinnistu` is an internal grouping key only, never shown to the user.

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
