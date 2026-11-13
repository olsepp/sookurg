# Spec 03: Forest stands and stand composition

> Third step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Builds on [spec 02](02-cadastral-unit-tool.md).
> Data details: [docs/data-notes.md](../docs/data-notes.md) §2–4 (private stands, code lists, ages).
> Goal: the bot can list the forest stands of a cadastral unit and show the species composition of
> one stand, from live forest register data (Keskkonnaagentuur), with codes turned into names.

## 1. Goal

The user asks "Millised eraldised on katastriüksusel 21401:001:0123?". Claude calls
`list_forest_stands`; the backend fetches the stands, maps the codes to names and returns a
compact list. Claude answers in Estonian with a short summary (number of stands, total area, main
species by area) and a table of stands, citing Keskkonnaagentuur and the inventory dates.

A follow-up "Mis on eraldise SJ286-14 koosseis?" calls `get_stand_composition` and gets the
storeys with species, share, age and height, plus volume and diameter where the register publishes
them.

Missing data is normal, not an error: private persons' stands publish only some fields (data-notes
§2). The bot shows what there is and says plainly that the rest is not in the public data. If the
register's own data looks inconsistent (e.g. the stand's mean age differs from the species age), the
bot shows the values as they are and points out the difference. It never reconciles or estimates.

## 2. Scope

### In
- Code lists: load `kl_puuliik`, `kl_kasvukoht`, `kl_omandivorm`, `kl_rinne` at startup, plus a
  small table of our own for development classes (`arengukl_kood`).
- `list_forest_stands` and `get_stand_composition` tools (two modules + two registry lines).
- A shared cadastral number validator (moved out of `cadastral_unit.py`).
- System prompt update for stands, missing data and data issues.
- Fixture-based tool tests; fake-client agent tests for a stands question.

### Out
- The map and `map` events (spec 04). Both tools keep geometry out of the model result, as in spec 02.
- Felling advice, volume or value estimates (main spec: out of scope).
- Other forest register layers (forest notifications, Natura, damage, …).
- Keeping tool results across turns (spec 02 §4.5 still applies).

## 3. Code lists

### Loading
- At startup (app lifespan), fetch the four `kl_*` layers from `FOREST_WFS_URL` with the shared
  `WfsClient`. Change `get_features` to `get_features(url, type_name, cql_filter=None,
  property_names=None)`: no `CQL_FILTER` param when the filter is `None`, and `propertyName` (comma
  separated) when names are given. `srsName` stays. Existing callers and tests keep working.
  Build `dict[str, str]` (`kood` → `kirjeldus`) per list.
- Keep them for the process lifetime in a `CodeLists` object on `app.state`, passed to tools via
  `ToolDeps` (`deps.codes`). Give the new `ToolDeps.codes` field a default (an empty `CodeLists`),
  so the spec 02 tests that build `ToolDeps(wfs=..., settings=...)` keep passing.
- **Startup must not fail** if the service is down: log a warning, start with empty lists, and
  retry loading on the first tool call that needs them (at most once per minute).
- **Development classes** have no layer. Codes seen in the register: `A`, `S`, `N`, `L`, `K`, `V`,
  `Y`, `-`. Names from the forest management guide (Metsa korraldamise juhend), hard-coded in
  `codes.py`:

  | Code | Name |
  | --- | --- |
  | `A` | lage ala |
  | `S` | selguseta ala (verify the wording against the guide before shipping) |
  | `N` | noorendik |
  | `L` | latimets |
  | `K` | keskealine mets |
  | `V` | valmiv mets |
  | `Y` | küps mets |
  | `-` | `null` |

  Note `K` is middle-aged and `Y` is mature; don't guess from the letter.

### Mapping
- `name(list, code)` returns the name, or the raw code if it is unknown (never fails, never drops
  the value). Names come as the register writes them (species and site types in lower case).
- Site type names get "kasvukohatüüp" context in the prompt, not in the data (e.g. `MS` → "mustika").

## 4. The tools

### Shared input rules
- `cadastral_id`: same validation as spec 02 (`^\d{5}:\d{3}:\d{4}$`, ASCII digits, surrounding
  spaces trimmed). Move `normalize_id` and the error result into `tools/validation.py` and use it
  in all three tools.
- Only validated values go into a `CQL_FILTER`; query params via `httpx` `params=`.
- Errors as in spec 02: `invalid_*` (with the expected format), `service_unavailable`
  (`is_error: true`). Every result has `source` (`"Keskkonnaagentuur, metsaregister"`) and `fetched_at`.

### 4.1 `list_forest_stands`

- `description` (English): lists the forest stands (eraldised) recorded in the Estonian forest
  register for a cadastral unit, with area, main species, site type, age, height and inventory
  date. Use it when the user asks about the forest, stands or tree species on a specific parcel.
