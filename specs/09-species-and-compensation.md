# Spec 09: Protected species and forest compensation zones

> Ninth step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Builds on
> [spec 08](08-nature-protection.md), which left "other EELIS layers" out (§2). This spec adds
> four more EELIS layers to the same protection lookup: the sites of category III protected
> species, and the forest compensation areas (`toetus_mets`), which show protection zones that
> the public kaitseala layers don't have.
> Goal: a forest owner whose land lies in a zone that EELIS keeps out of its public area layers
> (typically a species protection site, püsielupaik), or holds a protected species, sees it on
> the map and hears it from the bot, as far as the public data shows it.

## 1. Goal

Oliver looks at his property ANELI (kinnistu 2333908, unit 81501:004:0038, 30.1 ha in
Tudulinna küla). Today the map shows nothing on the land: the nearest areas are Muraka loodusala
(150 m) and two VEPs, so the "Looduskaitse" layer stays off. But 3.95 ha of the unit is a
**sihtkaitsevöönd** for which a Natura forest compensation is paid in 2026, and a site of the
väike-kärbsenäpp (a category III protected bird) covers a fifth of it.

After this spec the bot says, after its summary: 3.95 ha (13.1 %) of the unit is in a
sihtkaitsevöönd according to the forest compensation data; the public data doesn't say which
protected area it belongs to (it may be a species protection site, whose location isn't
public), Keskkonnaamet knows; and the unit has sites of two category III protected species,
väike-kärbsenäpp (21.6 %) and harilik kopsusamblik. On the map the layer is on by itself; the
zone and the two species sites are drawn, and clicking them shows their details.

## 2. Scope

### In
- Data findings in `docs/data-notes.md` §6, with fixtures, ANELI as a new sample (§4).
- Four more layers in the protection lookup: `toetus_mets`, `kr_loomad_iii`, `kr_taimed_iii`,
  `kr_seened_samblikud_iii` (§5). Same query, same box, same no-partial-results rule.
- Their summaries in `protection` for the model (§6), their features on the map with styles,
  legend and popup rows (§7), prompt rules and glossary (§8).

### Out
- **Category I and II species and püsielupaigad:** their locations are not public (Looduskaitse-
  seadus § 53; no layer in the WFS or the WMS). Not possible, not attempted. The bot says so
  when asked (§8).
- **Which protected area a compensation zone belongs to:** `toetus_mets` doesn't say. Not
  guessed.
- Compensation amounts (not in the data) and who gets them.
- Observation records (`liigi_alamkirjed_avalik`): the per-visit records behind a species site;
  the site layers are enough. Species without protection status (`kaitsestaatuseta_liigid`),
  alien species (`kr_voorliik`), Natura habitat types (`natura_elupaik`).
- Trimming large shapes to the box before they go to the map (agreed 2026-11-17: later). A
  site along a river comes whole (§4: 1.4 MB at property 149838); accepted for now.

## 3. Terms

| Term in code | Estonian | What it is | EELIS layer |
| --- | --- | --- | --- |
| forest compensation zone | metsatoetuse vöönd | a part of one cadastral unit for which a nature-protection forest compensation is paid this year, with the zone type it is paid for | `toetus_mets` |
| species site | kaitsealuse liigi leiukoht | a site where a category III protected species was recorded | `kr_loomad_iii`, `kr_taimed_iii`, `kr_seened_samblikud_iii` |

In code: `compensation_zone` and `species_site` (kinds, §5.1).

## 4. What the data supports

Checked against the live EELIS WFS on 2026-11-17. T1 moves this into `docs/data-notes.md` §6.

- **Geometry field** is `shape` in all four layers, so the same `BBOX(shape,…)` filter works.
- **`toetus_mets`** ("Looduskaitselised metsahüvitised"), 33,980 rows, all Polygon:
  - `tunnus`: the cadastral unit the area belongs to; **every polygon lies within its unit**
    (ANELI: 3.95 ha stated, 3.95 ha measured, 100 % inside). One unit can have several (`ala_nr`).
  - `tyyp`: "Natura metsatoetus" 30,688, "Siseriiklik metsatoetus" 3,292.
  - `voond_liik`: "Piiranguvöönd" 17,835, "Sihtkaitsevöönd" 12,774, "Siseriiklik
    piiranguvöönd" 3,371.
  - `ala_tyyp`: "Natura" 27,887, "PV väljaspool Natura" 3,371, "SKV väljaspool Natura" 2,606,
    "Mõlemad skv variandid" 116.
  - `pindala_ha`, `aasta` (only "2026" today: the layer holds the current year), `kr_kood`
    (`NMT0039337`).
  - **Only where a compensation is paid:** a unit in a zone without one (no application, state
    land) has no polygon. So a polygon proves a zone; no polygon proves nothing.
