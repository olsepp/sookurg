# Spec 09 tasks

> Work breakdown of [09-species-and-compensation.md](09-species-and-compensation.md). Each task
> is small enough to do, test and commit on its own. "§" refers to sections of the spec. Order
> follows the dependencies. Each task's tests must pass before it counts as done; the full check
> list runs in T7. `uv run pytest` must pass without Docker after every task.

## How to work

- Read `CLAUDE.md`, spec 09, spec 08 (§5 and §8: this spec extends them) and
  `docs/data-notes.md` §6 first, then `backend/app/tools/protection.py` and
  `frontend/src/lib/map/protection.ts` / `popup.ts`: the new kinds follow their patterns.
  Spec 09 §4 holds the live findings; trust its numbers (measured on 2026-11-17) over guesses.
- Work on `main`, no feature branch. One commit per task (or a few small tasks together), the
  message naming them, e.g. "Species sites and compensation zones in the lookup (spec 09 T2)".
  Don't push. After each task, mark it done in this file with a short note (as `08-tasks.md`
  does) and commit that too.
- Before committing a backend task: `uv run pytest` and `uv run ruff check . && uv run ruff
  format --check .` (from `backend/`). A frontend task: `npm run check`, `npm run lint`,
  `npm test` (from `frontend/`). Use the Svelte MCP (`svelte-autofixer`) on Svelte files.
- Only T1 talks to the live services (to save fixtures). Everything after uses the fixtures; no
  test calls a live service.
- The open questions (spec §11) have defaults; follow them, don't stop for them.
- Stop and ask Oliver only if the live data contradicts the spec in a way that changes the
  design (e.g. a layer or field is gone).

## Decisions (agreed with Oliver)

- **Layers:** `toetus_mets` (forest compensation zones) and the three category III species
  layers (`kr_loomad_iii`, `kr_taimed_iii`, `kr_seened_samblikud_iii`), in the existing lookup.
  Category I/II species and püsielupaigad are not public; not attempted.
- **Show what the compensation data has**, even though it only covers zones where a
  compensation is paid.
- **Keep the `in_listed_area` flag** (§5.2): it tells a zone the public area layers already show
  from one they don't (ANELI's case), so the bot doesn't repeat known zones and can say when a
  zone isn't on the public layers.
- **Same query as spec 08:** one `BBOX` per layer around the land + 500 m; never more.
- **No trimming** of large shapes for now (§2, Out).

---

## Backend

### T1: Data notes and fixtures (§4, §10) · *needs nothing* · ✅ done (`f9210e6`)
> Done. The live data matched §4: ANELI 13.1 % (3.92 ha measured, `pindala_ha` 3.95),
> väike-kärbsenäpp 21.6 %, kopsusamblik 0.9 %; 10501:001:0003 8.0 %; 21401:001:0123 no zone on
> the unit, four birds on 11.1 %. Differences: ANELI has **2** distinct nearby species (§6's
> example says 3: the third nearby site is a second väike-kärbsenäpp site); one more feature
> came from outside the box (`toetus_mets.31190`, ~45 m, data-notes §6). The 90 % share holds:
> every zone near the samples is 0 %, 99.4 % or 100 % inside the public areas.
- `docs/data-notes.md` §6: a new subsection for the four layers: fields, value counts, geometry
  types, `toetus_mets`'s `tunnus` and "only where paid", the comparison table of §4, the
  category I/II restriction (Looduskaitseseadus § 53: no public layer), the samples table.
- Save fixtures `tests/fixtures/eelis/<layer>_<sample>.json` for the four new layers and the
  four existing samples (`21401-001-0123`, `149838`, `641740`, `10501-001-0003`), and for the
  new sample `81501-004-0038` (ANELI) all **14** layers. Same method as
  spec 08 T1 (see `08-tasks.md` T1): the land's bounds grown by **600 m**,
  `CQL_FILTER=BBOX(shape,minLon,minLat,maxLon,maxLat,'EPSG:4326')`,
  `outputFormat=application/json`, `srsName=EPSG:4326`, WFS 2.0.0, a throwaway script outside
  the repo (`uv run python` has `shapely` and `httpx`), **with the header `User-Agent:
  sookurg-forest-chatbot`** (the services answer 400 without one). Empty responses saved too.
  Compact JSON: the animal layer alone is about 1 MB for `21401-001-0123` and 1.4 MB for
  `149838`.
- ANELI's cadastre: `kataster/ky_kehtiv_81501-004-0038.json` (`tunnus='81501:004:0038'`) and
  `kataster/kinnistu_2333908.json` (`kinnistu='2333908'`, one unit), saved like the existing
  `ky_kehtiv_*` and `kinnistu_*` files.