- `input_schema`: `{ "cadastral_id": string }`, required, `additionalProperties: false`, `strict: true`.
- Request: `metsaregister:eraldis`, `CQL_FILTER=katastri_nr='<id>'`, `srsName=EPSG:4326`.
- Status line: "Otsin metsaeraldisi katastriüksusel 21401:001:0123…".

Result (compact JSON, no geometry). Real values for 21401:001:0123, checked 2026-11-13; `stands`
shows only SJ286-14 here (in the real result it is not first: the largest stand is SJ289-3, 17.17 ha):
```json
{
  "cadastral_id": "21401:001:0123",
  "stand_count": 255,
  "total_area_ha": 509.55,
  "area_by_main_species_ha": { "mänd": 505.55, "kask": 4.0 },
  "oldest_inventory": "2012-01-01",
  "newest_inventory": "2022-12-01",
  "stands": [
    {
      "stand": "SJ286-14",
      "area_ha": 1.1,
      "main_species": "mänd",
      "site_type": "sambliku",
      "site_class": "4",
      "development_class": "keskealine mets",
      "mean_age": 98,
      "height_m": 17.5,
      "stocking_pct": { "storey_1": 48, "storey_2": 0 },
      "growing_stock_m3_ha": { "storey_1": 125, "storey_2": 0 },
      "ownership": "Riigiomand",
      "inventory_date": "2012-01-01",
      "inventory_older_than_10_years": true
    }
  ],
  "stands_shown": 60,
  "truncated": true,
  "source": "Keskkonnaagentuur, metsaregister",
  "fetched_at": "2026-11-13T10:00:00Z"
}
```

Field mapping (`eraldis` → result). Tests assert against the saved fixtures, not against this example.

| Result field | Source | Rule |
| --- | --- | --- |
| `stand` | `kvartali_nr`, `eraldise_nr` | see below |
| `area_ha` | `pindala` | already ha; round to 2 decimals |
| `main_species` | `peapuuliik_kood` | `kl_puuliik` name |
| `site_type` | `kasvukoht_kood` | `kl_kasvukoht` name |
| `site_class` | `boniteedi_kood` | as is (string, e.g. `"4"`, `"Ia"`) |
| `development_class` | `arengukl_kood` | table in §3 |
| `mean_age` | `keskm_vanus` | as is |
| `height_m` | `korgus` | as is |
| `stocking_pct` | `taius_1`, `taius_2` | `{storey_1, storey_2}`; `null` if both are null |
| `growing_stock_m3_ha` | `tagavara_1_ha`, `tagavara_2_ha` | `{storey_1, storey_2}`; `null` if both are null |
| `ownership` | `omandivorm_kood` | `kl_omandivorm` name |
| `inventory_date` | `invent_kp` | `YYYY-MM-DD` (strip `Z`) |

0 in a storey-2 field means "no second storey" (SJ286-14 has `taius_2` = 0); pass it through.
Leave out `tagavara_y_ha`, `_s_ha`, `_l_ha`: `_y` matches storey code Y (single trees), and the
meaning of `_s` and `_l` is unconfirmed, so the model gets no number it could misread as a total.
- `stand`: `"<kvartali_nr>-<eraldise_nr>"`, or just the number when the quarter is null or `-`
  (private stands). If a name occurs twice (data-notes §2: an old and a newer row), list both and
  add `"duplicate_name": true` to each; the inventory dates tell them apart.
- Fields with no value are `null`, never 0 and never left out of a stand, so the model can see
  what is missing. Keep only the fields above; leave out system fields, IDs, tree counts, fire risk.
- `inventory_older_than_10_years`: `true` when `invent_kp` is more than 10 years before today's
  date (UTC): `inventory_date < today.replace(year=today.year - 10)` (29 Feb → 28 Feb).
- Rounding: every hectare value (`area_ha`, `total_area_ha`, `area_by_main_species_ha`) to 2
  decimals; sums are computed from unrounded values, then rounded.
- `area_by_main_species_ha`: largest first; an unknown species code is used as the key as is.
- **Size cap:** a state parcel can have 255 stands (~40k tokens as a full list). The summary fields
  always cover all stands. `stands` holds at most `MAX_STANDS_IN_RESULT` (config, default 60),
  largest area first; `truncated` says whether some were left out. The model then names the
  largest stands and says how many there are in total.
- **No stands:** `{"cadastral_id": ..., "stand_count": 0, "message": "The forest register has no forest stands for this cadastral unit.", "source": ..., "fetched_at": ...}`.
  Not an error. The register gives no reason (data-notes §2), so the tool doesn't guess one.
- Geometry: a FeatureCollection of the stand polygons with the `stand` name, returned separately
  in `ToolOutput.geometry` (for spec 04).

