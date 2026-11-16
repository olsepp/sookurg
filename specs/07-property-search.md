# Spec 07: Find land by property name, and whole properties

> Seventh step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Builds on
> [spec 06](06-chat-history.md). The brief lists "search by address or place name" as a later
> phase. This spec brings in search by **property name**, and shows a property that consists of
> several cadastral units as one thing.
> Goal: a forest owner who doesn't know their cadastral number can find their land by its name,
> and sees all of it (every cadastral unit, every stand) on the map, not one unit at a time.

## 1. Goal

Mari owns a forest property called "Kõnnu" in Tõrva vald. She doesn't know its cadastral
number. She asks: "Mis metsa on mu Kõnnu kinnistul?"
- There are 55 cadastral units named "Kõnnu" in Estonia. The bot asks in which municipality or
  village it is.
- She answers "Tõrva vallas". The bot finds one property, made of 3 cadastral units in
  Taagepera and Pilpa küla, and summarises it: total area, forest land, units.
- "Näita kaardil" shows all 3 units. She ticks "Eraldised" and sees the stands of all units.
- She asks for the stands. The answer has one table with a "Katastriüksus" column; clicking a
  stand name highlights the right stand, even where two units have a stand with the same
  number.

Jaan asks about "Kase" in Pilpa küla and gets three matches. The bot lists them, numbered, with
where they are and how big; the map shows them as numbered markers. He answers "teine" and the
bot shows the second one.

Someone asking about a cadastral number gets the same answer as today, plus one line when the
unit belongs to a property with more units, and an offer to show the whole property.

## 2. Scope

### In
- Data findings in `docs/data-notes.md`, with fixtures (§4).
- A new tool `find_properties`: search by name, optionally narrowed by a place (§5).
- A new tool `get_property`: a whole property, all its units (§6).
- `get_cadastral_unit` reports the property a unit belongs to (§6.3).
- A new tool `list_property_stands`: the stands of all units of a property (§7).
- Map: a map "scope" that can be one unit, one property or a search result; several unit
  outlines; the property's outer boundary; numbered search matches; stands of several units;
  checkboxes to show and hide the property, unit and stand layers (§8).
- Saved chats: replaying the new map state, and stand links across units (§9).
- System prompt rules for searching, choosing and answering (§10).
- Docs (§12).

### Out
- Typo-tolerant search, or search by street address (Maa- ja Ruumiamet's address service; a
  separate spike, see §13).
- Search by clicking the map.
- Choosing a match by clicking it on the map (the user answers in the chat).
- Clickable answer choices in the chat.
- Owner names: the public cadastre has none, and the app never shows any.
- Saved "my properties" (a later spec builds on this one).

## 3. Terms

Two registers are involved, and the code, UI and prompt use these terms consistently:

| Term | Estonian | What it is | Where it comes from |
| --- | --- | --- | --- |
| cadastral unit | katastriüksus | a piece of land with a boundary and a cadastral number | the cadastre (Maa- ja Ruumiamet), `kataster:ky_kehtiv`, one feature per unit |
| property | kinnistu | what is owned and usually has the name; one or more cadastral units | the land register (kinnistusraamat, run by the courts) |
| property number | kinnistu number | the land register's number for the property | the cadastre's `kinnistu` field (see §4.2) |
| name | nimi | `l_aadress` of a unit, e.g. "Kõnnu", "Surju metskond 4" | the cadastre |

Avoid "parcel" in new user-facing text and prompt rules: it is ambiguous between the two. In
code, `unit` and `property` are used; existing names such as `cadastral_id` stay.

## 4. What the data supports

Checked against the live cadastre WFS on 2026-11-16. T1 moves this into `docs/data-notes.md` §1
and saves fixtures.

### 4.1 Search by name
- `l_aadress = 'Kõnnu'` (or `IN (…)`) finds 55 units in about 0.5 s. Exact matches are fast.
- **Names are not unique.** "Kõnnu": 55 units; "Kase": 1,387 units; names ending in "-Jüri":
  649. A name alone rarely finds one property; a place is needed.
- **`ILIKE` fails on Estonian letters.** `ILIKE 'kase'` and `ILIKE 'KASE'` work (1,387), but
  `ILIKE 'Kõnnu'` returns 0 even with the same case. Lowercasing on the server
  (`strToLowerCase(l_aadress) = 'kõnnu'`) works but takes about 5 s (no index). So the backend
  sends case variants with `IN` (§5.2) and never uses `ILIKE`.
