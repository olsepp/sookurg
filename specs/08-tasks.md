# Spec 08 tasks

> Work breakdown of [08-nature-protection.md](08-nature-protection.md). Each task is small
> enough to do, test and commit on its own. "§" refers to sections of the spec. Order follows
> the dependencies. Each task's tests must pass before it counts as done; the full check list
> runs in T10. `uv run pytest` must pass without Docker after every task.

## How to work

- Read `CLAUDE.md`, the spec, and `docs/data-notes.md` first. The spec's §4 holds the live
  findings; trust its numbers (measured on 2026-11-17) over guesses.
- Work on `main`, no feature branch. One commit per task (or a few small tasks together), the
  message naming them, e.g. "Add the protection lookup (spec 08 T3)". Don't push.
- Before committing a backend task: `uv run pytest` and `uv run ruff check . && uv run ruff
  format --check .` (from `backend/`). A frontend task: `npm run check`, `npm run lint`,
  `npm test` (from `frontend/`). Use the Svelte MCP (`svelte-autofixer`) on Svelte files.
- Only T1 talks to the live EELIS service (to save fixtures). Everything after uses the
  fixtures; no test calls a live service.
- The open questions (spec §13) have defaults; follow them, don't stop for them.
- Stop and ask Oliver only if the live data contradicts the spec in a way that changes the
  design (e.g. a layer or field is gone).

## Decisions (agreed with Oliver)

- **Source: the EELIS WFS** (`gsavalik.envir.ee/geoserver/eelis/ows`), not its WMS: the bot
  needs the attributes and the popup the shapes, and it fits the existing WFS pipeline.
- **Layers:** kaitsealad and their zones (sihtkaitsevöönd, piiranguvöönd), hoiualad, Natura 2000
  (loodusalad, linnualad), vääriselupaigad, protected single objects and their zones. Species
  sites, Natura habitat types, semi-natural communities and municipal objects later.
- **"Near" is 500 m** from the unit or the property.
- **The checkbox turns on by itself** when something overlaps the land; only nearby: off.
- **The bot** gets protection as part of `get_cadastral_unit` and `get_property`, and mentions
  it in its answer; no separate tool. It never says what may be done on the land.
- **One spec** for the map layer and the bot.
- **Overlap vs. border:** an area overlaps only if it reaches more than 5 m into the land;
  boundary slivers of up to ~1,000 m² occur (property 149838).

---

## Backend

### T1: Data notes and fixtures (§4, §12) · *needs nothing* · ✅ done (`1c477a6`)
> Done. Fixtures saved as compact JSON (1.4 MB). The live data matched §4. Findings in
> data-notes §6: protected objects can be Polygons, `voond_ulat` can be null, the service
> returns features up to ~20 m outside the box. 5 m edge checked on 1,032 unit × area pairs: no
> clean gap between slivers and real overlaps, 5 m kept (§6.3); 641740's park overlap is itself
> a 3–5 m strip.
- `docs/data-notes.md` §6 "Nature protection: EELIS": the service, the 10 layers and their
  fields, the `BBOX` filter, `ala_id` links, the `tyyp` counts, sizes, the four samples (§4's
  tables), the sliver finding. Link it from the top of the file.
- Check the 5 m edge on 2–3 more units whose boundary follows a protected area (§13.2); note
  the result.
- Save fixtures `tests/fixtures/eelis/<layer>_<sample>.json` (layer without the `eelis:`
  prefix; sample `21401-001-0123`, `149838`, `641740`, `10501-001-0003`): the real responses of
  all 10 layers (§5.1) for these four lands:

  | Sample | Land | Its geometry in the existing fixtures |
  | --- | --- | --- |
  | `21401-001-0123` | unit 21401:001:0123 | `kataster/ky_kehtiv_21401-001-0123.json` |
  | `149838` | the union of units 28401:001:0640, 35402:002:0664, 35402:003:0542 | `kataster/kinnistu_149838.json` |
  | `641740` | the union of units 20301:002:0961, 20301:002:0962, 20301:002:0963 | `kataster/kinnistu_641740.json` |
  | `10501-001-0003` | unit 10501:001:0003 | `kataster/ky_kehtiv_10501-001-0003.json` |

  Query box: the land's bounds grown by **600 m** (a margin over the 500 m radius, so the
  tests' boxes always fall inside what was saved), with
  `CQL_FILTER=BBOX(shape,minLon,minLat,maxLon,maxLat,'EPSG:4326')`,
  `outputFormat=application/json`, `srsName=EPSG:4326`, WFS 2.0.0, against
  `https://gsavalik.envir.ee/geoserver/eelis/ows`. Use a throwaway script (in a temp folder, not
  the repo; `uv run python` has `shapely` and `httpx`). Save the responses as they come (pretty
  printing is fine), empty ones included, so a test can tell "nothing there" from "not saved".
  Expect ~1.5 MB in total.
