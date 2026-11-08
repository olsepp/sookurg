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
| `hkood`, `kinnistu`, `ads_oid`, `adob_id`, `muutpohjus`, `oiguslik_alus` | admin IDs and legal basis | | not needed |

**Not found:** a valid-format number that doesn't exist returns `200` with `"features": []` and
`numberMatched: 0`, not an error.

**Ownership vs. stand visibility:** `omvorm` helps explain an empty stand list. If a parcel has
forest land (`mets` > 0) but no stands, the most likely reason is that the owner's inventory isn't
public; for state land it means no data. Confirm this with a real private parcel (open question 1).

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
| `arengukl_kood` | development class | `K` | code |
| `keskm_vanus` | mean age | `98` | see open question 2 |
| `korgus` | height, m | `17.5` | |
| `taius_1`, `rpindala_1` | stocking %, basal area (1st storey) | `48`, `15.5` | `_2` = 2nd storey |
| `tagavara_1_ha`, `_2_ha`, `_y_ha`, `_s_ha`, `_l_ha` | growing stock m³/ha (storeys, total, dead…) | `125` | not public for private forests (spec 5) |
| `keskm_raievanus`, `juurdekasv`, `kuivendatud`, `tuleohu_kood`, `liitus_a`, `puude_arv*` | felling age, increment, drained, fire risk, closure, tree counts | | |
| `sys_id`, `versioon`, `registreerimise_kp`, `vkood`, `mkood` | system fields | | not needed |

**Stand numbers repeat across quarters.** On the sample parcel, stand number 14 appears 6 times;
quarter + number is unique (0 duplicates of 255). Private parcels usually sit in one quarter, so
the number alone is usually enough, but tools must handle the ambiguous case.

## 3. Stand composition: `metsaregister:eraldis_element`

One row per species per storey of a stand. **No geometry.**

```
...&typeNames=metsaregister:eraldis_element&outputFormat=application/json&cql_filter=eraldis_id=1688553
```

Fields: `eraldis_id` (= `eraldis.id`), `rinne_kood` (storey), `puuliik_kood` (species),
`osakaal` (share), `vanus`, `korgus`, `diameeter`, `rinnaspindala`, `tagavara`, `arv`,
`enamus` (dominant in its storey), `sunniaasta`, `paritolu`.

Sample SJ286-14: one row, storey 1, `MA` 100 %, age 87, 16 m, 24 cm, 125 m³/ha, enamus = true.

## 4. Code lists

The forest register uses codes everywhere (`MA`, `SM`, `R`, …). The main spec names the classifier
layers `kl_puuliik`, `kl_rinne`, `kl_kasvukoht`, `kl_omandivorm` in the same service. Load them once
at startup (spec 03). Cadastre purpose codes (`siht*`) are upper-case Estonian names with
underscores; check whether any contain letters like Ä, or whether a lookup table is needed (spec 02).

## Open questions

1. **How do private, non-public stands look?** Absent from `eraldis`, or present with empty
   fields? Needs a private forest parcel to test. Blocks the "not public" logic (spec 03).
2. **Which age is current?** SJ286-14 has `keskm_vanus` = 98 on the stand but `vanus` = 87 in its
   composition row (inventory 2012). Probably one is the age at inventory and the other is
   projected forward, but it's unconfirmed. Must be settled before the bot states an age (spec 03).
3. **Classifier layers:** confirm the names and fields of the `kl_*` layers (spec 03).
4. **A parcel with no forest:** fetch one as a fixture (`mets` null or 0, no stands).