- **Compensation zones vs. the public area layers.** 12 random areas of each `ala_tyyp`, and how
  much of each lies in the public zones, kaitsealad and hoiualad:

  | `ala_tyyp` | In no public zone, kaitseala or hoiuala |
  | --- | --- |
  | SKV väljaspool Natura | 11 of 12 |
  | PV väljaspool Natura | 4 of 12 (the other 8: 100 % in a kaitseala's piiranguvöönd) |
  | Natura | 0 of 12 (always in a loodusala; sometimes the zone type is new: a "sihtkaitsevöönd" where the public layers have only a loodusala or a piiranguvöönd) |
  | Mõlemad skv variandid | 2 of 12 (many only partly covered) |

  So outside Natura they are often the **only public trace of a zone**, most likely of a
  püsielupaik (its zones are sihtkaitsevöönd and piiranguvöönd, its location is restricted).
- **Species layers** (`kr_loomad_iii` 24,480 rows, `kr_taimed_iii` 46,662,
  `kr_seened_samblikud_iii` 3,010): `nimi` "Ficedula parva (väike-kärbsenäpp)" (Latin, then the
  Estonian name in brackets), `tyyp` with a code ("424 Linnud", "113 Katteseemnetaimed",
  "300 Samblikud"), `kr_kood` (`KLO9132057`), `vaatluskpv` ("2022.04.19", "2009" or null),
  `liik_id`. Mostly Polygon and MultiPolygon, **some Points** (a valge-toonekurg nest).
  `tyyp` values: animals: Linnud 17,705, Kahepaiksed 3,570, Putukad 1,965, Kalad 403,
  Liblikalised 293, Roomajad 196, Imetajad 177, Limused 89, Mardikalised 82; plants:
  Katteseemnetaimed 37,113, Lehtsamblad 5,227, Sõnajalgtaimed 3,323, Helviksamblad 999; fungi
  and lichens: Samblikud 2,209, Seened 801.
- **Several species share one site**: four birds on the same 1,000 ha polygon at
  21401:001:0123 (sookurg, väikekoovitaja, rüüt, teder), so the same shape comes once per
  species.
- **The samples** (within 500 m; % of the land):

  | Land | `toetus_mets` | Species sites |
  | --- | --- | --- |
  | 21401:001:0123 | 36 nearby, all "Natura", none on the unit (state forest) | 13 animal (4 birds on 11.1 %, 2 on 0.1 %), 5 plant (1 on the unit); `kr_loomad_iii` box 972 KB |
  | property 149838 | 3 nearby ("Natura") | 4 animal on it (fish along the river, ≤ 0.5 %), 9 plant (2 on 1.4 %), 1 lichen nearby; `kr_loomad_iii` box **1.4 MB** |
  | 10501:001:0003 | **"SKV väljaspool Natura" on 8.0 %**, 2 nearby | 1 plant nearby (66 m) |
  | property 641740 | none | 1 animal Point nearby (315 m) |
  | **81501:004:0038 (ANELI, new)** | **"SKV väljaspool Natura" on 13.1 %**, 6 nearby | väike-kärbsenäpp 21.6 %, harilik kopsusamblik 0.9 %, 3 more nearby |

  10501:001:0003 changes spec 08's manual-run expectation ("at most a short line about the
  VEP"): it now also has a zone (§10).

## 5. Lookup

### 5.1 Layers
Four rows added to `LAYERS` (and `Kind`, `LABELS`). The order stays smallest first:

| `kind` | Layer(s) | Label (Estonian) | New position |
| --- | --- | --- | --- |
| `species_site` | `kr_loomad_iii`, `kr_taimed_iii`, `kr_seened_samblikud_iii` | the Estonian species name (§5.2) | after `key_habitat` |
| `compensation_zone` | `toetus_mets` | from `voond_liik`, lower case: "sihtkaitsevöönd", "piiranguvöönd", "siseriiklik piiranguvöönd" | after `species_site`, before `strict_zone` |

`Layer` gets an optional `group` for the species layers: "loomad", "taimed", "seened ja
samblikud".

### 5.2 Fields
- **Species name:** `nimi` "Latin (Estonian)" → `species` the Estonian name, `species_latin`
  the Latin one. Without brackets: `species` = the whole `nimi`, `species_latin` null.
- **Taxon group:** `tyyp` without the leading code, lower case: "424 Linnud" → "linnud".
- **Observed:** `vaatluskpv` "2022.04.19" → "2022-04-19", "2009" → "2009"; anything else, null.
- **Compensation:** `voond_liik` (the label), `tyyp` (`scheme`: "Natura metsatoetus"), `ala_tyyp`
  (`area_type`), `aasta` (`year`), `tunnus` (`cadastral_id`).
- **`in_listed_area`** (compensation zones): true when at least 90 % of the zone lies in the union
  of the lookup's `strict_zone`, `limited_zone`, `protected_area` and `conservation_area`
  features (any relation; a containing area is never farther than the zone, so it is in the
  lookup). Natura sites don't count: they say nothing about a zone. Measured in the same local
  metres as §5.3 of spec 08. False is the case this spec is for: a zone the public area layers
  don't show.

### 5.3 Query, overlap, errors
Unchanged from spec 08 §5.2–5.3: one request per layer (now 14, all at once), the same box and
filter, the same `relation` / `overlap_pct` / `distance_m`, the 5 m edge. A failed layer fails
the lookup. The species layers' features come whole (a 1,000 ha bird site, a fish site along a
river), and are sent to the map whole (§2, Out).