- Fake WFS (`conftest.py`): an `eelis:` branch that parses
  `BBOX(shape,minx,miny,maxx,maxy,'EPSG:4326')` and serves every saved feature of that layer
  (all samples, deduplicated by `id`) whose bounding box meets the requested one. Any other
  filter: 400.
- **Tests:** the fake answers a sample's box with its features, a box far away with none, and a
  malformed filter with 400.

### T2: Citations as a tuple (§6.3) · *needs nothing* · ✅ done (`c75ce2d`)
> Done. Also updated the `citation` lines in `backend/README.md` and `CLAUDE.md`.
- `ToolOutput.citation` → `citations: tuple[Citation, ...]` (default `()`); `agent/chat.py`
  (around line 153) emits one `source` event per citation, in order, after the tool's map
  events. Every tool in `app/tools/` passes its citation in a tuple (`grep -rn citation
  backend/app`).
- Tests that read `.citation` (`test_agent.py`, `test_property_search.py`,
  `test_tool_*.py`) move to `.citations`: `== (Citation(…),)` instead of `== Citation(…)`,
  `== ()` instead of `is None`. No other test change.
- **Tests:** a fake tool with two citations gives two `source` events in order, after its map
  events.

### T3: The protection lookup (§5) · *needs T1* · ✅ done (`649d245`)
> Done. API for T4/T5: `await protection.lookup(land_geometry, deps)` → `Protection | None`
> (None: land without area; raises `WfsError` when any layer fails), `summary(p, settings)` →
> the model's `protection` dict, `unavailable()` → the error dict, `map_features(p)` → the
> FeatureCollection, `protection.SOURCE` for the citation. Map feature properties: optional
> keys are left out when the data has no value (not sent as null).
- `tools/protection.py`:
  - the layer table (§5.1) with kinds, labels and the `tyyp` → label map;
  - the box: land bounds + radius, metres → degrees at the middle latitude, rounded outward to
    6 decimals; the CQL string;
  - the fetch: all layers with `asyncio.gather`, any `WfsError` → the lookup's error;
  - per feature: local-metre projection, `make_valid`, overlap, distance, `relation` with the
    5 m inward edge (§5.3); dropped beyond the radius;
  - the map FeatureCollection with §5.5's allow-listed properties;
  - the model summary (§5.4): order, caps, key-habitat counts, objects with `land_in_zone`
    from their zones.
- Settings: `EELIS_WFS_URL`, `PROTECTION_RADIUS_M`, `PROTECTION_EDGE_M`,
  `MAX_PROTECTION_AREAS`, `MAX_PROTECTION_OBJECTS` (and `.env.example`).
- **Tests:** pure geometry cases on hand-made shapes (inside, partly over, a 2 m sliver,
  touching, 18 m away, 600 m away, a point inside / outside, an invalid polygon, a land strip
  narrower than 10 m); the box and its CQL string exactly; the samples against the fixtures,
  with these values measured on the live data (allow ±0.2 % and ±10 m for the projection):
  - 21401:001:0123: Luitemaa looduskaitseala, Luitemaa loodusala and linnuala overlap 99.7 %;
    sihtkaitsevööndid Vanamänniku 48.6 % (looduslik), Luidete 36.4 % (hooldatav), Tolkuse
    11.1 %, Kükametsa 3.6 %, all with `protected_area` "Luitemaa looduskaitseala"; Maasikaraba
    skv borders (a 34 m² sliver); Luitemaa piiranguvöönd and Luitemaa hoiuala nearby (~20 m);
    Uulu-Võiste maastikukaitseala nearby (~140 m); 39 VEPs overlap, 7 nearby;
  - property 149838: nothing overlaps; Ahja jõe hoiuala, Hilba jõe hoiuala, Ihamaru-Tilleoru
    loodusala, Ihamaru looduskaitseala border; Palojärve hoiuala nearby (~430 m); 3 VEPs nearby;
  - property 641740: Taagepera mõisa park overlaps 7.1 % ("kaitsealune park"); Pilpa
    looduskaitseala nearby (~100 m);
  - 10501:001:0003: one VEP nearby (~70 m), nothing else.

  Plus: one layer failing → error; caps and `areas_truncated`; no geometry or admin IDs in the
  summary.