### 4.2 `get_stand_composition`

- `description` (English): returns the species composition of one forest stand by storey (species,
  share, age, height, diameter, volume where public). Identify the stand by the cadastral number and
  its stand name as shown by `list_forest_stands` (e.g. "SJ286-14" or "14").
- `input_schema`: `{ "cadastral_id": string, "stand": string }`, both required, `strict: true`.
- Status line: "Otsin eraldise SJ286-14 koosseisu…". If the input doesn't validate, use the generic
  line "Otsin eraldise koosseisu…" (same for `list_forest_stands`: "Otsin metsaeraldisi…"), so
  invalid input never shows up in the UI, as in spec 02.

Steps:
1. Validate `cadastral_id`. Parse `stand` as `<quarter>-<number>` or `<number>`: quarter must
   match `^[A-Z]{1,4}\d{1,5}$` (check against real quarter names during implementation), number
   `^\d{1,5}$`. Otherwise `invalid_stand` with the expected forms.
2. Find the stand: `eraldis` with `katastri_nr='<id>' AND eraldise_nr=<number>`
   (`AND kvartali_nr='<quarter>'` when given). Use `propertyName` to skip the geometry. Validated
   values only.
   - None found → `{"found": false, "message": "No stand with this name on this cadastral unit."}`.
   - More than one (no quarter given, or a duplicate name) → `{"error": "ambiguous_stand", "candidates": [{"stand": ..., "area_ha": ..., "inventory_date": ...}]}`
     so the model can ask the user which one.
3. Fetch `eraldis_element` with `eraldis_id=<id>` (an integer from step 2).

Result:
```json
{
  "found": true,
  "cadastral_id": "21401:001:0123",
  "stand": "SJ286-14",
  "area_ha": 1.1,
  "mean_age": 98,
  "inventory_date": "2012-01-01",
  "storeys": [
    {
      "storey": "esimene",
      "composition": "10MA",
      "species": [
        { "species": "mänd", "share_pct": 100, "age": 87, "height_m": 16, "diameter_cm": 24,
          "basal_area_m2_ha": null, "growing_stock_m3_ha": 125, "dominant": true }
      ]
    }
  ],
  "source": "Keskkonnaagentuur, metsaregister",
  "fetched_at": "2026-11-13T10:00:00Z"
}
```
- Storeys in register order (1, 2, J, Y, A), named via `kl_rinne`; species in a storey by share,
  largest first.
- `share_pct` is `osakaal` as is: it is a percentage (a storey's shares add up to 100; values
  1–9 occur).
- `composition`: the usual Estonian formula in tenths, built per storey from `share_pct` and the
  species codes:
  1. Order species by share, largest first (ties: register order).
  2. Tenths = share / 10, rounded half up.
  3. If the tenths don't add up to 10 (and the shares add up to 100), add or take the difference
     from the species with the largest share.
  4. Write `<tenths><CODE>` for each species with tenths ≥ 1, e.g. `7MA3KU`.
  5. Species with 0 tenths but a share > 0 follow as `+<CODE>`, e.g. `7MA3KU+KS`.
  6. If the shares don't add up to 100 or any share is `null`, set `composition` to `null` (the
     species list still has the data).
  Example: KU 60, KS 35, LM 5 → tenths 6, 4 (3.5 rounds up), 1 (0.5 rounds up) = 11, so take 1
  from KU → `5KU4KS1LM`. KU 70, KS 27, LM 3 → 7, 3, 0 → `7KU3KS+LM`. Write tests for both and for
  `10MA` (SJ286-14).
