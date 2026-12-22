# Spec 15 tasks

> Work breakdown of [15-gps-measuring.md](15-gps-measuring.md). Each task is small enough to do,
> test and commit on its own. "§" refers to sections of the spec. Order follows the
> dependencies: the backend (T1–T5), the pure frontend pieces (T6–T8), opening the map
> (T9–T12), measuring on foot (T13–T16), then HTTPS for the dev server and the docs (T17,
> T18). Each
> task's tests must pass before it counts as done. The full check list runs in T18.

## How to work

- Read `CLAUDE.md` and spec 15 first, then what it builds on:
  - spec 10 §5–§6 (snapping, border areas), spec 11 §4 and §6 (saved measurements and when
    they are saved), spec 12 §4 and §6 (the multi-point line), spec 14 §6.6 (click and Escape
    order);
  - `docs/data-notes.md` §1 (cadastre) and §6.3 (the 5 m edge: distances in metres).
- Backend: `app/tools/units.py` (`unit_map`, `load_property`, `property_map`),
  `app/tools/cadastral_unit.py`, `app/tools/get_property.py`, `app/tools/geometry.py`,
  `app/api/map.py`, `app/api/conversations.py`, `app/history/rules.py`, `app/history/turn.py`,
  `app/db/models.py`, `app/db/repo.py`, `tests/conftest.py` (the fake WFS and its `BBOX`),
  `tests/fakes.py`, `tests/test_repo_contract.py`.
- Frontend: `lib/map/state.svelte.ts` (the measuring part: `setTool`, `addLinePoint`,
  `finishLine`, `undoLinePoint`, `addAreaPoint`, `#dropMeasurements`, the save callback),
  `lib/map/measure.ts` (`snap`, `outlinesOf`), `lib/chat/store.svelte.ts` (`send`, `open`,
  `reset`, `toHistory`, the scope switch check), `components/MapPanel.svelte` (`TOOLS`,
  `chooseTool`, `singleclick`, `snapped`, `onkeydown`, the "Mõõtmine" box),
  `components/ChatPanel.svelte`, `components/ChatInput.svelte`, `components/ChatHeader.svelte`,
  `components/HistorySidebar.svelte`, `components/Message.svelte`,
  `routes/(chat)/+layout.svelte`.
- Work on `main`, no feature branch. One commit per task (or a few small tasks together), the
  message naming them, e.g. "Units near a point (spec 15 T2)". Don't push. After each task,
  mark it done in this file with a short note (as `14-tasks.md` does) and commit that too.
- Before committing:
  - backend tasks: `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .`
    (from `backend/`). T4 and T5 change the DB layer: run the tests with `TEST_DATABASE_URL`
    too, and `uv run alembic upgrade head` / `downgrade -1` / `upgrade head` once.
  - frontend tasks: `npm run check`, `npm run lint`, `npm test` (from `frontend/`). Use the
    Svelte MCP (`svelte-autofixer`) on Svelte files. If the MCP isn't loaded in the session,
    run it through its CLI: `npx @sveltejs/mcp svelte-autofixer <file>`.
- No test calls the live WFS services, and none needs a real GPS: fake `navigator.geolocation`
  and the wake lock (T7, T8).
- The open questions (spec §12) that still have defaults: follow them; don't stop for them.
- Stop and ask the user only if something in the spec can't work as written. Examples: `BBOX`
  doesn't work on `ky_kehtiv` (T1); the map panel can't be kept from closing without breaking
  the chat layout on a wide screen (T16).

## Decisions (agreed 2026-12-19)

- **Opening without the model:** "Ava kogu kinnistu" / "Ava katastriüksus" open the map at
  once through new endpoints. A saved chat keeps the opening as a **map note** (role `map`).
  The model sees only a one-line context of the newest note, with the next question.
- **"Ava kogu kinnistu" is the main button**; "Ava katastriüksus" second.
- **Two modes** for the multi-point line: "Punktid" (taps) and "Rada" (track). A track adds a
  point every 5 m walked, not by time, and **"Lisa punkt siia" stays available while
  recording**: those points are pinned and never simplified away.
- **Start and end on a border:** within 15 m of a visible outline, the app asks "Pane
  piirile" / "Jäta siia". Middle points are never asked about or snapped.
- **Locked while a track records:** no closing the map, no chat, no history, no navigation,
  in three layers (disabled controls, refusing stores, navigation guard).
- **"Võta tagasi"** in a track drops the last 10 s.
- **Walking into another unit** changes nothing.
- **Screen kept on:** the Wake Lock API, with `nosleep.js` as the fallback.
- **PWA** and **optimizing the app for phones** are not part of this spec (separate specs
  later).

---

## Backend