## 6. Result for the model

Two new keys in `protection`, after `objects_truncated`:

```jsonc
"compensation_zones": [          // only the ones on the land (overlaps), largest first
  { "zone": "sihtkaitsevöönd", "scheme": "Natura metsatoetus", "area_type": "SKV väljaspool Natura",
    "year": "2026", "overlap_pct": 13.1, "overlap_ha": 3.95, "in_listed_area": false }
],
"compensation_zones_nearby": 6,  // bordering or nearby, counted
"species": [                     // one per species on the land (overlaps), largest share first
  { "species": "väike-kärbsenäpp", "species_latin": "Ficedula parva", "group": "loomad",
    "taxon": "linnud", "overlap_pct": 21.6, "observed": "2022-04-19" },
  { "species": "harilik kopsusamblik", "species_latin": "Lobaria pulmonaria",
    "group": "seened ja samblikud", "taxon": "samblikud", "overlap_pct": 0.9, "observed": "2024-04-12" }
],
"species_truncated": false,
"species_nearby": 3              // distinct species with a site within the radius but not on the land
```

- **Compensation zones:** the overlapping ones, at most `MAX_PROTECTION_AREAS`; the rest are
  rare (they lie inside one unit each). Bordering and nearby ones only counted: they belong to
  neighbours' units.
- **Species:** one entry per species (by `species_latin`, else `species`): its largest
  `overlap_pct` and its latest `observed`. At most `MAX_PROTECTION_SPECIES` (10), then
  `species_truncated`. `species_nearby` counts distinct species with no site on the land.
- Nothing found: `compensation_zones: []`, `compensation_zones_nearby: 0`, `species: []`,
  `species_nearby: 0`.
- These count as "something within the radius" for the EELIS citation (spec 08 §6.3).
- Never: geometry, `sys_id`, `id`, `versioon`, `aluskaart`, `liik_id`, `kr_kood` of a species
  site.

## 7. Map

### 7.1 Features
`map_properties` adds, by kind (left out when null, as today):

| Property | Kind | Notes |
| --- | --- | --- |
| `name` | both | species: the Estonian name; compensation: `"<scheme> <year>"` ("Natura metsatoetus 2026") |
| `species_latin`, `taxon`, `observed` | `species_site` | §5.2 |
| `area_type`, `in_listed_area` | `compensation_zone` | §5.2 |

`label` is §5.1's label (the species name, or the zone type).

### 7.2 Frontend
- `PROTECTION_KINDS` gets the two kinds in §5.1's order; `ProtectionProperties` the new optional
  fields.
- **On by itself:** unchanged rule, so an overlapping species site or compensation zone turns
  the layer on (ANELI).
- **Styles** (to check by eye, like spec 08 T8; still none of blue, fuchsia, red):

  | Kind | Style |
  | --- | --- |
  | `compensation_zone` | dark red-brown (as sihtkaitsevöönd) outline 1.5 px, **dashed**, fill at 15 % |
  | `species_site` | violet outline 1.5 px, short dashes, no fill (shared sites are drawn several times; fine) |

- **Points:** a species site can be a Point. Points go to the objects layer with a small round
  violet marker, not the square of the protected objects. `splitProtection` splits by geometry
  type, not only by `kind === 'object'`.