- **Place filters work with `LIKE` and a prefix**: `ov_nimi LIKE 'Tõrva%'` (municipality,
  "Tõrva vald"), `ay_nimi LIKE 'Pilpa%'` (settlement, "Pilpa küla"). Combined with the name:
  0.5–1 s.
- **A prefix on the name** (`l_aadress LIKE 'Kõnnu%'`) also finds roads and other names that
  start the same way ("Kõnnu tee", municipal land). Only used as a fallback, with a place (§5.3).

### 4.2 Properties
- `kinnistu` groups units: `kinnistu='641740'` gives 3 units named "Kõnnu" in Tõrva vald, in
  two villages (Taagepera and Pilpa küla); `kinnistu='2359108'` gives 4 units named "Kõnnu" in
  Alutaguse vald. 0.6–0.9 s.
- **Not all land has one:** 3,023 units with forest land have `kinnistu` null, mostly municipal
  or unregistered land. Such a unit is a property of its own for this spec (§5.4).
- **What `kinnistu` is, is not yet confirmed.** From the name and values it looks like the land
  register's number. T1 checks two samples on Maa- ja Ruumiamet's public map application (which
  shows a unit's kinnistu number). If it matches, the bot may call it "kinnistu number"; if not,
  it is only an internal grouping key, never shown, and the bot names properties by name and
  place. Record the outcome in `docs/data-notes.md`.
- The name is a unit's field. Units of one property usually share it, but nothing guarantees
  that. Grouping always goes by `kinnistu`, never by name.
- State forest: 18,559 state-owned units are named "… metskond N". A state property can have
  many units; the limits in §7 apply.

## 5. Tool `find_properties`

### 5.1 Input
```jsonc
{ "name": "Kõnnu", "place": "Tõrva" }   // place "" = no place given
```
- `name`: the property's name as the user gave it.
- `place`: a municipality, settlement or county, **in the nominative** ("Tõrva", not "Tõrva
  vallas"), or `""` when the user gave none. The description tells the model to pass the most
  specific place the user gave (a village over a municipality).
- Strict schema: both properties are required strings (no nullable types, like the existing
  tools). An empty or whitespace-only `place` means no place; a non-empty one is validated.

Validation (`validation.py`, new `normalize_place_name`), for both values:
- trim, collapse whitespace, 1–60 chars;
- allowed characters only: Unicode letters, digits, space, `-` and `.`. Anything else (quotes,
  `%`, `_`, `\`, `*`, …) → `invalid_name` (or `invalid_place`) with an English message for
  the model, like `invalid_cadastral_id`.

This allow-list is what makes the values safe in CQL (see "CQL injection" in CLAUDE.md). No
quote escaping is needed because quotes can't get through, and `LIKE` wildcards can't either.

### 5.2 Query
Case variants of the name, deduplicated: as given; first letter upper case; every part split
on spaces and hyphens with its first letter upper case ("metsa-jüri" → "Metsa-jüri",
"Metsa-Jüri"). Place variant: first letter upper case.

```
l_aadress IN ('kõnnu','Kõnnu')
  [AND (ov_nimi LIKE 'Tõrva%' OR ay_nimi LIKE 'Tõrva%' OR mk_nimi LIKE 'Tõrva%')]
```

Step 1, without geometry: `propertyName` = `tunnus, l_aadress, kinnistu, mk_nimi, ov_nimi,
ay_nimi, omvorm, pindala, mets, muudet`, `count = SEARCH_FETCH_LIMIT` (200). The WFS client
gets an optional `count` parameter for this (part of the cache key, as the URL is).

Group the rows into properties (§5.4). Then:
- **0 properties:** §5.3.
- **More than `SEARCH_MAX_PROPERTIES` (8):** no step 2, no map. Return `too_many` (§5.5).
- **1–8 properties:** step 2 fetches **all units** of those properties, with geometry:
  `kinnistu IN (…) OR tunnus IN (…)` (the second list for units without a property). This also
  picks up a property's units that have another name, so the counts and areas are complete.

### 5.3 Nothing found
If nothing matches exactly **and a place was given**, try once more with a name prefix
(`l_aadress LIKE 'Kõnnu%'`, each case variant, `OR`ed) and the same place filter. If that finds
something, the result says `prefix_match: true`, and the bot says these are names that start
with the given one. Without a place, no prefix search (it would match thousands of roads).

Still nothing → `found: false`. The bot suggests checking the spelling and the place, or giving
the cadastral number.

### 5.4 Grouping and order
- Units with the same `kinnistu` are one property. A unit with `kinnistu` null is a property on
  its own with `property_id: null`.
- Order: municipality, then settlement, then the smallest cadastral number. Number the
  properties `n` = 1, 2, … in that order. The numbers on the map (§8.3) are the same.

### 5.5 Result for the model
```jsonc
// 1–8 properties
{ "found": true, "prefix_match": false, "match_count": 2,
  "matches": [
    { "n": 1, "property_id": "641740", "name": "Kõnnu",          // names: distinct, joined with " / "
      "county": "Valga maakond", "municipality": "Tõrva vald",
      "settlements": ["Pilpa küla", "Taagepera küla"],
      "unit_count": 3, "cadastral_ids": ["20301:002:0961", "20301:002:0962", "20301:002:0963"],
      "area_ha": 12.3, "forest_ha": 0.22, "ownership": "Eraomand" } ],
  "source": "Maa- ja Ruumiamet, katastriregister", "fetched_at": "…" }

// too many
{ "found": true, "too_many": true, "unit_count": 55,       // numberMatched
  "property_count": 31,                                    // null when not all rows were fetched
  "municipalities": [ { "name": "Saaremaa vald", "property_count": 6 }, … ],  // null likewise
  "source": "…", "fetched_at": "…" }
```
- `cadastral_ids`: at most 10 per match, plus `cadastral_ids_truncated: true` if cut.
- `municipalities`: only when `numberMatched ≤ SEARCH_FETCH_LIMIT` (every row was read),
  sorted by count, at most 15. It lets the bot ask "Kõnnu-nimelisi kinnistuid on Saaremaa,
  Tõrva, … vallas. Millises neist?".
- No areas for the `too_many` case.

**Map:** with 2–8 matches, a `matches` map event (§8.3). With exactly 1 match, no map event:
the bot goes on with `get_property`, and that tool puts it on the map.

**Citation:** `Maa- ja Ruumiamet, katastriregister` with no detail (the matches have different
change dates), only when something was found.

`status_message`: "Otsin kinnistut „Kõnnu“…" / "Otsin kinnistut „Kõnnu“ (Tõrva)…".

## 6. Whole properties

### 6.1 Tool `get_property`
Input `{ "cadastral_id": "20301:002:0962" }`: **any** unit of the property, validated like
today's cadastral numbers. The model and the user only ever handle cadastral numbers; the
property number stays a lookup key inside the backend, so nothing depends on §4.2's check.

1. Look up the unit's `kinnistu` (`tunnus='…'`, `propertyName=tunnus,kinnistu`; cached).
   Unit not found → `found: false`.
2. `kinnistu` null → the property is this unit alone: the result has `property_id: null` and
   `unit_count: 1`, and the map scope is `ky:<cadastral_id>`.
3. Otherwise `kinnistu='…'` with geometry: all units of the property.

The property number is validated as 1–10 digits before it goes into the second filter, even
though it comes from the service.

Result for the model:
```jsonc
{ "found": true, "property_id": "641740",
  "names": ["Kõnnu"], "county": "…", "municipalities": ["Tõrva vald"],
  "settlements": ["Pilpa küla", "Taagepera küla"],
  "unit_count": 3,
  "area_ha": 12.3, "land_cover_ha": { "forest": 0.22, "arable": …, … },   // sums; null if no unit has it
  "ownership": ["Eraomand"],                                            // distinct
  "units": [ { "cadastral_id": "…", "settlement": "…", "area_ha": …, "forest_ha": …,
               "land_use_purposes": [ … ] } ],                          // smallest number first
  "units_truncated": false,
  "last_changed": "2026-10-17",                                        // latest muudet
  "source": "…", "fetched_at": "…" }
```
- `units` lists at most `MAX_UNITS_IN_RESULT` (30); the totals cover all units.
- Reuse `get_cadastral_unit`'s helpers (`m2_to_ha`, `purposes`, land cover fields). Same
  allow-list rule: no `maks_hind`, no admin IDs.
- `property_id` is in the result for completeness; the prompt decides whether the bot may show
  it (§10).
- Map: two events, scope `kinnistu:<id>` (§8.1):
  - `parcel`: every unit's outline; each feature's properties: `cadastral_id`, `name`;
  - `property`: the property's outer boundary, one feature (`Polygon` or `MultiPolygon`; units
    in two villages may not touch), properties `name`, `unit_count`. The cadastre has no such
    geometry: it is the union of the units, computed with `shapely` (`unary_union`, new backend
    dependency; check it has wheels for Python 3.14). A union that fails or is empty is logged
    and the event is left out; the unit outlines still show.
  - A unit without a property gets only the `parcel` event, scope `ky:`.
- Citation: `muudetud <latest change>`.
- `status_message`: "Otsin kinnistu katastriüksusi…".

### 6.2 Which tool when
- The user gave a cadastral number: `get_cadastral_unit`, as today (plus §6.3).
- The user wants the whole property, or chose a search match: `get_property`. It also works for
  a unit without a property (`unit_count: 1`), so the bot doesn't need to tell the cases apart.

### 6.3 `get_cadastral_unit` reports its property
Two new result fields:
- `property_id`: `kinnistu`, or null;
- `property_unit_count`: from a second query `kinnistu='…'` with `propertyName=tunnus` (no
  geometry, cached); null when the unit has no property or that query failed. A failed second
  query does not fail the tool.

When `property_unit_count > 1`, the bot says the unit is one of N units of the property and
offers to show the whole property.

## 7. Tool `list_property_stands`

Input `{ "cadastral_id": "…" }`: any unit of the property, as in §6.1.

1. The property's units (the same lookups as §6.1, without geometry; cached). A unit without a
   property → the same result as `list_forest_stands` for it, with scope `ky:`.
2. More than `MAX_PROPERTY_UNITS` (20) units → `too_many_units` with `unit_count` and the first
   30 cadastral numbers. The bot asks which unit to show and uses `list_forest_stands` for it.
3. Stands: `katastri_nr IN ('…','…')`, the same layer, fields and code lists as
   `list_forest_stands`.

The result is `list_forest_stands`' result, with these changes:
- `property_id` and `cadastral_ids` instead of `cadastral_id`;
- every stand has `cadastral_id`;
- `by_unit`: `[{cadastral_id, stand_count, area_ha}]` for every unit, including units with no
  stands (`stand_count: 0`);
- `duplicate_name` only flags stands with the same name **in the same unit**. The same name in
  two units is normal and not flagged;
- truncation (`max_stands_in_result`) works across all units, largest stands first, as today.

Refactor `forest_stands.py` so both tools share the row-to-stand mapping, the summary and the
truncation. `list_forest_stands` must behave exactly as before (its tests stay unchanged).

Map: a `stands` event with scope `kinnistu:<id>`; each feature's properties gain
`cadastral_id`. Citation: as `list_forest_stands` (inventory years). `status_message`:
"Otsin kinnistu metsaeraldisi…".

`GET /api/map/property-stands/{cadastral_id}` (any unit of the property) serves the
"Eraldised" checkbox in property scope, like `GET /api/map/stands/{cadastral_id}` (same
response shape, `422` for an invalid number,
`503` when the service is down, `409 "Kinnistul on liiga palju katastriüksusi."` for
`too_many_units`).

`get_stand_composition` is unchanged: it takes a cadastral number and a stand name.

## 8. Map

### 8.1 Scope
The map shows one **scope** at a time. Every map event gets a `scope` field:

| Scope | Value | Made by |
| --- | --- | --- |
| one unit | `ky:<cadastral_id>` | `get_cadastral_unit`, `list_forest_stands`, `get_stand_composition` |
| one property | `kinnistu:<property_id>` | `get_property`, `list_property_stands` |
| search result | `otsing:<name>\|<place>` (normalised values; `place` empty when none) | `find_properties` |

Rules, the same in `MapState.apply` and in the backend's `final_map_events` (§9.1):
- An event whose scope differs from the current scope **switches** the map: everything of the
  old scope is dropped, as a parcel change does today.
- **Except:** a **`stand` layer** event with scope `ky:<U>`, while the current scope is a
  property whose parcel outlines include unit `U`, stays in the property scope (it only sets the
  highlight). This is what lets `get_stand_composition` highlight a stand on a property map.
  `parcel` and `stands` events with scope `ky:<U>` always switch to the unit scope, even for a
  unit of the current property: the user asked about that one unit.
- An event without `scope` (stored before this spec) has scope `ky:<cadastral_id>`.

`MapEvent` changes (backend `agent/events.py`, `MapUpdate`, frontend `types.ts`, `toMapEvent`):
- new `scope: str`;
- `cadastral_id` becomes nullable: set for `ky:` events, null for property and search events;
- layers `property` (§6.1) and `matches` (§8.3) are added.

### 8.2 Several units and their stands
- `MapState` replaces `cadastralId` with `scope` and a derived `units: ReadonlySet<string>`
  (the parcel features' `cadastral_id`s). Components read these, not `cadastralId`.
- The parcel layer draws every unit outline; the property layer draws the property's outer
  boundary (styles and toggles in §8.4).
- Stand features carry `cadastral_id`. The stand popup fetches the composition with the clicked
  feature's `cadastral_id`, not the map's.
- `highlightStand(name, cadastralId?)` and `focusStand(name, cadastralId?)`: with a cadastral
  number, only that unit's stands with that name; without one, as today.
- The "Eraldised" checkbox loads `/api/map/stands/{id}` in unit scope and
  `/api/map/property-stands/{id}` (with the property's smallest cadastral number) in property
  scope; it is disabled in search scope.
- Map header title: unit scope "Kaart · 21401:001:0123" (as today); property scope
  "Kaart · Kõnnu · 3 katastriüksust" (from the parcel features' `name`); search scope
  "Kaart · otsingu vasted".

### 8.3 Search matches
The `matches` event's GeoJSON has every unit of every match as a polygon feature with
properties `n`, `name`, `municipality`, `cadastral_id`. The backend sends no points.

The panel draws:
- each match's outlines, in one colour that differs from the parcel and stand styles;
- one **numbered marker** per match (a circle with `n`), at the centre of the extent of that
  match's features (computed in the browser). Markers are always drawn on top, so far-apart
  matches are visible at country scale while their outlines are too small to see;
- in the control box, a list "1 Kõnnu, Tõrva vald", … Clicking a row or a marker zooms to that
  match. It does not choose it: the user answers in the chat.

The view fits all matches when the event arrives (`fitTarget = 'matches'`), with the same
`maxZoom` as other fits.

### 8.4 Layers the user can show and hide
The control box (top left, under the basemap switch) has one checkbox per layer the scope has:

| Layer | Checkbox | Unit scope | Property scope | Search scope | Style |
| --- | --- | --- | --- | --- | --- |
| property boundary | "Kinnistu" | none | on | none | today's parcel style: dark 3 px on a 5 px white halo |
| unit boundaries | "Katastriüksus" (unit scope) / "Katastriüksused" (property scope) | on | on | none | unit scope: today's parcel style. Property scope: dark 1.5 px dashed on a 3 px white halo, so the property's edge stands out; the cadastral number as a label from zoom 14 (like stand names) |
| stands | "Eraldised" | off until the bot lists them, as today | same | none | unchanged |
| highlighted stand | no checkbox; the existing chip with ✕ | | | | unchanged |
| search matches | no checkbox: they are the whole map | | | always | §8.3 |

- `MapState` gets `propertyVisible` and `unitsVisible` (default `true`), next to
  `standsVisible`. All three return to their defaults when the scope switches, so a newly shown
  property never starts with its outlines hidden.
- Hiding a layer keeps its data and doesn't move the map. A hidden layer still counts for
  fitting (`fitTarget`), so "Näita kaardil" and stand links behave the same.
- A checkbox is disabled while its layer has no data (e.g. "Kinnistu" when the union failed).
- Clicking stands still works with the unit and property outlines hidden.
- The unit labels never collide with stand names: both layers use `declutter`, stands win.

## 9. Saved chats

### 9.1 Replaying the map
`final_map_events` follows §8.1: walk the events, track the current scope and its units (from
the last `parcel` event in that scope), drop everything before the last switch, keep the last
event per layer. Tests:
- a property scope followed by a `ky:` `stand` event of one of its units stays one scope;
- a property scope followed by a `ky:` `parcel` or `stands` event of one of its units switches;
- the same `ky:` event for a unit outside the property switches;
- old events without `scope` behave as before (the existing tests pass unchanged);
- a search followed by a property switches.

The frontend replays the result with `MapState.apply`, as today.

### 9.2 Stand links in answers
- `DisplayMessage.standsParcel` becomes `standsScope` (the scope of the answer's `stands`
  event). The column `messages.stands_parcel` is renamed `stands_scope` by a migration that
  rewrites existing values `X` to `ky:X`. The API field (`stands_parcel` in
  `GET /api/conversations/{id}`) is renamed to `stands_scope` too; frontend and backend ship
  together, so no compatibility shim.
- A message's stand names become links only while `map.scope === message.standsScope`, as
  today with the cadastral number.
- In a property stands table (it has a "Katastriüksus" column, §10), a stand link carries the
  row's cadastral number (`data-cadastral-id`), and a click calls
  `map.focusStand(name, cadastralId)`. `tables.ts` finds the column by its header text.

## 10. System prompt

Add to `agent/prompts/system.md`:
- **Finding land by name.** When the user names a property (talu, kinnistu, a place name for
  their land) without a cadastral number, call `find_properties`. Pass the place in the
  nominative, the most specific one given.
- **Too many matches** (`too_many`): don't list them. Ask for the municipality or village; if
  `municipalities` is present, name the most common ones.
- **Several matches:** list them numbered exactly as `n`, one line each: name, settlements and
  municipality, number of units, total area and forest land. **Each line must include one of
  the match's cadastral numbers** (e.g. "katastriüksus 20301:002:0961 ja veel 2"), because tool
  results are not kept between turns and the next turn needs it to show the chosen match. Then
  ask which one. Mention that the matches are on the map, numbered the same.
- **The user chooses** ("teine", "see Pilpa külas", a number): call `get_property` with that
  line's cadastral number from the conversation. Don't search again unless the choice is
  unclear.
- **One match:** go straight on with `get_property`, and say which one it is (name, place) so
  the user can correct it.
- **`prefix_match`:** say the names only start with what the user wrote.
- **Property answer:** start with name, place, number of units, total area and forest land;
  then a small table of units (Katastriüksus, küla, pindala (ha), metsamaa (ha)).
- **A unit of a bigger property** (`property_unit_count > 1`): one sentence saying it is one of
  N units of the property, and offer to show the whole property.
- **Property stands:** use `list_property_stands`. The table's columns are "Katastriüksus",
  "Eraldis", then the usual ones; the stand-name rules for the "Eraldis" column are unchanged.
  Summaries use the property totals; `by_unit` can be a short sentence or table.
- **`too_many_units`:** say the property has N units and ask which one to show.
- Terms: "kinnistu" for the property, "katastriüksus" for the unit, never one for the other.
- Show `property_id` as "kinnistu number" only if §4.2's check confirmed it (T1 sets this rule
  in the prompt one way or the other). Never ask the user for a property number.
- Remove "search by place name" from what the tools can't do, and update the "What you can do
  right now" list and the glossary (kinnistu).

## 11. Settings

| Setting | Default | Notes |
| --- | --- | --- |
| `SEARCH_FETCH_LIMIT` | `200` | units read in the first search step |
| `SEARCH_MAX_PROPERTIES` | `8` | above this, `too_many`; also the most matches drawn on the map |
| `MAX_UNITS_IN_RESULT` | `30` | units listed in `get_property` |
| `MAX_PROPERTY_UNITS` | `20` | units whose stands `list_property_stands` fetches at once |

## 12. Tests and docs

- No test calls the live WFS. New fixtures in `tests/fixtures/kataster/`: the name search
  (exact, with a place, prefix fallback, too many, nothing), a property's units (with and
  without geometry), a unit with `kinnistu` null; in `tests/fixtures/metsaregister/`: stands for
  `katastri_nr IN (…)` of a two-unit property where both units have a stand with the same name.
- `make_wfs` in `conftest.py` matches the new queries (the `count` parameter included).
- CQL safety tests: every rejected character in §5.1 never reaches a request.
- Docs: `docs/data-notes.md` (§4), backend README (new tools, settings, map event fields and
  scopes), CLAUDE.md (scope rule; the map holds a scope, not one cadastral number), README if
  the commands change (they shouldn't).

## 13. Open questions

1. **Is `kinnistu` the land register number?** Checked in T1 (§4.2); decides what the bot may
   show.
2. **Typo tolerance.** Maa- ja Ruumiamet's address service may handle "Konnu" or
   "Kõnnu talu" better than exact names. Spike later: does it return cadastral numbers, and what
   are its terms of use?
3. **Very large properties.** How many units do RMK properties have? If many exceed
   `MAX_PROPERTY_UNITS`, a later spec could page by unit.
4. **Privacy.** Searching by name finds private land, but only what Maa- ja Ruumiamet's public
   map already shows, and no owner names. No extra rule is planned; revisit before a public
   deployment.