### T4: Protection in `get_cadastral_unit` and `get_property` (§6) · *needs T2, T3* · ✅ done (`04f1e0b`)
> Done. `protection.for_tool(land, deps)` → `(summary | unavailable() | None, found)`;
> `protection.CITATION`. `units.property_boundary(prop)` is the land for a property (union, or
> a lone unit's outline); `property_map(prop, boundary)` now takes it. In `get_property`
> `protection` sits after `units_truncated`. The tool descriptions mention protection. Tests:
> `conftest.with_eelis(handler)` / `is_eelis(request)` for tests that script the cadastre;
> fixture units with nothing within 500 m: 30101:001:0044, 35402:003:0780 (property 268738).
- `get_cadastral_unit`: the lookup on the unit's outline, at the same time as the property
  count; `protection` after `property_unit_count`; the EELIS citation when something was found.
- `get_property`: the lookup on the property's union (the one `property_map` builds; share it,
  don't compute it twice); `skipped: too_many_units` above `MAX_PROPERTY_UNITS`; `null` when the
  union fails.
- **Tests:** both tools on the samples (the field, the second citation, none when nothing is
  near); EELIS down → `protection.error` and the tool still succeeds with its cadastre data;
  the existing tests change only by the new field.

### T5: Map endpoints (§7) · *needs T3* · ✅ done (`64d2504`)
> Done. Both return `{cadastral_id, geojson}`; the geojson is `protection.map_features` (§5.5
> properties, no nulls), empty for nothing near, an unknown unit or a failed union. The
> property endpoint measures against the property, so `relation`/`overlap_pct` differ from the
> unit endpoint's (unit 20301:002:0961 alone only *borders* Taagepera mõisa park; property
> 641740 *overlaps* it 7.1 %). T7: the property endpoint takes any unit; use the smallest.
- `GET /api/map/protection/{cadastral_id}` and `GET /api/map/property-protection/{cadastral_id}`
  in `api/map.py`, logged like `map_stands`.
- **Tests:** 200 with features for 21401:001:0123, empty for a unit with nothing near; 422; 503
  for EELIS and for the cadastre with their messages; 409 for too many units; a tool run and the
  endpoint for the same unit send each EELIS request once (cache).

### T6: System prompt (§10) · *needs T4* · ✅ done (`7cc128c`)
> Done. New section "Nature protection" in `system.md`, plus the capability line, the map
> paragraph (the "Looduskaitse" checkbox, which the UI gets in T8), the "doesn't cover" list
> and the glossary. Beyond §10: a partial share is never "the whole land is protected";
> `*_truncated` lists aren't complete; `protection: null` → say nothing; a stand question gets
> the unit's/property's protection and a pointer to the stand popup (§2 keeps stands out).
- The rules, the "can do" and "doesn't cover" lists, the map sentence and the glossary.
- No automated test (there is none for the prompt today); checked in T10's manual run.

## Frontend

### T7: `MapState` protection (§8.1) · *needs T5* · ✅ done (`9b0a08a`)
> Done. Types in `map/protection.ts` (`ProtectionCollection`, `ProtectionProperties`,
> `PROTECTION_KINDS` in §5.1's order, `anyOverlaps`). `MapState`'s third constructor argument
> is `{ unit?, property? }` protection fetchers (defaults: the endpoints); tests that render a
> map should pass fakes. `setProtectionVisible(on)`; ticking after an error retries and shows
> the answer even without an overlap. The load is once per scope: after an error, later
> events don't retry by themselves, only the checkbox does.
- `protection`, `protectionVisible`, `protectionStatus`; the load when a unit or property
  scope has its outlines (spec §8.1: after a `parcel` event or a `stand` event's `outline`;
  once per scope); on by itself when something overlaps; reset and cancel on
  a scope switch; `setProtectionVisible` (retries after an error); injectable fetchers in
  `map/api.ts` (`fetchProtection`, `fetchPropertyProtection`).
- Types for the feature properties (§5.5) in `chat/types.ts` or `map/protection.ts`.
- **Tests (node):** loads once per scope; loads after a `stand` event that switched the map
  and brought its unit's `outline`; property scope uses the smallest unit; on when an
  `overlaps` feature exists, off with only nearby ones; `empty`, `error` and retry; a scope
  switch while loading drops the answer; no `fitTarget`, no `unseen`; search scope loads
  nothing; replaying a chat's events loads it.

### T8: Map panel layer, checkbox and legend (§8.2) · *needs T7* · ✅ done (`ce11dcc`)
> Done. `PROTECTION_STYLES` (per kind), `protectionLegend`, `legendBorder`, `protectionZIndex`
> and `splitProtection` in `map/protection.ts`. In `MapPanel.svelte`: `protectionAreasLayer`
> (first above the basemap) and `protectionObjectsLayer` (below the highlight). Kinds with
> fill 0 get a transparent fill so a click inside still hits them (T9 can use
> `forEachFeatureAtPixel`). The checkbox is also disabled before the first load starts (idle,
> no data). **Styles await Oliver's check by eye.**
- `map/protection.ts`: kinds → legend rows and style parameters (pure, tested); the two layers
  in `MapPanel.svelte` at their places in the layer order; the checkbox with its statuses; the
  legend; the attribution.
- **Tests:** the legend rows for a mixed collection (kaitseala types share a row, order as
  §5.1) as node tests; the checkbox states (loading, empty, error, on by itself) in
  `components/MapPanel.svelte.spec.ts`, following its existing tests.
- Implement the spec's starting styles; Oliver checks them by eye afterwards (21401:001:0123
  and property 149838, both basemaps, with and without stands). Not blocking: note in the
  commit that the styles await his check.