- **Legend:** "Metsatoetuse vöönd", "Kaitsealuse liigi leiukoht (III)".
- **Popup rows** (spec 08 §8.4 format: title in bold, one detail line):
  - species site: title "väike-kärbsenäpp" (the label); detail "Ficedula parva · linnud ·
    III kategooria · vaadeldud 19.04.2022 · katab 21,6 % katastriüksusest";
  - compensation zone: title "sihtkaitsevöönd · Natura metsatoetus 2026"; detail "SKV
    väljaspool Natura · ei ole avalikel kaitsealade kihtidel" (only when `in_listed_area` is
    false) "· katab 13,1 % katastriüksusest".
  - The stand popup's "Looduskaitse" section shows their titles like the others.

## 8. System prompt

In `agent/prompts/system.md`:
- **What the tools cover:** add category III protected species sites and forest compensation
  zones to the protection line. In "do not cover": "protected species sites" becomes "the sites
  of category I and II protected species and species protection sites (püsielupaigad), which are
  not public".
- **Compensation zones** on the land: one sentence with the zone type and the share or hectares
  ("Metsatoetuse andmetel on katastriüksusest 3,95 ha (13,1 %) sihtkaitsevööndis."). When
  `in_listed_area` is false, add that the public data doesn't show which protected area the zone
  belongs to, that it **may** be a species protection site, whose location isn't public, and
  that Keskkonnaamet can say more. Never name a species or area for it. When `in_listed_area`
  is true and the same zone type is already in `areas`, don't repeat it. Never mention money or
  who is paid.
- **Species:** one sentence naming the species on the land with their shares, Estonian names
  ("Katastriüksusel on III kategooria kaitsealuste liikide väike-kärbsenäpi (21,6 %) ja hariliku
  kopsusambliku leiukohad."); with more than three, name the three largest and say how many
  others. Nearby species: only when asked, as a count. When asked about protected species in
  general, add that sites of category I and II species are not public, so their absence from
  the data means nothing.
- **Meaning:** as for areas: no claims about what may be done; Keskkonnaamet decides.
- **Glossary:** kaitsealune liik and kaitsekategooria (I strictest, III least strict; I and II
  locations not public), püsielupaik, metsatoetus (Natura metsatoetus, siseriiklik metsatoetus:
  compensation for private forest land in protected zones).
- **Map** sentence: the „Looduskaitse“ layer also shows species sites and compensation zones.

## 9. Settings

| Setting | Default | Notes |
| --- | --- | --- |
| `MAX_PROTECTION_SPECIES` | `10` | species listed for the model |
| `PROTECTION_LISTED_AREA_SHARE` | `0.9` | a compensation zone this much inside a public area is `in_listed_area` |

## 10. Tests and docs

- Fixtures in `tests/fixtures/eelis/` for the four new layers and every sample
  (`<layer>_<sample>.json`, empty collections included), and ANELI as a new sample: its ten old
  layers too, `kataster/ky_kehtiv_81501-004-0038.json` and `kataster/kinnistu_2333908.json`
  (its property, one unit: the tool counts the property's units). The fake WFS's `eelis:` branch
  needs no change beyond the files (it already emulates `BBOX` per layer; a layer without files
  answers empty).
- Unit tests: name parsing (with and without brackets), `vaatluskpv` forms, taxon group,
  `in_listed_area` on hand-made shapes (inside, 50 % inside, inside only a Natura site), the
  species grouping (one species on two sites, latest date), the counts.
- Tool tests on ANELI: `compensation_zones` with `in_listed_area: false`, two species. Existing
  samples: new keys present and as §4's table says.
- Frontend: legend rows, popup rows, point species sites in the objects layer, `anyOverlaps`
  with a species site.
- Docs: `docs/data-notes.md` §6 (the four layers, the comparison table, the restricted data),
  backend README (the new result keys and setting), CLAUDE.md if the layer list is named there.
- Manual run, noted in the tasks file: ANELI (zone sentence with "may be a species protection
  site", the two species, layer on); 10501:001:0003 (its 8 % zone); 21401:001:0123 (no
  repeated zone sentence: its compensation zones are only nearby; the four birds on 11.1 %).

## 11. Open questions

Each has a default the implementation follows.

1. **Wording "Metsatoetuse vöönd"** in the legend: default as written; Oliver checks it by eye
   with the styles.
2. **The 90 % share** for `in_listed_area`: from the sample (fully covered ones are 99–100 %,
   partial ones 11–88 %). Default 0.9; T1 checks the five samples.
3. **`aasta`:** only 2026 today. Default: every row is shown with its year; if the layer later
   keeps several years, a follow-up keeps only the latest per unit.