### T1: Check the cadastre's `BBOX` (§5.1) · *needs nothing* · ✅ done
> `BBOX(geom,…,'EPSG:4326')` works; the field is `geom`. A 100 m box answers in 0.1–0.4 s.
> Touching units come whole, not clipped; feature `id`s are not stable (key by `tunnus`).
> Fixtures: the corner of 21401:001:0123 at Võiste (7 units within 50 m) and an empty box in
> Lake Peipus. The fake WFS answers cadastre `BBOX` from these and every other saved unit (a
> unit saved with all its fields wins over the `BBOX` fixture's partial one).
- Against the live service (by hand, `curl` or a short script; not a test): does
  `CQL_FILTER=BBOX(<field>,minLon,minLat,maxLon,maxLat,'EPSG:4326')` work on
  `kataster:ky_kehtiv`, and what is the geometry field called? Try `shape` and `geom`, and
  read `DescribeFeatureType` if neither works. Check the response time for a 100 m box.
- Pick a real spot with 3+ units within 50 m (e.g. near the corner of 21401:001:0123, or a
  village edge with small units). Save its answer, with the fields of §5.1 only (`propertyName`),
  as `tests/fixtures/kataster/ky_kehtiv_bbox_<lon>_<lat>.json`. Also save one empty answer
  (a box in a lake).
- `docs/data-notes.md` §1.3 "Search by shape": the request, the field name, the timing, what
  a unit touching the box looks like (whole geometry, not clipped).
- `tests/conftest.py`: the fake WFS emulates `BBOX` for `kataster` as it does for EELIS (the
  features whose geometry's extent meets the box).
- **If `BBOX` doesn't work:** stop and ask (another filter, e.g. `INTERSECTS` or `DWITHIN`,
  may; the spec then changes).
- **Tests:** a fake WFS test: a box around the fixture's spot gives its units, a box far away
  none.

### T2: Units near a point (§5.1) · *needs T1* · ✅ done
> `to_local` and its constants moved from `protection.py` to `geometry.py` (shared);
> `bbox_filter` takes the geometry field. `normalize_position` in `validation.py`; the
> endpoint parses the raw strings itself, so a missing or non-numeric value gets the same
> 422 "Asukoht ei ole Eestis.". A unit a few cm outside shows `distance_m` 1, not 0, so only
> `inside` units read "0 m". **WFS down is 503 "Katastri teenus ei vastanud. Proovi hiljem
> uuesti."**, as every other map endpoint (the spec's 502 and its text didn't match them).
> The position is not logged. 36 new tests (backend: 954 passed, 18 Postgres skipped).
- `tools/geometry.py`: `point_in_outline(point, geometry)` and
  `distance_to_outline_m(point, geometry)` (polygon and multipolygon, holes counted), in a
  local metric projection as the 5 m edge does. Reuse what is there.
- `tools/units.py`: `NEAR_METERS = 50`; `units_near(lon, lat, deps) -> list[dict]`: the
  `BBOX` request of the point ± 50 m (degrees at that latitude), only the fields of §5.1;
  each unit with `inside` and `distance_m` (rounded to whole metres); beyond 50 m dropped;
  inside first, then by distance; at most 5. The fields of §5.1's answer (`address`,
  `place` built from `ay_nimi` and `ov_nimi`, `property_id`, `area_ha` from `pindala`).
- `validation.py`: `lon` / `lat` finite and inside Estonia's box, else the 422 of §5.1. The
  CQL holds only the code's own formatting of the validated floats (6 decimals).
- `api/map.py`: `GET /api/map/units-near?lon=&lat=` → `{ units, fetched_at }`; WFS errors as
  the other map endpoints (502).
- **Tests:** inside a unit (first, distance 0); near two units (sorted); nothing within 50 m
  (empty list); the 5-unit cap (a fixture with more, or a fake WFS answer built in the test);
  outside Estonia, `NaN`, a string, a missing parameter (422); the WFS down (502); the CQL
  string holds only numbers (inspect the fake WFS's recorded request).

### T3: Opening without the model (§5.3) · *needs nothing* · ✅ done
> `units.py`: `unit_opening(feature, id)` / `property_opening(prop, boundary)` give a
> `MapOpening` (updates, the cadastre's citation, the note's title); the tools use them, and
> `open_unit` / `open_property` (raises `NoProperty`) serve the endpoints. `api/map.py`:
> `opening(kind, id, deps)` (the HTTP errors, for T4's `POST` too) and `opening_events`, which
> encodes through `agent/chat.py`'s `map_event` (was `_map_event`). Only the cadastre is asked
> (no EELIS, no notifications); `citations` is the cadastre's line only. WFS down is 503 with
> the cadastre's message, as in T2. A property's title: "Kaardil: kinnistu 641740 (Kõnnu · 3
> katastriüksust)"; names joined with " / " as `mapTitle` does. 23 new tests (backend: 977
> passed, 18 Postgres skipped); the tools' tests unchanged.
- Factor the map part out of `get_cadastral_unit` and `get_property` into `units.py`, e.g.
  `unit_map_updates(cadastral_id, deps)` and `property_map_updates(cadastral_id, deps)`, each
  returning the `MapUpdate`s, citations and the map note's title text (§5.3). The tools call
  them; their results (for the model and the map) don't change.
- `api/map.py`: `GET /api/map/open/unit/{cadastral_id}` and
  `GET /api/map/open/property/{cadastral_id}` → `{ events, title, citations }`. `events` are
  the same payloads the SSE `map` events carry (reuse `api/chat.py`'s encoding of a
  `MapUpdate`, factored out if needed). A bad number → 422, unknown → 404 "Katastriüksust ei
  leitud.", no property number → 404 "Katastriüksusel pole kinnistut.", WFS down → 502.
- **Tests:** the events equal what the tool emits for the same unit and property (run both
  over the same fixtures); the title texts; the 404s, 422 and 502; the tools' existing tests
  still pass unchanged.