### T9: Popups (§8.4) · *needs T8* · ✅ done (`154ebb6`)
> Done. Titles are "<Label>: <name>" (the label alone without a name). An object's zone
> width comes from its loaded zone (`protected_area` = the object's name); a zone's row shows
> its object and width. `overlaps` with 0 % (a point) reads "asub katastriüksusel / kinnistul".
> The cursor doesn't change over protection features (a kaitseala can cover the whole view).
- `map/popup.ts`: the protection popup rows (label, name, detail line, relation text for a unit
  or a property); the click order in `MapPanel.svelte`; the "Looduskaitse" section in the stand
  popup.
- **Tests (node):** the rows for each kind; relation texts ("katab 7,1 % kinnistust",
  "piirneb", "20 m kaugusel"; Estonian decimal comma); the order smallest first.

## Finish

### T10: Docs and checks (§12) · ✅ done (`d4db84a`)
> Done. Full check list green (backend 590 passed, 15 skipped; frontend 277 passed).
> **Manual run** (2026-11-17, real model, live services, anonymous chats via `POST /api/chat`;
> the map side checked through the live endpoints, not in a browser):
> - 21401:001:0123 ✓: kaitseala 99.7 %, the four skv with shares, Natura loodus- and linnuala,
>   39 VEPs, kaitse-eeskiri/Keskkonnaamet, EELIS cited. Endpoint: 15 `overlaps` → layer on.
> - property 149838 ✓ with a miss: says it borders Ihamaru LKA, Ahja jõe and Hilba jõe hoiuala
>   and the loodusala; endpoint has no `overlaps` → layer off. But it also gives the bordering
>   slivers' shares ("loodusala 0,3 %, Ahja jõe hoiuala 0,2 %…") and names the skv, longer than
>   the prompt's one sentence. Follow-up: drop `overlap_pct`/`overlap_ha` from `borders` areas in
>   the summary, or say so in `system.md`.
> - 10501:001:0003 ✗ (length): the endpoint has the one VEP (nearby), so "Lähedal pole" doesn't
>   show ✓; but the answer has three sentences on protection (no areas, the VEP within 500 m, a
>   pointer to EELIS) instead of at most a short line. Follow-up: a prompt line for "only nearby
>   key habitats".
> - Reopening a saved chat: *pending* in the UI (not run: it needs an account in the dev
>   database and a browser). Covered by tests: `final_map_events` keeps the `parcel` event and
>   `MapState` loads protection again on replay (`state.spec.ts`).
> - The popup inside 21401:001:0123: *pending* by eye, with the T8 style check; the click
>   path is covered by `MapPanel.svelte.spec.ts`.
- Backend README: protection in the two tools, the endpoints, settings, `citations`. CLAUDE.md:
  protection is loaded by the map from its endpoints, not sent as a map event; a failed layer
  fails the whole lookup. `forest-chatbot-spec.md` §13.2: partly done.
- Run the full check list from the README (without `TEST_DATABASE_URL` is enough: the DB layer
  doesn't change).
- Manual run with the real model and services (needs `backend/.env` with `ANTHROPIC_API_KEY`;
  if it can't run, write "*pending*" in the outcome, as spec 07 did), and note the outcome
  here:
  - 21401:001:0123 → mentions the kaitseala, its sihtkaitsevööndid and the Natura areas; the
    map layer is on; the popup inside the unit lists them;
  - property 149838 (`kinnistu 149838`) → says it borders the hoiualad; the layer is off;
  - 10501:001:0003 → at most a short line about the VEP 66 m away; "Lähedal pole" never
    appears for it;
  - reopen the saved chat → the layer comes back, on.
