# Spec 13 tasks

> Work breakdown of [13-forest-notifications.md](13-forest-notifications.md). Each task is
> small enough to do, test and commit on its own. "§" refers to sections of the spec. Order
> follows the dependencies: the data and the lookup (T1, T2), the tools, endpoints and prompt
> (T3–T5), then the map (T6–T8). Each task's tests must pass before it counts as done. The
> full check list runs in T9. `uv run pytest` must pass without Docker after every task.

## How to work

- Read `CLAUDE.md`, the spec and `docs/data-notes.md` first. The spec's §4 holds the live
  findings, measured on 2026-11-22. Trust its numbers over guesses.
- This spec copies spec 08 (nature protection) closely. Read how protection is done and
  follow it: `backend/app/tools/protection.py` (`search_box`, `bbox_filter`, `Land`,
  `measure`, `land_shape`, `feature_shape`, `for_tool`), `app/api/map.py` (`unit_land`,
  `property_land`, `protection_layer`), the `eelis:` branch of `tests/conftest.py`;
  frontend `lib/map/state.svelte.ts` (the protection part), `lib/map/protection.ts`,
  `lib/map/popup.ts`, `lib/map/api.ts`, `components/MapPanel.svelte` (the "Looduskaitse"
  checkbox, layers, legend and popup).
- Work on `main`, no feature branch. One commit per task (or a few small tasks together), the
  message naming them, e.g. "Add the notification lookup (spec 13 T2)". Don't push. After each
  task, mark it done in this file with a short note (as `08-tasks.md` does) and commit that too.
- Before committing:
  - backend tasks: `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .`
    (from `backend/`). The DB layer doesn't change, so `TEST_DATABASE_URL` isn't needed.
  - frontend tasks: `npm run check`, `npm run lint`, `npm test` (from `frontend/`). Use the
    Svelte MCP (`svelte-autofixer`) on Svelte files. If the MCP isn't loaded in the session,
    run it through its CLI: `npx @sveltejs/mcp svelte-autofixer <file>`.
- Only T1 talks to the live forest register and cadastre (to save fixtures). Everything after
  uses the fixtures. No test calls a live service.
- The open questions (spec §13) have defaults. Follow them; don't stop for them.
- Stop and ask Oliver only if the live data contradicts the spec in a way that changes the
  design. Two examples: the `BBOX` filter stops working on `teatis`, or the 5 m rule keeps a
  neighbour's notification on one of the samples.

## Decisions (agreed with Oliver, 2026-11-22)

- **A new "Metsateatised" checkbox**, like "Eraldised" and "Looduskaitse", between the two.
- **Off until the user ticks it**, in every scope. It never turns on by itself.
- **Only valid notifications.** No archive, no expired ones.
- **Found by shape, not by number:** every notification that reaches more than 5 m into the
  land shown (one unit or the whole property). This also finds notifications filed under a
  former cadastral number.
- **The bot** gets the notifications as part of `get_cadastral_unit` and `get_property`, as
  with protection. There is no separate tool.
- **The decision text** (`otsuse_pohjendus`) is never fetched or shown.

---

## Backend

### T1: Data notes and fixtures (§4, §12) · *needs nothing* · ✅ done (`b4c7bab`)
> Done. The live data matched §4 (855106: 66 rows in the box, 7 touching under 1 cm deep, 2
> within 5 m outside, the 6 kept reach 46–103 m in). New samples: TR `50403-002-0730`
> "Otsanurga" (3 TR rows with stand 0, 3 HR) and RD `32101-001-0120` (stands `DH127-901`,
> `DH127-902`). Fixtures are compact JSON, about 280 KB. As in EELIS, the service returns a
> few rows up to ~46 m outside the box; `test_fake_teatis.py` lists them. `sys_id` comes back
> even when not in `propertyName`. The fake's BBOX code is now `saved_features(folder, layer)`
> / `bbox_query(...)`, shared with the `eelis:` branch. 18803:003:0119 has rows valid until
> 2026-11-25: tests that use it fix `forest_stands.today_utc` to 2026-11-22.
- `docs/data-notes.md` §7 "Forest notifications: `metsaregister:teatis`". Cover: the layer,
  that it holds only valid rows, the fields table, the work types (§3), one row per stand's
  work, the shape being the stand's, and the exceptions (KR part of a stand, TR stand 0,
  stand numbers ≥ 900). Also why the lookup goes by shape: the former-unit finding (about 1 %;
  65402:002:0100 → 66801:001:2757), empty `kinnistu_nr`, and the 5 m rule's result on 855106
  (66 in the box, 7 only touching, 6 kept). Also why the decision text is left out, that
  `raadatud_metsateatised` answers 401, and that `propertyName` cuts the size. Link it from the
  top of the file.