### T4: Map notes in the database (§5.4) · *needs T3* · ✅ done
> Migration `c3a91f0d5e27` (up, down, up run on the dev and test databases). `append_map_note`
> also takes `sources` (stored grouped like an answer's), so a reopened note shows its source
> line; it returns None for another user's or a missing chat, and raises `TurnConflict` on a
> taken position (→ 409 "Vestlust muudeti samal ajal. Proovi uuesti."). `delete_last_turn`
> keeps its rule (the last row must be a retryable answer), so it never deletes a note; a
> note after a failed answer ends its retry, which matches the frontend's `canRetry` (last
> two messages). `GET /api/conversations/{id}` returns the note as a message (`role: "map"`,
> its text and sources); its events come back in the chat's `map_events` (the final map
> state), not per message, so reopening never loads every note's geometry. Endpoint errors
> pass through from T3 (422 / 404 / 503) with nothing stored. Also: a timing flake in
> `test_tool_get_property.py` (nested `fetched_at` in two seconds) fixed.
- Alembic migration: the `messages.role` check becomes `role IN ('user', 'assistant',
  'map')`; downgrade deletes `map` rows first, then restores the old check.
- `db/models.py`: the constraint. `db/repo.py`: `ConversationRepo.append_map_note(user_id,
  conversation_id | None, title, content, map_events) -> ConversationSummary`: creates the
  conversation when `conversation_id` is None (title as given), else appends to the user's
  own (another user's or a missing one → not found, as the other methods), moves
  `updated_at`. In the Postgres repo and `tests/fakes.py` (`down`, the fake clock).
- Check that list, search, `get_conversation` and `delete_last_turn` behave with a `map`
  row: search finds the note's text; `delete_last_turn` (used by retry) never deletes a map
  note.
- `api/conversations.py`: `POST /api/conversations/open-map` (`{conversation_id, kind,
  cadastral_id}`, both of the first keys required as in `/api/chat`; session; `check_origin`)
  → runs T3's helpers, then `append_map_note`, → `{ conversation, events, citations }`. The
  title of a new chat is the note's text without "Kaardil: ".
- **Tests:** repo contract (fakes and Postgres): new chat, existing chat, another user's →
  not found, `updated_at` moves. API: new and existing chat, 401 without a session, 403 with
  a foreign `Origin`, 404 for another user's chat, 422 for a bad body, 404 / 502 from T3
  passed through; `GET /api/conversations/{id}` returns the note (`role: "map"`, its text
  and events).

### T5: Map notes in the history rules (§5.4, §9) · *needs T4* · ✅ done
> `rules.py`: `_pairs` (a user row followed by its non-empty answer), `context_note` (the
> newest note after the last pair **sent**: a note before a failed answer still counts, as
> the model never saw it) and `map_note_context`: "(Kasutaja avas kaardil katastriüksuse
> X.)", "(Kasutaja avas kaardil kinnistu N, katastriüksus X.)", or "katastriüksused X, Y, Z"
> for several units (at most 10, then "ja veel N"). The line goes in front of the new
> message after the limits are checked (it isn't user input); the stored user message stays
> plain. `turn.py` loads the history without map events as before, then only that one
> note's events through a new repo method `get_message_map_events` (contract-tested).
> `final_map_events` / `final_scope` take answers' and notes' events in row order.
- `history/rules.py`:
  - `final_map_events` / `final_scope`: map rows' events count like an answer's, in row
    order;
  - `build_history`: walk the rows instead of pairing by position: a user row followed by an
    assistant row is a pair (skipped when the answer is empty, as now); map rows are not
    sent, except that the **newest map row after the last answer** becomes the line
    "(Kasutaja avas kaardil kinnistu 5765750, katastriüksus 21401:001:0123.)" (or the unit's
    form) in front of the new user message. The rest of the rules (odd count, starts with
    `user`) stay;
  - the context line is built from the map row's events (scope and cadastral ids), never
    from coordinates.
- `history/turn.py`: nothing should change; check that a turn after a map note stores and
  replays correctly.
- Measurements: `GET` returns them when their scope equals a map note's scope (it follows
  from `final_scope`; add the test).
- **Tests:** `final_map_events` / `final_scope` with a note after an answer, an answer after
  a note, only notes; `build_history` with notes between pairs (pairs still right), the
  newest note in front of the new message, an older note (before the last answer) dropped,
  a note at the very start; measurements kept for a note's scope.

## Frontend: the pure pieces

### T6: `track.ts` (§4.2, §7.2, §7.3) · *needs nothing* · ✅ done
> `Fix` lives here (pure), re-exported by `gps.svelte.ts`; also `UNDO_TRACK_MS` (10 s, for
> T13). `addFix` returns the same array when a fix is too close (1 mm slack, so exactly 5 m
> counts). `simplify` uses a stack, not recursion, and a local plane in metres on the same
> Earth radius as `ol/sphere`. `simplifyTrack` always simplifies at 1 m first (as §7.3
> says), and gives the ends and pinned points alone if even they exceed `maxPoints`, so T13
> must cap pinned points with the two ends in mind. 20 tests.
- `lib/map/track.ts` (new, pure): the constants of §4.2 and `BORDER_ASK_METERS = 15`;
  `usable(fix, now, maxAccuracy?)`; `TrackPoint = { point: LonLat; pinned: boolean; time:
  number }`; `addFix(track, fix, { manual })` (thinning by `TRACK_SPACING` from the last
  point, manual always added and pinned); `trackLength(track)`; `simplify(points, toleranceM)`
  (Douglas–Peucker in metres; a local projection as `measure.ts` measures); `simplifyTrack(
  track, maxPoints)`: piece by piece between pinned points and the ends, tolerance from 1 m
  doubling until ≤ `maxPoints`.
