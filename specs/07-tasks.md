# Spec 07 tasks

> Work breakdown of [07-property-search.md](07-property-search.md). Each task is small enough to
> do, test and commit on its own. "§" refers to sections of the spec. Order follows the
> dependencies. Each task's tests must pass before it counts as done; the full check list runs
> in T11. `uv run pytest` must pass without Docker after every task.

## Decisions (agreed with Oliver)

- **Search by property name**, narrowed by a place (municipality, settlement or county). Exact
  name match with case variants; a name prefix only as a fallback when a place is given.
- **Matches are grouped by property** (`kinnistu`), not listed per cadastral unit.
- **How the bot asks:** one match → show it and say which; 2–8 → a numbered list and a
  question; more → ask for the place first, without a list.
- **Show the matches on the map** when there are not too many (2–8): numbered markers, so
  far-apart matches are visible at country scale, plus their outlines when zoomed in.
- **Whole properties:** all units on the map, and the stands of all units in one table and on
  the map.
- **The model and the user handle only cadastral numbers.** `get_property` and
  `list_property_stands` take any unit of the property; the property number is a backend
  lookup key.
- **Terms:** "kinnistu" (property) and "katastriüksus" (cadastral unit), never mixed.
- **Map layers the user can show and hide:** "Kinnistu" (the property's outer boundary, the
  union of its units), "Katastriüksused" and "Eraldised". They reset to their defaults when the
  map switches to another unit or property.
- **`kinnistu` is the land register's number**, confirmed by the manual check (T1) on
  2026-11-17. Until then it was an internal key; since then the bot shows it as the kinnistu
  number, and `get_property` / `list_property_stands` also take it (`property_id`, with
  `cadastral_id` ''), so users can find a property by its number.
- **Fixtures are saved per unit and per property** (`ky_kehtiv_<id>.json`,
  `kinnistu_<number>.json`, `eraldis_<id>.json`); the fake WFS combines them for `IN` filters
  and emulates `propertyName` for the queries without geometry, rather than saving each
  combined query as its own file.

---

## Backend

### T1: Data notes, fixtures and the WFS `count` parameter (§4, §12)
- Add §4's findings to `docs/data-notes.md` §1: the name field, `ILIKE` failing on Estonian
  letters, `IN` and place prefixes working, `kinnistu` grouping and its nulls, timings. Move
  `kinnistu` out of the "not needed" row.
- **Manual check (§4.2):** look up 20301:002:0962 and 21401:001:0123 on Maa- ja Ruumiamet's
  public map application and compare the kinnistu number it shows with the `kinnistu` field
  (641740, 5765750). Record the result in the data notes and in the Decisions above.
- Save fixtures (no geometry trimmed away where the tests need it):
  - `kataster/`: name "Kõnnu" without a place (55 units, too many), "Kõnnu" + "Tõrva" (one
    property, 3 units), the units of `kinnistu='641740'` with and without geometry, a 2–8
    match search (e.g. a name + place giving 2–3 properties, one with `kinnistu` null), a
    prefix fallback, and an empty result;
  - `metsaregister/`: stands for `katastri_nr IN (…)` of a property whose units share a stand
    name (find one; if none exists among real data, note it and build the test from two
    single-unit fixtures).
- `WfsClient.get_features(..., count: int | None = None)`: adds `count` to the request (and so
  to the cache key).
- **Tests:** the client sends `count` only when given, and two counts are cached separately.

### T2: Map scope in events and replay (§8.1, §9) · *needs nothing*
- `MapUpdate` and `MapEvent`: new `scope: str`; `cadastral_id: str | None`; layers `property`
  and `matches`. A tool can now return more than one map update (`get_property` sends `parcel`
  and `property`): `ToolOutput.map` becomes a tuple, emitted in order.
  The existing tools set `scope=f"ky:{cadastral_id}"`.
- `history/turn.py` collects `stands_scope` (the scope of a `stands` event) instead of
  `stands_parcel`.
- Migration: rename `messages.stands_parcel` to `stands_scope` and rewrite values `X` → `ky:X`
  (and back on downgrade). Models, repos, fakes and the conversations API field follow.