- Pick the two missing samples (§4): one `TR` row (stand 0) and one `RD` row (stand ≥ 900),
  each on a unit that still exists in the cadastre.
- Save fixtures `tests/fixtures/metsaregister/teatis_<sample>.json`. Each is the real response
  for the sample land's bounds grown by **50 m** (a margin, so the tests' boxes always fall
  inside what was saved), with
  `CQL_FILTER=BBOX(shape,minLon,minLat,maxLon,maxLat,'EPSG:4326')`, the field list of spec
  §5.1, `outputFormat=application/json`, `srsName=EPSG:4326`. Keep the neighbours' rows: the
  tests need them.

  | Sample | Land |
  | --- | --- |
  | `855106` | the union of 86301:004:0445, `…0446`, `…0447` |
  | `26056050` | unit 66801:001:2757 |
  | `18803-003-0119` | unit 18803:003:0119 |
  | `27701-005-0680` | unit 27701:005:0680 |
  | TR and RD samples | their units |
  | `21401-001-0123`, `149838`, `641740`, `10501-001-0003` | the existing samples (expect none on the land; neighbours' rows are fine) |

- Save the cadastre fixtures the new samples need, in the existing naming:
  `kinnistu_855106.json`, `kinnistu_26056050.json`, `ky_kehtiv_<id>.json` for the units above.
  Use a throwaway script (in a temp folder, not the repo; `uv run python` has `shapely` and
  `httpx`).
- Fake WFS (`conftest.py`): a `metsaregister:teatis` branch. It parses the same `BBOX` filter as
  the `eelis:` branch and serves every saved row (all samples, deduplicated by feature `id`)
  whose own bounding box meets the requested one. No match: an empty collection. Any other
  filter: 400. `propertyName` as for the other layers.
- **Tests:** the fake answers a sample's box with its rows, a box far away with none, and a
  malformed filter with 400.

### T2: The notification lookup (§5) · *needs T1* · ✅ done (`4df35eb`)
> Done. API for T3/T4: `await notifications.lookup(land, units, deps)` → `Notifications |
> None` (None: land without area; raises `WfsError`). `land` is the GeoJSON geometry, `units`
> the land's cadastre features (`properties.tunnus` + geometry: `[feature]` for a unit,
> `prop.units` for a property), used for each row's `cadastral_id`. `for_tool(land, units,
> deps)` → `(summary | unavailable() | None, found)`; `summary(found, settings)`,
> `unavailable()`, `map_features(found)`, `notifications.CITATION`. So T4's `unit_land` /
> `property_land` will need to give the units too, not only the geometry. Map feature
> properties: §5.2's keys plus `work_code` and `group`; `filed_for` only when set (as in the
> model items), `stand` and `volume_m3` may be null. Protection got `Land.reaches_into`
> (used by its `measure`, no behaviour change). Added the `tzdata` dependency: Windows Python
> has no time zone data for `ZoneInfo("Europe/Tallinn")`.
- `tools/notifications.py`:
  - the work-type table (§3): code → Estonian name and legend group;
  - the box: the land's bounds with radius 0 (`protection.search_box`), the CQL string
    (`protection.bbox_filter`), the request with the field list;
  - on the land: reuse protection's `Land` / `measure` (or factor the part both need into a
    shared helper, without changing protection's behaviour). Keep a row when it reaches more
    than `PROTECTION_EDGE_M` into the land; drop rows that only touch or lie outside;
  - drop rows valid until before `today_utc()`;
  - per row, §5.2's keys: `stand` through `forest_stands.stand_name` (`null` for 0 or empty);
    `decided` as the date in `Europe/Tallinn`. For a property: `cadastral_id` is the unit the
    row overlaps most, and `filed_for` is set only when `katastri_nr` differs;
  - the order (§5.2); the model summary (§5.3) with totals, `by_work_type`,
    `valid_until`, `volume_missing`, the `MAX_NOTIFICATIONS` cap and `items_truncated`;
    `unavailable()`; `for_tool(land, units, deps)` → `(summary | unavailable() | None,
    found)`, like `protection.for_tool`;
  - the map FeatureCollection (§5.4) with `group`.
- Setting `MAX_NOTIFICATIONS` (30), also in `.env.example`.
- **Tests:**
  - row mapping on hand-made rows: stand 0, stand 902, unknown code (→ code itself, group
    `other`), missing volume, a decision at 22:30 UTC (→ the next day in Tallinn);
  - on the land, on hand-made shapes: inside, a neighbour sharing the boundary, a 3 m sliver,
    partly inside (kept);
  - a row valid until yesterday is dropped, and one valid until today is kept;
  - the CQL string exactly;
  - the samples against the fixtures:
    - 855106: 6 rows, all `cadastral_id` 86301:004:0446, none with `filed_for`. By work type:
      harvendusraie 1 / 2.77 ha, sanitaarraie 2 / 2.05, lageraie 2 / 1.42, aegjärkne raie
      1 / 0.29. Total 6.53 ha, `volume_missing` 6, valid until 2028-10-12 to 2028-10-13.
      None of the box's neighbour rows is kept;
    - 26056050: 5 rows with `filed_for` 65402:002:0100;
    - 18803:003:0119: 13 lageraie rows with quarters (`HA160-…`) and volumes;
    - the existing samples: `count` 0;
  - the cap: `items_truncated` with the totals still over all rows;
  - one failed request → `WfsError` from the lookup, `unavailable()` from `for_tool`;
  - no geometry, `work_code`, `sys_id` or decision text in the summary.

### T3: Notifications in `get_cadastral_unit` and `get_property` (§6) · *needs T2* · ✅ done (`90faae7`)
> Done as specified. Both tools run the lookup in one `asyncio.gather` with protection (and
> the unit's property count); `notifications` follows `protection`. The citation order lives in
> `notifications.citations(own, notified, protected)`, used by both tools. Test helpers:
> `conftest.with_land_lookups(handler)` (replaces `with_eelis`: EELIS and `teatis` from the
> fixtures), `is_teatis`, `is_land_lookup`. No fixture sample has both notifications and
> protection nearby, so the full order (cadastre, metsaregister, EELIS) is tested on the helper.
- `get_cadastral_unit`: the lookup on the unit's outline, in the same `asyncio.gather` as the
  property count and protection; `notifications` after `protection` (add it to `RESULT_KEYS`);
  `null` without geometry.
- `get_property`: the lookup on `property_boundary(prop)` with the unit outlines (share them,
  don't compute them twice), at the same time as protection. `skipped: too_many_units` above
  `MAX_PROPERTY_UNITS`; `null` when the union fails.
- Citations: `Citation("Keskkonnaagentuur, metsaregister")` when something is found, after the
  cadastre's and before EELIS's (§6.3). The tool descriptions (§6.4).
- Tests that script their own WFS handler (like `conftest.with_eelis`) need the `teatis` branch
  too. Add a helper the same way rather than editing each test.
- **Tests:** both tools on 855106 / 86301:004:0446 (the field, the citation and its place);
  the existing samples (`count` 0, no extra citation); the register down →
  `notifications.error`, and the tool still succeeds; over the unit limit → `skipped`. The
  existing tests change only by the new field.

### T4: Map endpoints (§7) · *needs T2* · ✅ done (`08ea004`)
> Done. For T6: `GET /api/map/notifications/{id}` and `/api/map/property-notifications/{id}`
> → `{cadastral_id, geojson}`; the features' properties are T2's map keys (`number`,
> `cadastral_id`, `filed_for` only when set, `stand`, `work_type`, `work_code`, `group`,
> `area_ha`, `volume_m3`, `decided`, `valid_until`). Errors: 422, 503 "Metsaregistri teenus ei
> vastanud. Proovi hiljem uuesti." or the cadastre's message, 409. `unit_land` /
> `property_land` now return a `MapLand(geometry, units)`; protection and notifications share
> `land_layer(...)`, and the protection endpoints behave as before.
- `GET /api/map/notifications/{cadastral_id}` and
  `GET /api/map/property-notifications/{cadastral_id}` in `api/map.py`. The land comes from
  `unit_land` / `property_land`, logged as `map_notifications` / `map_property_notifications`.
  Share the shape of `protection_layer` rather than copying it.
- **Tests:** 200 with 6 features for 86301:004:0446 and for the property from any of its three
  units; empty for 21401:001:0123 and for an unknown unit; 422; 503 for the register and for
  the cadastre, each with its message; 409 for too many units. A tool run and the endpoint for
  the same land send the `teatis` request once (cache).

### T5: System prompt (§10) · *needs T3* · ✅ done (`fe2cc5e`)
> Done. One difference from spec §1: tool results are not kept between answers, so for a
> follow-up such as "Kas eraldisel 2 on raieteatis?" the prompt says to answer from `items`,
> or to call the tool again when the result is gone. Check this in T9's manual run.
- A new section "Forest notifications" in `agent/prompts/system.md`, after "Nature
  protection". Also update: the capability line, the map paragraph (the "Metsateatised"
  checkbox, off until ticked), the "doesn't cover" list (remove forest notifications, add old
  ones) and the glossary (metsateatis and the ten work types).
- Key rules from §10: a valid notification doesn't mean the felling was done; never say
  whether a new one would be accepted; no volume total when `volume_missing` > 0; `filed_for`
  and the stand number may differ from today's data.
- No automated test (there is none for the prompt). Checked in T9's manual run.

## Frontend

### T6: `MapState` notifications (§8.1) · *needs T4* · ✅ done (`223138e`)
> Done. For T7/T8: `map.notifications` (`NotificationCollection | null`, null also when
> empty), `map.notificationsVisible`, `map.notificationsStatus` (`LandLayerStatus`: idle,
> loading, empty, error), `map.setNotificationsVisible(on)`. Types and `NOTIFICATION_GROUPS`
> in `lib/map/notifications.ts`; `fetchNotifications` / `fetchPropertyNotifications` in
> `api.ts`. The third constructor argument (now `LandFetchers`) takes `notifications` and
> `propertyNotifications` next to protection's `unit` and `property`. Instead of copying
> protection's loading code, both layers now use one `LandLayer` class
> (`lib/map/land-layer.svelte.ts`: load once per scope, cancel, reset, retry on a tick);
> protection only passes `anyOverlaps` to turn itself on. `MapState`'s protection fields are
> now read-only getters; the behaviour and its tests are unchanged. The panel tests'
> `nothingNear` also answers the notification requests.
- `lib/map/notifications.ts`: the types (`NotificationCollection`, `NotificationProperties`
  as §5.2 + `group`) and the groups in legend order.
- `lib/map/api.ts`: `fetchNotifications`, `fetchPropertyNotifications`.
- `MapState`: `notifications`, `notificationsVisible`, `notificationsStatus`. They load like
  protection: when a unit or property scope has its outlines, once per scope. Property scope
  uses the smallest unit. **Never on by itself.** `setNotificationsVisible(on)` retries after an
  error. Reset and cancel on a scope switch. Injectable fetchers through the third constructor
  argument, next to the protection ones.
- **Tests (node):** loads once per scope, and after a `stand` event that switched the map;
  property scope uses the smallest unit; stays off when features arrive; ticking shows them;
  `empty`, `error` and retry; a scope switch while loading drops the answer; no `fitTarget`,
  no `unseen`; search scope loads nothing; replaying a chat's events loads it (still off).

### T7: Layer, checkbox and legend (§8.2, §8.3) · *needs T6* · ✅ done (`2f39133`)
> Done; the styles await Oliver's check by eye. For T8: the layer is `notificationsLayer`
> (source `notificationsSource`) in `MapPanel`, between `standsLayer` and `parcelLayer`; its
> hatch fill makes a click anywhere inside hit a feature. It is not a snap layer. In
> `lib/map/notifications.ts`: `NOTIFICATION_STYLES` (colour, outline width and dash, hatch
> direction `up`/`down`/`cross`, spacing, line width), `notificationLegend(features)` (rows
> with `label`, `count`, `area`), `groupOf` (unknown → `other`), `hatchTile` (the pattern tile,
> scaled to the device pixel ratio), `hatchBackground` (the legend swatch's CSS) and
> `NOTIFICATION_ATTRIBUTION`. The legend sits between the species and protection legends,
> like those after the checkbox list; a row reads "Lageraie" and, right-aligned, "2 · 1,42 ha".
> Both land checkboxes share `landLayerDisabled(status, data)` in the panel. Protection's
> `legendBorder` now takes any style with a `dash`.
- `lib/map/notifications.ts`: the group styles (pure parameters: hatch angle, spacing, line
  width, outline width, dash), the legend rows (group, count, area in Estonian format) and the
  attribution.
- `MapPanel.svelte`:
  - the checkbox between "Eraldised" and "Looduskaitse", with its statuses ("Laen
    metsateatisi…", "Kehtivaid pole", "Laadimine ebaõnnestus");
  - the layer above the stands and below the unit outlines, with `CanvasPattern` hatch
    fills. Build each pattern once per group, not per feature;
  - the legend with CSS-hatched swatches; the attribution.
- **Tests:** the legend rows for a mixed collection (order, counts, areas) as node tests; the
  checkbox states (loading, empty, error, off until ticked) in
  `components/MapPanel.svelte.spec.ts`, following its existing tests.
- Implement the spec's starting styles. Oliver checks them by eye afterwards: property 855106
  and 18803:003:0119, both basemaps, with and without stands. Not blocking: note in the commit
  that the styles await his check.

### T8: Popups (§8.4) · *needs T7* · ✅ done (`8c94331`)
> Done as specified. `popup.ts`: `notificationBlocks`, `notificationLines`,
> `notificationHeading` (one: "Metsateatis", more: "Metsateatised", used for the popup and for
> the stand popup's section). Several notifications at one point are listed clear-cuts first
> (legend order), then by number. A missing work type shows its code. `observedDate` is now
> `estonianDate`, used for all dates. The panel's click order and both popups follow §8.4.
- `lib/map/popup.ts`: the notification popup rows (title by count, "Lageraie · eraldis 7", area
  and volume, "Kehtib 12.10.2028-ni · otsus 13.10.2026", "Teatis nr …") and the stand popup line
  ("Lageraie, kehtib 12.10.2028-ni").
- `MapPanel.svelte`: the click order (measuring point, search marker, stand, notifications,
  protection). Notifications come from `forEachFeatureAtPixel` on the notification layer, only
  while it is on. Add the "Metsateatis" section in the stand popup, before "Looduskaitse". Add
  the "Looduskaitse" section in the notification popup when protection is on.
- **Tests (node):** the rows with and without a stand and a volume; two notifications at one
  point; Estonian dates and decimal commas. A component test for the click order, following
  the existing popup tests.

## Finish

### T9: Docs and checks (§12) · *needs T1–T8* · ✅ done (`212e3b8`), manual run *pending*
> Docs done as listed. The full check list passes without `TEST_DATABASE_URL` (backend 878
> passed, 18 skipped for Postgres; frontend check, lint and 490 tests). Manual run:
> *pending*, Oliver runs it himself (2026-11-22). The map styles were checked by eye and
> accepted.
- Backend README: notifications in the two tools, the endpoints, `MAX_NOTIFICATIONS`.
  CLAUDE.md: notifications are loaded by the map from their endpoints like protection, never
  as a map event, and found by shape. `docs/future-ideas.md` idea 4: points to spec 13, with
  history and search across land kept as ideas.
- Run the full check list from the README (without `TEST_DATABASE_URL` is enough).
- Manual run with the real model and services (needs `backend/.env` with
  `ANTHROPIC_API_KEY`). If it can't run, write "*pending*" in the outcome. Note the outcome
  here:
  - "Räägi kinnistust 855106" → mentions the 6 notifications by work type, lageraie on stands
    3 and 7, valid until October 2028, no volume total. The checkbox is off. Ticking it hatches
    the six stands, and the legend has three groups;
  - "Kas eraldisel 2 on raieteatis?" afterwards → harvendusraie, 2,77 ha, until 13.10.2028;
  - unit 66801:001:2757 → its 5 notifications, and a short note that they were filed under
    65402:002:0100 if it comes up;
  - 21401:001:0123 → nothing about notifications; the checkbox says "Kehtivaid pole";
  - click a hatched stand → the stand popup has the "Metsateatis" line. With the stands off,
    the notification popup shows instead;
  - reopen the saved chat → the layer loads again, off.