- **Tests (`track.spec.ts`):** `usable` at 20 m / 20.1 m and 10 s / 10.1 s; thinning at 5 m
  and 4 m; a manual point always added and resets the spacing; `simplify` keeps the ends,
  removes a straight line's middle, keeps a corner; `simplifyTrack` of a 5000-point zigzag
  reaches ≤ 100; pinned points survive any tolerance; the length.

### T7: `ScreenLock` (§4.3) · *needs nothing* · ✅ done
> `nosleep.js` 0.12.0: MIT, ships its own types. **Limit:** it uses `navigator.wakeLock`
> itself whenever that exists and plays its video only when the API is missing, so the
> fallback after a *refused* native request asks the native API again and usually ends in
> `'none'`. `createScreenLock(deps)` returns the `ScreenLock`; it has an `onchange` callback
> (the tracker mirrors `kind` into its state). On becoming visible it asks again for a
> dropped native lock and restarts the fallback's video. A request still in flight when
> `release()` comes lets go of what it gets. 14 tests.
- `npm install nosleep.js` (check the licence is MIT and that it has types, else a small
  `.d.ts`).
- `lib/map/wake.ts` (new): `ScreenLock` as in §4.3: native first, `nosleep.js` (lazy import)
  as the fallback, `none` when both fail; re-request on `visibilitychange` while wanted;
  `release()` releases whichever holds it. `navigator`, `document` and the NoSleep loader
  injectable.
- **Tests (`wake.spec.ts`):** native when it works; fallback when `wakeLock` is missing and
  when `request` rejects; `none` when both fail; re-acquired after the page is hidden and
  visible again, not after `release()`; `release()` for each kind.