- Measure on the saved data and **write the values into data-notes** (T2's tests use them):
  per sample, the compensation zones and species sites on the land with `overlap_pct`, and
  `in_listed_area` for each overlapping compensation zone. Check the 90 % share (§11.2) on
  them. Expected (§4): ANELI a "Sihtkaitsevöönd" / "SKV väljaspool Natura" on ~13.1 %,
  `in_listed_area` false, väike-kärbsenäpp ~21.6 %, harilik kopsusamblik ~0.9 %;
  10501:001:0003 a "SKV väljaspool Natura" zone on ~8.0 %, false; 21401:001:0123 no
  compensation zone on the unit, bird sites on ~11.1 %.
- **Tests:** the fake answers an ANELI box with its new features; existing EELIS fake tests
  still pass.

### T2: The lookup: new kinds, fields and summary (§5, §6, §7.1, §9) · *needs T1* · ✅ done (`07f3e2f`)
> Done. Tests in `tests/test_protection_species.py`. `code` is left out for both new kinds (in
> the summary and on the map): a species site's `kr_kood` must not reach the model, and neither
> code is anything a reader could look up. A species' `observed` comes only from its sites on
> the land (euroopa harjus at 149838: its dated site only borders, so null). Existing tests
> changed only in counts (+18 species sites and 36 zones at 21401:001:0123, 14 requests).
- `tools/protection.py`:
  - `Kind`, `LAYERS` (§5.1's positions; `Layer.group` for the species layers), `LABELS`; the
    label of a `species_site` is its Estonian name, of a `compensation_zone` its `voond_liik`
    in lower case;
  - field helpers (§5.2): species name split, taxon group, `vaatluskpv` → `observed`;
  - `in_listed_area` for compensation zones (§5.2), in the lookup's local metres, against the
    union of the found `strict_zone`, `limited_zone`, `protected_area`, `conservation_area`
    features; `PROTECTION_LISTED_AREA_SHARE`;
  - the summary keys of §6 (`compensation_zones`, `compensation_zones_nearby`, `species`,
    `species_truncated`, `species_nearby`), after `objects_truncated`;
  - `map_properties` (§7.1).
- `for_tool`'s "found something" flag counts the new kinds too (the EELIS citation).
- Settings `MAX_PROTECTION_SPECIES`, `PROTECTION_LISTED_AREA_SHARE` (and `.env.example`).
- **Tests:** the helpers (name with and without brackets, the three `vaatluskpv` forms, "424
  Linnud" → "linnud"); `in_listed_area` on hand-made shapes (fully inside a skv, half inside,
  inside only a Natura site, no area at all); species grouping (one species on two sites: the
  larger share, the later date), `species_nearby` counts distinct species, the cap and
  `species_truncated`; the samples against T1's values (±0.2 %, ±10 m as in spec 08); no
  geometry, `liik_id` or admin IDs in the summary. Existing protection tests change only by the
  new keys and features.

### T3: Tools and endpoints on ANELI (§6, §10) · *needs T2* · ✅ done (`ddcae6b`)
> Done. No code change, as expected: three tests added (`get_cadastral_unit`, `get_property` by
> kinnistu 2333908, `GET /api/map/protection/81501:004:0038` and its property endpoint).
- No new code expected: the tools and endpoints use the lookup. Add ANELI to the tests.
- **Tests:** `get_cadastral_unit` for 81501:004:0038: `protection.compensation_zones` with
  `in_listed_area: false`, the two species, the EELIS citation; `get_property` by `kinnistu`
  2333908 gives the same; `GET /api/map/protection/81501:004:0038` has `compensation_zone` and
  `species_site` features with `relation: "overlaps"`.

### T4: System prompt (§8) · *needs T2* · ✅ done (`0f8526e`)
> Done. Capability, "do not cover", map lines, two new bullets (compensation zones, species), the
> "nothing found" and truncation bullets extended, glossary entries. Note: the lookup measures
> ANELI's zone as 3,92 ha (the register's `pindala_ha` says 3,95), so the bot will say 3,92 ha.
- `agent/prompts/system.md`, section "Nature protection" and the capability, "do not cover",
  map and glossary lines, as §8 says. Keep the spec's example sentences' style (Estonian,
  decimal comma).
- No automated test; checked in T7's manual run.

## Frontend

### T5: Kinds, styles, legend and points (§7.2) · *needs T3* · ✅ done (`2cf8b84`)
> Done. `ProtectionStyle.marker` is now `'square' | 'circle'`; the legend shows a square only for
> objects, so species sites get an outline swatch (most are polygons). Compensation zone
> `#7c2d12` dashed 8/4, fill 15 %; species site violet `#6d28d9` dashed 3/3, no fill, Point
> marker a 4.5 px circle. `splitProtection` sends `object` and every Point/MultiPoint to the
> objects layer. The Svelte MCP wasn't available in this session (check, lint and tests pass).
> **Styles await Oliver's check by eye.**
- `map/protection.ts`: the two kinds in `PROTECTION_KINDS` (§5.1's order), the new optional
  `ProtectionProperties` fields, `PROTECTION_STYLES` and `LEGEND_LABELS` entries (§7.2);
  `splitProtection` sends every Point feature (also a `species_site`) to the objects layer.
- `MapPanel.svelte`: a round violet marker for Point species sites (the objects layer's style
  function), the square stays for protected objects.
- `anyOverlaps` needs no change; check that an overlapping species site turns the layer on.
- **Tests (node):** legend rows with the new kinds in order; `splitProtection` with a Point
  species site; `anyOverlaps` with only a species site overlapping. Styles await Oliver's check
  by eye (note it in the commit).

### T6: Popup rows (§7.2) · *needs T5* · ✅ done (`785b0fb`)
> Done. Titles start with a capital like the other rows ("Väike-kärbsenäpp", "Sihtkaitsevöönd ·
> Natura metsatoetus 2026"); a species site's title is the species alone (its name is the
> label). The stand popup's "Looduskaitse" lines use the same titles, no change needed there.
- `map/popup.ts`: rows for `species_site` ("väike-kärbsenäpp"; "Ficedula parva · linnud ·
  III kategooria · vaadeldud 19.04.2022 · katab 21,6 % katastriüksusest") and
  `compensation_zone` ("sihtkaitsevöönd · Natura metsatoetus 2026"; "SKV väljaspool Natura ·
  ei ole avalikel kaitsealade kihtidel · katab 13,1 % katastriüksusest", the middle part only
  when `in_listed_area` is false). Dates as `dd.mm.yyyy`; a year alone stays a year; no
  `observed`, no date part.
- The stand popup's "Looduskaitse" section lists them like the other kinds (check it does).
- **Tests (node):** both rows, with and without `observed`, `in_listed_area` true and false; the
  order among the other kinds.

## Finish

### T7: Docs and checks (§10) · ✅ done (`7d7f2a7`), manual run partly pending
> Docs: backend README (14 layers, the new keys, settings), `forest-chatbot-spec.md` §13.2.
> CLAUDE.md doesn't name the layer list: unchanged. Checks without `TEST_DATABASE_URL`: backend
> 666 passed, 15 skipped, ruff clean; frontend check 0 errors, lint clean, 285 tests passed.
>
> Manual run (2026-11-17, claude-haiku-5-5, live services, anonymous chat, "Räägi mulle
> katastriüksusest …"):
> - **81501:004:0038 (ANELI): as expected.** "Metsatoetuse andmetel on katastriüksusest 3,92 ha
>   (13,1 %) sihtkaitsevööndis (Natura metsatoetus, 2026). Avalik andmestik ei näita, millisele
>   kaitsealale see vöönd kuulub. See võib olla püsielupaik, mille asukoht ei ole avalik.
>   Täpsema teabe saamiseks pöörduge Keskkonnaameti poole." Species: väike-kärbsenäpp (21,6 %)
>   and harilik kopsusamblik (0,9 %). EELIS cited. Endpoint: 15 features, overlapping the zone
>   and both species sites → the layer turns on. One overreach: it added the category I/II
>   sentence though the user didn't ask about species.
> - **10501:001:0003: as expected.** "Metsatoetuse andmetel jääb 8,0 % (0,83 ha) üksusest
>   sihtkaitsevööndisse … See *võib* olla püsielupaik …", Keskkonnaamet; no species named.
> - **21401:001:0123: *pending*.** The cadastre WFS answered HTTP 400 three times ("Illegal
>   property name: tunnus for feature type kataster:ky_kehtiv"), intermittently, also for other
>   units in a direct request; a server-side glitch, not this spec's code. Retry later.
> - **The map by eye (Oliver): *pending*.** Styles, legend wording "Metsatoetuse vöönd" (§11.1),
>   the popups on ANELI.
- Backend README: the new result keys and settings. CLAUDE.md: only if it names the layer list
  (it doesn't today; leave it otherwise). `forest-chatbot-spec.md` §13.2: protected species
  added.
- Run the full check list from the README (without `TEST_DATABASE_URL` is enough: the DB layer
  doesn't change).
- Manual run with the real model and services (needs `backend/.env` with `ANTHROPIC_API_KEY`;
  if it can't run, write "*pending*" in the outcome), and note the outcome here:
  - 81501:004:0038 (ANELI) → the zone sentence with "may be a species protection site" and
    Keskkonnaamet, the two species with shares; the endpoint has `overlaps` → layer on;
  - 10501:001:0003 → mentions its ~8 % zone, not on the public layers;
  - 21401:001:0123 → its known zones as before, the species sites, no compensation sentence;
  - the map by eye (Oliver): styles, legend wording "Metsatoetuse vöönd" (§11.1), the popups on
    ANELI.