- `final_map_events` follows §8.1: scope switches, the property exception (a `ky:<U>` event
  where `U` is one of the current property's parcel outlines), and scope-less old events as
  `ky:<cadastral_id>`.
- **Tests:** §9.1's cases, plus: a `ky:<U>` `parcel` or `stands` event for a unit of the
  current property switches to the unit scope (only `stand` events stay); the existing
  `final_map_events` tests unchanged; the migration in
  the Postgres smoke test; the contract tests with `stands_scope`.

### T3: Name validation and query building (§5.1, §5.2) · *needs nothing*
- `validation.py`: `normalize_place_name(value) -> str | None` (trim, collapse whitespace,
  1–60 chars, the allow-list) and the `invalid_name` / `invalid_place` results.
- Pure helpers (in `tools/property_search.py` or a small `tools/cql.py`): the case variants of a
  name and a place, and the CQL for step 1, the prefix fallback and step 2.
- **Tests:** variants ("kõnnu", "metsa-jüri", "Surju metskond 4", already capitalised input);
  every forbidden character (`'`, `"`, `%`, `_`, `\`, `*`, `;`, `(`) is rejected; the built CQL
  for each case, as exact strings.

### T4: `find_properties` (§5) · *needs T1–T3*
- `tools/find_properties.py`: the two-step query, grouping and order (§5.4), the result shapes
  (§5.5), the `matches` map event with scope `otsing:<name>|<place>`, citation and status
  message. Register it in `registry.py`.
- Settings: `SEARCH_FETCH_LIMIT`, `SEARCH_MAX_PROPERTIES` (and `.env.example`).
- **Tests (fake WFS):** too many (with `municipalities`, and without when `numberMatched` is
  above the fetch limit); one property; 2–8 with a unit without `kinnistu`; prefix fallback
  only with a place; nothing found; service down; `cadastral_ids` truncation; the map event
  only for 2–8 matches, its features carry `n`; no geometry in `model_result`.

### T5: `get_property` and the property in `get_cadastral_unit` (§6) · *needs T1, T2*
- `tools/get_property.py`: input any cadastral number; the unit → `kinnistu` lookup; the
  property's units with geometry; totals, units list (`MAX_UNITS_IN_RESULT`), the `parcel` map
  event with scope `kinnistu:<id>` (or `ky:` for a unit without a property), citation.
- The `property` map event: the union of the units with `shapely` (`uv add shapely`; confirm a
  Python 3.14 wheel first). A failed or empty union is logged and the event left out.
- Share helpers with `cadastral_unit.py` (move them to a common module if that's cleaner).
- `get_cadastral_unit`: `property_id` and `property_unit_count` (§6.3); a failed second query
  leaves the count null and doesn't fail the tool.
- **Tests:** a 3-unit property (sums, null land cover stays null, distinct names and
  settlements, latest change date); a unit without a property; unit not found; the property
  number validated before use (a fixture with a malformed `kinnistu` value); the `property`
  event for touching units (one polygon) and for units in two places (a multipolygon), and none
  when the union fails; `get_cadastral_unit`
  with and without a property and with the second query failing; existing tests unchanged
  apart from the two new fields.

### T6: `list_property_stands` and its map endpoint (§7) · *needs T5*
- Refactor `forest_stands.py` so the row mapping, summary and truncation can run over several
  units; `list_forest_stands` output stays byte-for-byte the same (its tests unchanged).
- `tools/property_stands.py`: units via T5's lookup, `MAX_PROPERTY_UNITS` (`too_many_units`),
  stands with `katastri_nr IN (…)`, `cadastral_id` per stand, `by_unit`, per-unit
  `duplicate_name`, map event with scope `kinnistu:<id>` and `cadastral_id` on every feature.
- `GET /api/map/property-stands/{cadastral_id}` in `api/map.py` (§7), logged like
  `map_stands`.
- Settings: `MAX_UNITS_IN_RESULT`, `MAX_PROPERTY_UNITS`.
- **Tests:** two units with the same stand name (not flagged as duplicates; both present with
  their units); a unit with no stands in `by_unit`; truncation across units; too many units; a
  unit without a property; the endpoint's 200/422/409/503.

### T7: System prompt (§10) · *needs T4–T6*
- Add the rules of §10 to `agent/prompts/system.md`, set the "kinnistu number" rule from T1's
  check, and update "What you can do right now", the "tools do not cover" sentence and the
  glossary.
- **Tests:** the prompt test (if any) still loads; every registered tool name appears in the
  prompt (add this check if it doesn't exist).

## Frontend

### T8: `MapState` with scopes (§8.1, §8.2, §9.2) · *needs T2*
- `types.ts`, `toMapEvent`: `scope` (defaulting to `ky:<cadastral_id>` when missing),
  nullable `cadastral_id`, layer `matches`.
- `MapState`: `scope` instead of `cadastralId`; derived `units`; the switch rule with the
  property exception; `matches` state and `fitTarget = 'matches'`; `hasContent` includes
  matches; the stands request picks the endpoint by scope (`fetchStands` /
  `fetchPropertyStands` in `map/api.ts`); disabled in search scope;
  `highlightStand(name, cadastralId?)`, `focusStand(name, cadastralId?)`; `property` state and
  `propertyVisible` / `unitsVisible` (§8.4), reset with the scope.
- `ChatStore`: `standsScope` instead of `standsParcel` (live and from a stored conversation).
- **Tests (`state.spec.ts`, `store.spec.ts`, `api.spec.ts`):** each §9.1 case on the frontend
  side; the layer toggles reset on a scope switch and keep their data when hidden; a property's
  stand event for one of its units keeps the property; highlighting by name
  and unit picks only that unit's stand; the checkbox endpoint per scope; old events without
  `scope` still work.

### T9: Map panel: several units, matches (§8.2, §8.3) · *needs T8*
- Draw every unit outline and the property boundary with §8.4's styles (unit labels from zoom
  14, decluttered under the stand names); stand popups use the clicked feature's
  `cadastral_id`; the header title per scope.
- The layer checkboxes of §8.4 in the control box, per scope; disabled while a layer has no
  data.
- The `matches` layer: outlines in their own colour, a numbered marker per match at its extent
  centre (always on top), the numbered list in the control box; clicking a row or marker zooms
  to that match.
- **Tests:** pure helpers (marker positions from features grouped by `n`, the header title per
  scope) as node tests. Manual check in the browser with the fixtures replayed, or with the
  real backend: far-apart matches at country scale, close matches in one village.

### T10: Stand links across units (§9.2) · *needs T8*
- `tables.ts`: in a table with a "Katastriüksus" column, a stand link carries
  `data-cadastral-id` from the same row; `tableAction` returns it; `Message.svelte` calls
  `map.focusStand(name, cadastralId)` and compares `map.scope` with `message.standsScope`.
- **Tests:** a property table with the same stand name in two rows of different units links each
  to its own unit; a single-unit table works as before.

## Finish

### T11: Docs and checks (§12)
- Backend README: the three new tools, their settings, map event `scope` and layer `matches`,
  the new map endpoint. CLAUDE.md: the map holds a scope (unit, property or search), not one
  cadastral number; the `stands_scope` column. `forest-chatbot-spec.md`: tick off "search by
  place name" as partly done (by property name).
- Run the full check list from the README, with and without `TEST_DATABASE_URL` (T2 changed
  the DB layer).
- Manual run with the real model and services, and note the outcome here:
  - "Mis metsa on mu Kõnnu kinnistul?" → asks for the place → "Tõrva vallas" → the property;
  - a name with 2–8 matches → numbered list with cadastral numbers, numbered markers on the
    map → "teine" → that property;
  - 21401:001:0123 → as before; 20301:002:0962 → mentions the 3-unit property and offers it;
  - the property's stands → table with "Katastriüksus", links highlight the right unit's stand;
  - reopen the saved chat → the property map and its stands come back.

**Outcome (2026-11-17):** docs updated; the full check list passes (backend 449 passed and
15 skipped without `TEST_DATABASE_URL`, 464 passed with it; frontend 178 passed). Oliver checked
the map panel by eye. The manual run with the real model above: *pending.*