### T8: `GpsTracker` (§4.1) · *needs T7* · ✅ done
> The test is `gps.spec.ts`, not `gps.svelte.spec.ts`: that name runs in the browser project
> here; node specs of `.svelte.ts` modules are `*.spec.ts` (as `state.spec.ts`). Extras:
> `supported`, `secure`, `wants(reason)`, `active`, `stop()`, `screenLock` (the lock's kind,
> reactive). A fix's `time` is when it arrived (the injected clock), not the device's GPS
> timestamp. `denied` clears the watch; turning a reason **on** tries again, turning one off
> doesn't. Timeouts and `POSITION_UNAVAILABLE` keep the watch and the last fix. 16 tests
> (frontend: 602 passed).
> Running vitest from Git Bash fails with `vite_ssr_environment_not_runnable` (the cwd's
> drive letter is `c:`, Vite loads twice as `c:` and `C:`); run it from a `C:\` path.
- `lib/map/gps.svelte.ts` (new): the class of §4.1 with `want(reason, on)`; watches while any
  reason wants it; the statuses; holds the `ScreenLock` while `'map'` or `'measure'` wants
  it. Geolocation, `isSecureContext`, the screen lock and the clock injectable.
- `acquire()` must be callable from a tap handler (§4.3): `want()` calls it synchronously in
  the same call, not in an effect.
- **Tests (`gps.svelte.spec.ts`, node):** one reason on → watching; two on, one off → still
  watching; none → `clearWatch`; statuses: insecure, no API, denied, unavailable, timeout then
  a fix → `on`; `fix` updated; the screen lock only for `'map'` / `'measure'`, released when
  they go.

## Frontend: opening the map

### T9: The API calls and the `map` role (§5.2–§5.4) · *needs T2, T3, T5* · ✅ done
> **Backend addition:** `POST /api/conversations/open-map` also returns `title`, the note's
> text (the spec's answer had only the chat's title, which the page can't show as the note),
> so it is the `GET`'s answer plus `conversation`. `MessageRole` and `OpenKind` /
> `MapOpening` in `types.ts`; `DisplayMessage.mapEvents` holds a live note's events (a
> reopened note has none: the server builds a saved chat's history). `toHistory` and
> `mapNoteContext` moved to a pure `lib/chat/history.ts` with `MAX_HISTORY_MESSAGES` /
> `MAX_INPUT_CHARS` (the store re-exports the latter; CLAUDE.md updated). **The context line
> is left out when it would push the message past `MAX_INPUT_CHARS`** (the backend checks
> every user message of an anonymous history). `fetchUnitsNear` sends 6 decimals. A map
> message still renders as an answer bubble until T10. 22 new frontend tests (624 passed);
> backend 1014 passed, 25 Postgres skipped.
- `lib/chat/types.ts`: `role: 'user' | 'assistant' | 'map'`; a map message has `content`
  (the note's text), its map events and citations.
- `lib/map/api.ts`: `fetchUnitsNear(point)`, `fetchOpenMap(kind, cadastralId)`.
  `lib/history/api.ts`: `openMapInConversation(conversationId | null, kind, cadastralId)`.
  All through `lib/http.ts`.
- `ChatStore`'s `toHistory`: mirror T5's `build_history` (map messages not sent, the newest
  after the last answer as the context line in front of the new message). Reading a saved
  chat (`open()`) keeps map messages and replays their events like an answer's.
- **Tests:** `api.spec.ts` for the three calls (URL, body, answer, an `ApiError` with
  `detail`); `toHistory` cases matching T5's `build_history` ones; `open()` of a chat with a
  map note replays its events.

### T10: `ChatStore.openOnMap` and the map note line (§5.4, §5.5) · *needs T9* · ✅ done
> `openOnMap` returns null when done, else the text to show: the `ApiError`'s detail, or
> `MSG_BUSY` "Oota, kuni vastus on valmis." while an answer streams or a chat is being
> opened. New `openingMap` state; `send()` and `canRetry` wait while it is set. A new chat's
> ID goes through the same `#conversation` / `onConversation` path as the first
> `conversation` event, so the root layout's `goto` to `/c/<id>` happens as for a message.
> The mode is fixed only by a successful opening; an anonymous chat stays anonymous after
> logging in. An opening that arrives after "Uus vestlus" or another chat is dropped (a
> saved note stays in its chat). The map events go through `#applyMapEvent`, now shared
> with `send()` (the empty-set save on a scope switch). New options `fetchOpenMap` and
> `mapFetchers` (the store's `MapState` loaders, for tests). `title`: a chat started with
> an opening is named after the note without "Kaardil: ", as the backend names it.
> `Message.svelte`: the note is a grey button line with a map icon (opens the panel) and
> the sources line under it (a snippet shared with answers). The stands' load then zooms
> to the stands, which lie inside the outlines. 11 new tests (frontend: 635 passed).
- `ChatStore.openOnMap({ kind, cadastralId })` as in §5.5: the mode (saved: the `POST`, a new
  chat `goto`s `/c/<id>` as the first `conversation` event does; anonymous: the `GET`), the
  note added to `messages`, the events applied (`apply`), the scope switch saving the empty
  set as in `send()`, `map.show()`, `map.setStandsVisible(true)`. Returns an error text or
  null. Refused while streaming. (The position, `gps.want('map', true)`, is T12.)
- `Message.svelte`: a `map` message as a small grey line with a map icon; a click calls
  `map.show()`; its citations under it as under an answer; no copy or retry.
- **Tests:** `store.spec.ts`: anonymous and saved openings (fake fetch), a new chat's
  `goto`, the map opened with the stands on, the scope switch with measurements saves the
  empty set, an error changes nothing, refused while streaming. `Message.svelte.spec.ts`:
  the note line and its click.

### T11: "Kus ma olen?" (§5.2) · *needs T8, T10* · ✅ done
> The lookup's logic is a runes class, `LocateLookup` in `lib/map/locate.svelte.ts`;
> `LocateButton` renders it and passes the tracker's fixes and status on in one effect. The
> 15 s wait is an injectable `schedule` (a prop), not fake timers: `expect.element` polls with
> timers. No fix at all after 15 s → it takes the first one that comes; `unavailable` shows
> as an amber line while waiting and becomes the error after 15 s; `denied` ends at once.
> Not inside any unit: "Sa ei ole üheski katastriüksuses. Vali lähim:" and the "Ava …"
> buttons appear under the picked row. The button is also disabled while a chat loads (title
> "Oota, kuni vastus on valmis."). Privacy line key `sookurg.locatePrivacySeen`. `ChatPanel`
> creates the tracker and stops it on unmount; `MapPanel` gets it in T12. Not checked in a
> real browser yet. 18 tests (frontend: 653 passed).
- `ChatPanel.svelte` creates the `GpsTracker` (as it creates `MapSplit`) and passes it to
  `ChatInput`'s actions and to `MapPanel`.
- `LocateButton.svelte` (new; props: the tracker, `ChatStore`, `fetchUnitsNear`): the button
  (a location icon and text), the popover box of §5.2 (waiting with
  the accuracy, the 50 m / 15 s rule, inside / nearby / nothing, the errors, the one-time
  privacy line in `localStorage`), "Ava kogu kinnistu" (main) and "Ava katastriüksus", which
  call `openOnMap` and close the box on success. `want('lookup', false)` once the lookup is
  done or cancelled. Escape and "Loobu" cancel. Disabled while streaming and in an insecure
  context (titles of §5.2); hidden without `navigator.geolocation`.
- **Tests (`LocateButton.svelte.spec.ts`):** the cases of spec §11 for it, with a fake
  tracker (fixes pushed by the test) and a fake fetcher; fake timers for the 15 s.

### T12: The position on the map (§8) · *needs T8, T11* · ✅ done
> `GpsTracker.mapClosed()` / `mapOpened()`: the panel calls them as it unmounts and mounts
> (`'map'` and `'measure'` off; `'map'` back on once if it was). `MapPanel` takes `gps` as an
> optional prop (no dot, no button without it, so older tests are unchanged). The dot shows
> while `'map'` or `'measure'` wants the position; grey when not `usable`, re-checked every
> second. The accuracy circle is `circular` on the ground. The position layer has its own
> canvas (`className`), as the tiles taint the shared one and a test reads the dot's colour
> back. "Minu asukoht" turned on, or tapped while not following, centres (zoom 17 or closer
> only for the button's first fix); tapped while following turns it off. Its title says
> which ("Näita minu asukohta" / "Too asukoht keskele" / "Peida minu asukoht", or the
> denied / unavailable / insecure text, amber icon). Turned on elsewhere (an opening, the
> panel reopened): the first fix keeps the view and follows only if the dot is in it. A drag
> on the map stops following (OpenLayers' `pointerdrag`; the listener must not return
> `false`, or handle drags break). `LocateLookup.openSelected` turns `'map'` on in the tap,
> before the request, and off again if the opening fails. The zoom bar is now under the
> button in one top-right column. 9 new tests (frontend: 660 passed).
- `MapPanel`: the position layer (dot and accuracy circle, grey when not usable), following
  (centre on each fix until the user pans; zoom ≥ 17 on the first fix, except after an
  opening, which fits the scope), and "Minu asukoht" (`aria-pressed`, `want('map', …)`,
  re-centres). Closing the panel turns `'map'` and `'measure'` off; reopening turns `'map'`
  back on if it was.
- After `openOnMap` succeeds, the position is turned on (`want('map', true)`), called from
  the "Ava …" tap so the screen lock can start (§4.3).
- **Tests (`MapPanel.svelte.spec.ts`):** "Minu asukoht" toggles the tracker's `'map'`
  reason; closing the panel turns it off; a fix draws the dot (check via the layer's
  features or a test hook as the note tests did).

## Frontend: measuring on foot

### T13: GPS and the track in `MapState` (§6.1, §7.2, §7.3) · *needs T6* · ✅ done
> `startTrack(point)` and `addTrackFix(point, { manual })` take a point, not a fix: the
> caller checks `usable`, and the times come from `MapState`'s clock (the one notes use).
> New getters `canStartTrack`, `canPinTrackPoint`, `trackFull`. "Alusta" on a line being
> drawn makes its points pinned track points (time 0, so the 10 s undo takes them one at a
> time); it is refused once that line has `MAX_LINE_POINTS`. **The pinned cap counts the
> first point and leaves room for an automatic end** (first + pinned + end ≤ 100), so the
> finished line always fits; with nothing drawn before, that is 98 manual points, not 100.
> A map click while recording is a manual point (`addLinePoint` passes it on). At
> `MAX_TRACK_POINTS` the track stays open (`recording`, still locked) and only automatic
> fixes are ignored. Undo can empty the track; recording goes on and the next fix starts it
> again. The track's points can't be dragged while recording. "Eemalda kõik" drops a track
> as it drops the line being drawn. 15 tests (frontend: 675 passed).
- `MapState`: `gpsMode`, `gpsTrack` (kept through `clear()` and scope switches, like
  `snapping`); `track: readonly TrackPoint[]`, `recording`, `paused`; `startTrack(fix)`,
  `addTrackFix(point, { manual })`, `pauseTrack()`, `resumeTrack()`; `undoLinePoint()` in a
  track drops the last 10 s (or the last point); `finishLine()` with a track simplifies
  (`simplifyTrack`, ≤ `MAX_LINE_POINTS`) and saves once; `cancelLine()` drops the track. The
  caps: `MAX_TRACK_POINTS` stops recording (with its message state), 100 pinned points
  refuse more manual points. `linePoints` while recording shows the track's points (so the
  panel draws it as the line being drawn).
- A tool switch and a scope switch drop the track (the lock of T16 keeps them from happening
  while recording; `MapState` stays safe on its own).
- **Tests (`state.spec.ts`):** the `state.spec.ts` items of spec §11 for the track (not the
  border question, not the lock).

### T14: The border question (§7.6) · *needs T13* · ✅ done
> **The panel passes a finder, not the candidates:** `MapState.setBorderFinder(point =>
> candidates)` (T15 sets it on mount, null on unmount), so "Lõpeta", Enter, a click on the
> last point and T16's "Lõpeta rada" need no extra argument. A GPS point is marked by the
> caller: `addLinePoint(p, { gps: true })`, `addAreaPoint(p, [], [], { gps: true })`;
> `startTrack` is always GPS; `addTrackFix(p, { gps })` is GPS unless a map click. `MapState`
> keeps which line points are GPS, so an end question comes only when the last one is (a
> dragged point counts as placed by hand). The pure `borderCandidates(point, outlines)` in
> `track.ts` (with `BorderCandidate`): one per polygon (nearest ring), distance in metres,
> the place on the outline, and its `on` / `outlines` over **all** outlines (a shared
> border). **"A corner nearby" is within `BORDER_CORNER_METERS` = 5 m of the GPS point**
> (a guess, like the other limits; clicks use 10 px). Also: an end question replaces an open
> start question (as "Jäta siia"); while an end question is open, new points, fixes and area
> corners are refused (`choosing` for the area) and undo only closes it (as "Tagasi");
> undoing the first point or a drag of it closes the start question; "Pane piirile" on an
> area's start that would make its sides cross returns `'sides'` and keeps the corner.
> `answerBorder` returns `true | AreaRefusal`. Escape with a question open is T15's (the
> panel's key order). 22 tests (frontend: 697 passed).
- `MapState`: `borderQuestion`, `chooseBorder(key)`, `answerBorder(onBorder)`, and the hooks
  where it is asked (§7.6's table): the first point of each tool, the end of a line (on
  "Lõpeta" / Enter / a straight line's second point), an area's corner near an outline its
  first corner is on. The panel passes the candidates (outlines within `BORDER_ASK_METERS`,
  nearest first, at most 3, with the point `snap()` would give on each). Only for GPS points
  and only with `snapping` on.
- Start: measuring goes on; the answer moves the first point; finishing first counts as "Jäta
  siia". End: finishing waits for the answer; "Tagasi" closes it. An area's end answer feeds
  `addAreaPoint` with the snapped point and its `on` (the side choice follows).
- Name the type `BorderCandidate` (`BorderOption` is taken).
- **Tests (`state.spec.ts`):** the "border question" items of spec §11.

### T15: `GpsControls` and the panel wiring (§6, §7.1, §7.2, §7.6) · *needs T12, T13, T14* · ✅ done
> `GpsControls` props: the tracker, `MapState`, `ontap(point)` (the panel's `tapAt`, the
> click path with `gps: true` and no snapping), `onanswer(result)` (an area's refusal for
> the box's line) and an injectable `now`. "GPS" also turns the dot on (`want('map')`, §8),
> both from the tap; the panel's effect keeps `'measure'` in step with the tool. "Lõpeta",
> "Võta tagasi" and "Katkesta" of a track are the panel's existing line buttons (a track is
> the line being drawn), not repeated. "Punktid" / "Rada" is hidden while recording (no
> switching mid-walk). "Lisa punkt siia" shows while the status is `on`; disabled (with the
> reason as title) for a fix that isn't usable, an open end question, a side being chosen,
> a full tool, or no room for another pinned point ("Rohkem käsitsi punkte joonele ei mahu.
> Lõpeta joon.", as the cap is 98 on a fresh track, T13). A tap on the last point of a line
> adds nothing (no double point; it doesn't finish the line as a click does), except a
> track's pinned point. The panel sets `MapState`'s border finder over `outlinesNear` (the
> shown outlines) and clears it on unmount. The question's markers are overlays: a pulsing
> ring (`motion-safe:animate-ping`) where "Pane piirile" would put the point, a small dot
> at the GPS point. Escape closes an open question before dropping the line. "Alusta" is
> not yet disabled while an answer streams (T16). 15 tests (frontend: 712 passed).
- `GpsControls.svelte` (new; props: the tracker, `MapState`, callbacks for a tap point and
  the candidates): the "GPS" toggle, the status lines of §6.2 (and the screen lock's grey
  line), "Punktid" | "Rada" in the multi-point line tool, the large "Lisa punkt siia",
  "Alusta" / "Peata" / "Jätka" / "Lõpeta" in a track, and the border question (list, choice,
  "Pane piirile", "Jäta siia", "Tagasi").
- `MapPanel`: renders it in the "Mõõtmine" box; `gps.want('measure', gpsMode && a measuring
  tool)`; "Lisa punkt siia" runs the same path as a click at the fix's point (but not
  silently snapped: the border question instead, T14); each usable fix while recording goes
  to `addTrackFix`; the pulsing ring on the point a question is about; the candidates found
  with the panel's outlines (`outlinesNear` in metres).
- **Tests:** `GpsControls.svelte.spec.ts` (spec §11); `MapPanel.svelte.spec.ts`: a tap with a
  fake fix adds a point at the fix; near an outline it asks, and "Pane piirile" puts it on
  the outline.

### T16: Locked while a track records (§7.4) · *needs T15* · ✅ done
> **The tool switch confirm lives in `MapState`**, so the end question can finish it:
> `chooseTool(tool)` / `chooseLineTool(tool)` only set `toolSwitch` while recording (the
> panel calls them); `finishTrackAndSwitch()` ("Lõpeta rada", disabled while the track has
> one point), `cancelTrackAndSwitch()` ("Katkesta rada"), `keepTrack()` ("Tagasi"). When
> "Lõpeta rada" opens the end question, the switch waits for its answer; "Tagasi" there
> keeps the track and the tool. **Escape no longer drops a recording track** (only
> "Katkesta" does: a stray key mustn't lose a walk); it closes the tool switch question
> first, and never the panel while locked. **No separate `beforeunload` listener:**
> SvelteKit runs `beforeNavigate` for a reload or closing the tab too (type `leave`), and
> cancelling it shows the browser's prompt. The text of every disabled control is
> `MSG_TRACK_LOCKED` (`state.svelte.ts`). `HistoryStore` and `AuthStore` take a
> `{ locked }` option (the root layout passes `() => chat.locked`); rename, delete and
> "Kustuta kõik" return false, logout returns. `openOnMap` returns `MSG_TRACK_LOCKED`.
> `ChatStore.busy` is public now; `MapPanel` takes `busy` and passes it to `GpsControls`
> ("Alusta": "Oota, kuni vastus on valmis."). The lock closes the drawer, or folds the
> column on `lg` (not remembered). "Uus vestlus" in the header stays visible, disabled.
> "Proovi uuesti" stays visible, disabled (`Message` and `MessageList` take `locked`). An
> open "Kus ma olen?" box closes when the lock starts. The `(chat)` layout's handlers
> check the lock too. New `ChatInput.svelte.spec.ts` and `ChatHeader.svelte.spec.ts`
> (nothing rendered them before). 21 tests (frontend: 733 passed).
- `ChatStore.locked` (reads `map.recording`).
- Layer 1: every control of §7.4's table disabled with its title; the sidebar closes when
  the lock starts; the chat input's placeholder.
- Layer 2: `send`, `retry`, `openOnMap`, `open`, `reset`, `MapState.close()`,
  `HistoryStore` rename / delete and the auth store's logout return without doing anything
  while locked.
- Layer 3: `beforeNavigate` in the root layout cancels while locked; `beforeunload` while
  locked (added and removed with the lock).
- The banner at the top of the map panel; the tool switch confirm in the box; "Alusta"
  disabled while an answer streams.
- **Tests:** the "Lock" item of spec §11 (`store.spec.ts`, `state.spec.ts`,
  `MapPanel.svelte.spec.ts`, `HistorySidebar.svelte.spec.ts`, and a `ChatInput` /
  `ChatHeader` check where they are rendered in tests).

## Finishing

### T17: HTTPS for the dev server (§10) · *needs T16* · ✅ done
> **The proxy also sends `X-Forwarded-Proto` (`xfwd: true`)**, which the spec didn't foresee:
> `check_origin` compares `Origin` with the backend's own scheme and `Host`, and the proxy
> talks plain HTTP to the backend, so over HTTPS every login and chat would get 403.
> Uvicorn (`fastapi dev`) trusts proxy headers from 127.0.0.1 by default, so it then sees
> `https`. Checked with a second HTTPS dev server on the LAN address (curl, no phone): the
> page loads, a login with the right origin reaches the backend (401 for a wrong password),
> a foreign origin still gets 403. **Not checked from a real phone** (login, chat, the map):
> that goes into the T18 checklist. The frontend README replaces the `sv` template.
- `vite.config.ts`: `@vitejs/plugin-basic-ssl` and `server.host` only with `DEV_HTTPS=1`.
  Check from a phone (or a second device) that login, chat and the map work over it
  (`check_origin`). The frontend README: the command and the certificate warning.
- **Tests:** the existing suites pass.

### T18: Docs and the full check (§11) · *needs all* · ✅ done (outdoor run left for the user)
> **Docs:** CLAUDE.md ("Map endpoints", "Map notes" under "Saved chats", a "GPS" paragraph
> in "Frontend state" with the lock, `MAX_NOTES` and `mapNoteContext` among the cross-app
> constants); the backend README (`units-near`, `open/…`, `open-map`, the HTTPS / proxy
> note for `check_origin`); `future-ideas.md` idea 1 marked done (only that part committed;
> the user's own change in idea 4 left uncommitted). Fixed on the way: CLAUDE.md and the
> backend README still said measurements version 2 / 1; `PUT` takes version 3 (spec 14).
> `data-notes.md` §1.3 checked, unchanged.
> **Full check:** backend 1014 passed, 25 skipped; with `TEST_DATABASE_URL` 1039 passed;
> ruff clean. Frontend: check and lint clean, 733 passed. `track.spec.ts`'s 5000-point
> zigzag takes ~4 s alone and can pass the 5 s limit under load (it failed once in T17);
> `simplifyTrack` runs only on "Lõpeta", and a real walk has a few hundred points, so it was
> left as is.
> **Desktop run** (Playwright Chromium with a faked location, anonymous, live cadastre):
> "Kus ma olen?" at Võiste found 84801:005:0090 inside and four units within 30 m with
> distances and the privacy line; "Ava kogu kinnistu" opened the property's 2 units with the
> dot and the note "Kaardil: kinnistu 19996850 (…)" and its source line. Murdjoon → GPS →
> Rada → Alusta: the banner, the start question at the corner, chat input and closing the
> panel disabled, the sidebar folded; a reload gave the browser's `beforeunload` prompt
> and, dismissed, kept recording. 70 m, pause, 35 m aside, resume, 35 m, "Lõpeta": 134 m in
> three segments (70 + 36 + 28), no zigzag over the pause; everything enabled again. A
> fake fix that isn't repeated turns the dot grey after 10 s (`MAX_FIX_AGE`); a phone keeps
> sending fixes. Not run on the desktop: the logged-in path (saved note, reopening).
>
> **Outdoor checklist for the user** (a phone, over `DEV_HTTPS=1` or the deployed app; log
> in for the saved-chat items):
> 1. The page opens over HTTPS; logging in and a chat question work (no "Päring tuli
>    võõralt lehelt."); the map loads.
> 2. "Kus ma olen?" inside a unit: the right unit; "Ava kogu kinnistu" opens it at once with
>    its units, stands and your dot; the chat shows the "Kaardil: …" line.
> 3. Ask "Mis puuliigid siin kasvavad?": the answer is about that property.
> 4. Near a boundary: both units listed, distances sensible.
> 5. Walk a ~100 m track along a road of known length (Murdjoon → GPS → Rada → Alusta);
>    compare the length.
> 6. Pause, walk aside, resume: one straight segment over the paused part, no zigzag.
> 7. While recording: the map can't be closed, the history can't be opened, the back button
>    and a reload are stopped (the browser asks); after "Lõpeta" all work again.
> 8. Walk an area with "Lisa punkt siia" taps and close it; walk a border area across a
>    stand and pick a side.
> 9. Start a track 5–10 m from a stand's edge: the question comes, "Pane piirile" moves the
>    first point onto the edge. At the end, "Jäta siia" keeps the GPS point. Next to a unit
>    corner, "Pane piirile" puts the point on the corner (**is 5 m the right corner
>    radius?**).
> 10. Add points by hand at two corners during a track: both are in the finished line.
> 11. **The screen stays on** (Android and iPhone; does `nosleep.js` work where the Wake
>     Lock API doesn't?). Lock it anyway for a minute, unlock: one straight segment.
> 12. Note the accuracy shown under trees: **is the 20 m limit for points too strict**
>     (points refused) or right? Is 50 m right for "Kus ma olen?"?
> 13. Reload the saved chat: the map note, the lines and areas are back.
> 14. Deny the location permission: the message shows and nothing breaks.
- Docs of spec §11: `docs/data-notes.md` (done in T1, check it), CLAUDE.md ("Map endpoints",
  "Saved chats" with map notes, "Frontend state" with `GpsTracker`, GPS mode, the lock,
  `openOnMap`), the backend README's endpoint list if it has one, the frontend README,
  `docs/future-ideas.md` idea 1 marked as done in spec 15 (with the remaining ideas of §11).
- The full check: both blocks of the README "Checks" section, with and without
  `TEST_DATABASE_URL` (the DB layer changed).
- The manual run of spec §11 needs a phone outdoors: write it up as a checklist in the task's
  note and leave it for the user; do the parts a desktop browser can fake (Chrome's sensors
  panel for the location) yourself.