- `null` stays `null` (not public or not measured; the register doesn't say which).
- `mean_age` (stand) and the species `age` are both passed through as they are. They can differ
  (SJ286-14: 98 vs 87). That's a register data issue; the prompt tells the model to point it out.
- No geometry needed (spec 04 can highlight the stand from the list's geometry).

## 5. Backend changes

```
backend/app/
  config.py               # + max_stands_in_result
  main.py                 # load code lists in the lifespan
  codes.py                # CodeLists: load, lookup, development-class table, lazy reload
  wfs/client.py           # allow requests without a filter (code lists), optional propertyName
  tools/
    base.py               # ToolDeps + codes
    validation.py         # shared cadastral number check (moved from cadastral_unit.py)
    forest_stands.py      # list_forest_stands
    stand_composition.py  # get_stand_composition
    registry.py           # + two lines
  agent/prompts/system.md
tests/
  fixtures/metsaregister/ # new: see §7 step 1
  test_codes.py
  test_tool_forest_stands.py
  test_tool_stand_composition.py
  test_agent.py           # + a stands conversation
```
The agent loop, events, API and frontend need no changes: status lines already show, and three
tool calls per typical question (unit, stands, composition) fit the limit of 6.

## 6. System prompt changes

- Replace "you cannot look up forest stands" with what the two tools do. Keep pointing to
  register.metsad.ee for the full data and the map.
- For a question about a parcel's forest, call `get_cadastral_unit` and `list_forest_stands`
  (together is fine). For one stand, `get_stand_composition`.
- **Stand table:** stand, area (ha), main species, age, site type, inventory date. If the list is
  truncated, say how many stands there are in total and that the table shows the largest ones.
- **Missing data:** a `null` means the value is not in the public data. Say so briefly (e.g.
  "tagavara andmed ei ole avalikud"); don't apologise at length and never fill the gap. For private
  persons' land, say that the register publishes only part of the data for it.
- **No stands:** say the forest register has no stand data for this parcel, even if the cadastre
  shows forest land; don't guess why.
- **Old inventory:** if `inventory_older_than_10_years`, say the data may be out of date.
- **Data issues:** if values in the register disagree (e.g. stand mean age vs species age, or two
  stands with the same name), show them as recorded and point out the difference. Don't pick one or
  explain it away.
- **Ambiguous stand:** ask the user which stand they mean, listing the candidates.
- Cite Keskkonnaagentuur (metsaregister) and the inventory date(s).
- Still no felling recommendations or timber value estimates for a specific forest.

## 7. Implementation steps

1. **Fixtures.** Save live responses to `tests/fixtures/metsaregister/`:
   - `eraldis` for 21401:001:0123 (state, 255 stands, with quarters)
   - `eraldis` for 10501:001:0003 (private person, F, no quarters, sparse fields)
   - `eraldis` for 30101:001:0044 (duplicate stand number 13)
   - `eraldis` empty response (e.g. 20301:001:0027: private parcel with forest land, no stands)
   - `eraldis_element` for SJ286-14 and for one stand of 10501:001:0003; one stand with several
     species and two storeys (for the composition formula tests)
   - the four `kl_*` layers

   Check the quarter name format across a few parcels in different regions (only `SJ263`…`SJ289`
   style names have been seen) and adjust the `stand` pattern in §4.2 if needed; note it in
   data-notes.
2. **Code lists.** `codes.py`, WFS client tweak, lifespan loading with the lazy retry.
   *Check:* tests load the fixtures, unknown codes fall back to the raw code, startup works when the
   service is down.
3. **Validation module.** Move the cadastral check; spec 02 tests still pass unchanged.
4. **`list_forest_stands`.** Mapping, stand names, duplicates, nulls, 10-year flag, size cap, no
   stands, service error.
   *Check:* fixture tests for all four `eraldis` fixtures; no geometry in the model result; the
   summary covers all 255 stands while `stands` has 60.
5. **`get_stand_composition`.** Parsing, lookup, ambiguous, not found, composition formula.
   *Check:* fixture tests; invalid `stand` values make no request; the CQL filter only ever holds
   validated values.
6. **Agent test.** Fake client: a parcel question calls both tools in one response; both results go
   back in one message.
7. **System prompt.** As in §6.
8. **Manual end-to-end.** Through `/api/chat`, ask:
   - "Millised eraldised on katastriüksusel 21401:001:0123?" (truncated list, quarters)
   - "Mis on eraldise SJ286-14 koosseis?" in the same conversation (age difference pointed out)
   - "Räägi katastriüksuse 10501:001:0003 metsast" (private: sparse data explained)
   - "Mis on eraldise 13 koosseis katastriüksusel 30101:001:0044?" (ambiguous → asks which)
   - "Millised eraldised on katastriüksusel 20301:001:0027?" (no stands)
9. **Docs.** Backend README layout.

## 8. Definition of done

- A stands question gives an Estonian summary and a table built from live register data, with
  species and site types as names, the source and inventory dates.
- A composition question gives the storeys and species of the right stand; an ambiguous name leads
  to a question back, not a guess.
- Private stands with missing fields, parcels without stands, old inventories and inconsistent
  register values each get a clear, honest answer with nothing invented.
- No geometry reaches the model; results stay within the size cap.
- `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .`, `npm run check` and
  `npm test` pass; no test calls the real API or the live services.

## 9. Decisions to make during implementation

- **Stand input:** the main spec has `get_stand_composition(stand_id)`. This spec uses
  `cadastral_id` + the stand name instead, because users name stands as "SJ286-14" or "14" and tool
  results aren't kept between turns. Internal stand IDs never reach the model.
- `MAX_STANDS_IN_RESULT`: 60 is a guess; check the token count of the 255-stand parcel's result.
- The wording of development class `S` (see §3).
- Whether Haiku handles a table of up to 60 rows and the "missing data / data issue" rules well. If
  not, try `claude-sonnet-5-5` on the same questions.
