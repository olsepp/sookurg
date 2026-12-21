# Spec 15: Measuring on foot with GPS

> Fifteenth step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Idea 1 of
> [docs/future-ideas.md](../docs/future-ideas.md). Builds on the measuring tools,
> [spec 07](07-property-search.md) (properties), [spec 10](10-snapping-and-border-areas.md)
> (snapping, border areas), [spec 11](11-saved-measurements.md) (saving) and
> [spec 12](12-multi-point-lines.md) (multi-point lines).
> Goal: a forest owner standing in the forest with a phone finds the cadastral unit or
> property they are on, opens it on the map with its data, and measures it on foot: the app
> lays down the measuring points where the phone is, instead of where the user clicks.

## 1. Goal

A forest owner stands in their forest with a phone and opens Sookurg. Under the chat input
there is a "Kus ma olen?" button. The owner taps it and allows the location. After a few
seconds a small box says:

> **Oled katastriüksusel 21401:001:0123** (Surju metskond 4, kinnistu 5765750)
> [Ava kogu kinnistu] [Ava katastriüksus]
>
> Lähedal: 21401:001:0122 (38 m)

The owner taps "Ava kogu kinnistu". The map opens at once, without asking Sookurg: the
property's units and their stands, with a blue dot where the owner stands. The chat gets a
small line "Kaardil: kinnistu 5765750 (Surju metskond 4 · 3 katastriüksust)". If the owner
later asks "Mis puuliigid siin kasvavad?", Sookurg knows which property is meant.

The owner picks "Murdjoon" in the distance menu, then taps "GPS" in the "Mõõtmine" box, picks
"Rada" (track) and taps "Alusta", then walks along a ditch. The app adds a point every few
metres, the line grows behind the dot, and the box shows "Kokku: 214 m". At a fallen tree the
owner taps "Peata", climbs round it, and taps "Jätka". At the ditch's end, "Lõpeta". The line
is finished like a drawn one: "1 · 386 m", and it is saved with the chat.

Next the owner picks "Mõõda pindala" and walks the edge of a windthrow, tapping "Lisa punkt
siia" at each bend. Back at the start, "Sulge ala". The area shows "0,42 ha". For the planned
cutting edge across stand 14, the owner taps a point on the stand's edge, walks across the
stand tapping points, taps the last one on the far edge, and picks the side, as the border
area does today (spec 10).

## 2. Scope

### In
- **"Kus ma olen?"**: find the cadastral units at or near the phone's position (a new map
  endpoint), let the user pick the unit or its whole property, and **open it on the map
  directly, with no model call** (a new endpoint that runs the tools' map part, §5.3). A
  saved chat keeps the opened map as a **map note**, a new kind of chat entry (§5.4).
- **The position on the map:** a dot, the accuracy circle, following the position, and a
  "Minu asukoht" button, in any tool (§8).
- **GPS as a point source** for the existing measuring tools (straight line, multi-point line,
  area with border areas). It is a switch in the "Mõõtmine" box, not a new tool (§6).
- **Two ways to lay down points:**
  - **Tap** ("Lisa punkt siia"): one point where the phone is, in every measuring tool;
  - **Track** ("Rada"): points added automatically while walking, in the multi-point line
    tool only (§7).
- **Accuracy:** shown, and fixes that are too poor are not used (§4.2).
- **Pause and resume** a track.
- **Locked to the map while a track records:** no closing the map, no chat, no history, no
  navigation, until the track is finished or dropped (§7.4).
- **Keeping the screen on** while GPS is on: the Screen Wake Lock API, with `nosleep.js` as
  the fallback for browsers where it doesn't work (§4.3).
- **HTTPS for testing on a phone** in the dev server (§10).

### Out
- **Switching the unit automatically** when the user walks into a neighbouring unit. The user
  taps "Kus ma olen?" again (open question 6).
- **Tracking in the background** (screen off, another app in front). Browsers stop
  `watchPosition` then; the track just gets a straight segment over the gap (§7.5).
- **Track for the area tool.** An area is walked with taps (open question 1).
- **Smoothing** (e.g. a Kalman filter). Only thinning and simplifying (§7.3).
- **Storing that a line came from GPS**, the raw track, the accuracy of each point, or the
  user's position. The results are ordinary lines and areas (§9).
- **Notes at the phone's position** ("Lisa märge siia"): a small later step on top of this.
- **The model is never called** by the lookup or by opening, and never sees coordinates. It
  learns what was opened only from a map note, when the user next asks something (§5.4).
- **Opening from other places** (e.g. the search matches' "Ava kaardil"): the open endpoint
  could serve them later.
- **Offline use** (no network in the forest).
- **Optimizing the app for phones** (layout, touch targets, small screens): a separate spec.
  This spec only adds its own controls; they follow the existing panel's layout.
- **Hosting over HTTPS** in production: a deployment matter, not this spec.

## 3. Terms

| Term in code | Estonian (UI) | What it is |
| --- | --- | --- |
| fix | – | one position from the browser: point, accuracy in metres, time |
| location lookup | Kus ma olen? | find the units at or near the position and open one (§5) |
| nearby unit | Lähedal | a cadastral unit within `NEAR_METERS` of the position, not containing it |
| opening | Ava katastriüksus / Ava kogu kinnistu | putting a unit or property on the map without the model (§5.3) |
| map note, role `map` | Kaardil: … | a chat entry that records an opening and holds its map events (§5.4) |
| GPS mode | GPS | the measuring tool takes points from the position as well as from clicks |
| tap point | Lisa punkt siia | a point laid down at the current position on a tap |
| track | Rada | points laid down automatically while walking (multi-point line only) |
| pinned point | – | a point added by hand during a track; simplifying never removes it |
| border question | Pane piirile / Jäta siia | asking whether a GPS start or end point near a border goes onto it (§7.6) |
| accuracy | Täpsus | the fix's radius in metres, as the browser gives it (`coords.accuracy`) |

## 4. The position

### 4.1 Fixes (`lib/map/gps.svelte.ts`, new)
A runes class `GpsTracker`, owned by `ChatPanel` (as it owns `MapSplit`) and passed to the
chat input's location button and to `MapPanel`, so the position survives opening the map:

```ts
export type GpsStatus = 'off' | 'starting' | 'on' | 'denied' | 'unavailable' | 'insecure';

export interface Fix {
	point: LonLat;
	/** Metres, from `coords.accuracy`. */
	accuracy: number;
	/** Milliseconds, as `Date.now()`. */
	time: number;
}

export class GpsTracker {
	status: GpsStatus;
	/** The newest fix, or null before the first one and after `stop()`. */
	fix: Fix | null;
	/** Who wants the position: `'map'` (the dot), `'measure'` (GPS mode), `'lookup'`. */
	want(reason: GpsReason, on: boolean): void;
}
```

- The tracker watches while at least one reason wants it, and stops when none does. So the
  lookup, the map's dot and the measuring tools can turn it on and off without stepping on
  each other.
- Watching is `navigator.geolocation.watchPosition` with `enableHighAccuracy: true`,
  `maximumAge: 0`, `timeout: 20000`. The screen is kept on (§4.3) while `'map'` or
  `'measure'` wants the position (not for a lookup alone).
- Status: `insecure` when `!window.isSecureContext`; `unavailable` when there is no
  `navigator.geolocation` or the error is `POSITION_UNAVAILABLE` / `TIMEOUT` (a timeout keeps
  watching; the status goes back to `on` with the next fix); `denied` on `PERMISSION_DENIED`.
- The geolocation object, the wake lock and the clock are injectable (constructor argument)
  for tests, like `MapState`'s fetchers.
- It knows nothing about the measuring tools or the map. `MapPanel` passes its fixes on.

### 4.3 Keeping the screen on (`lib/map/wake.ts`, new)
Not every phone browser has the Screen Wake Lock API or lets it work (older Safari and
Firefox don't). So one small module with two ways:

```ts
export interface ScreenLock {
	/** Keep the screen on. Must be called from a user's tap the first time (the fallback needs it). */
	acquire(): Promise<boolean>;
	release(): void;
	/** 'native' | 'fallback' | 'none': which way holds it now. */
	readonly kind: 'native' | 'fallback' | 'none';
}
```

1. **Native first:** `navigator.wakeLock.request('screen')`. The lock is dropped by the
   browser when the page is hidden; on `visibilitychange` back to visible, request it again
   while still wanted.
2. **Fallback:** when `navigator.wakeLock` is missing or the request is refused, use the
   [`nosleep.js`](https://github.com/richtr/NoSleep.js) package (MIT, no dependencies): it
   plays a tiny muted looping video, which keeps the screen on in older Safari and Android
   browsers. It must be started from a tap, so `acquire()` is called directly in the tap
   handlers that turn the position on ("GPS", "Minu asukoht", "Ava …"), not later in an
   effect. Import it lazily (`await import('nosleep.js')`) so it isn't in the main bundle.
3. **None:** if both fail, `kind` is `'none'` and the box shows the grey line of §6.2
   ("Hoia ekraan sees, muidu GPS peatub.").

Release on `gps.want(...)` leaving no `'map'` / `'measure'` reason, on closing the map panel,
and on page unload. The module is injected into `GpsTracker` (tests use a fake).

### 4.2 A usable fix
In `lib/map/track.ts` (new, pure):

| Constant | Value | Meaning |
| --- | --- | --- |
| `MAX_ACCURACY` | 20 m | a worse fix lays down no measuring point (it is still shown) |
| `LOOKUP_ACCURACY` | 50 m | the lookup waits for a fix at least this good (§5.2) |
| `MAX_FIX_AGE` | 10 s | an older fix lays down no point (the phone lost the signal) |
| `TRACK_SPACING` | 5 m | a track point is added once the fix is this far from the last one |
| `MAX_TRACK_POINTS` | 5000 | raw track points kept while walking (≈ 25 km at 5 m) |

`usable(fix, now, maxAccuracy = MAX_ACCURACY): boolean`.

## 5. "Kus ma olen?"

### 5.1 Backend: `GET /api/map/units-near?lon=&lat=`
In `api/map.py`, using a new helper `units_near(lon, lat, deps)` in `tools/units.py`. No model
call, no tool: the model doesn't need it, as it never sees coordinates.

- **Validation:** `lon` and `lat` finite numbers inside Estonia's box (lon 21.5–28.5, lat
  57.3–59.9), else `422 "Asukoht ei ole Eestis."`. Only validated numbers, formatted by the
  code, go into the CQL filter (CQL injection, as in `validation.py`).
- **Query:** one `ky_kehtiv` request with `BBOX(<geometry field>, …, 'EPSG:4326')` of the
  point ± `NEAR_METERS` (50 m), converted to degrees at that latitude. Only the fields needed:
  `tunnus`, `l_aadress`, `ay_nimi`, `ov_nimi`, `kinnistu`, `pindala`, and the geometry.
- **First check the service** (T1 of the tasks): that `BBOX` works on `ky_kehtiv` and what the
  geometry field is called; document it in `docs/data-notes.md` §1.3 and save a fixture of a
  real spot with several units around it. The fake WFS already emulates `BBOX` for EELIS;
  extend it to `kataster`.
- **Distances:** for each unit, whether the point is inside its outline, else the shortest
  distance in metres from the point to the outline (`tools/geometry.py`, local metric
  projection, as the 5 m edge of spec 08 does). Units farther than `NEAR_METERS` are dropped.
- **Answer** (no geometry, small):

  ```json
  {
    "units": [
      { "cadastral_id": "21401:001:0123", "address": "Surju metskond 4",
        "place": "Piirumi küla, Häädemeeste vald", "property_id": "5765750",
        "area_ha": 634.88, "inside": true, "distance_m": 0 },
      { "cadastral_id": "21401:001:0122", "...": "...", "inside": false, "distance_m": 38 }
    ],
    "fetched_at": "…"
  }
  ```

  Inside first, then by distance; at most 5. An empty list when there is nothing within
  50 m (a lake, a road that isn't a unit).
- Uses the shared WFS client and cache (keyed by URL, so a coordinate rounded to 6 decimals,
  ≈ 0.1 m, rarely hits it; that's fine).
- Like the other map endpoints: no session needed, the same rate of errors
  (`502 "Katastriandmeid ei õnnestunud laadida."` when the WFS fails).
- **Privacy:** the position goes to our backend and, as a 100 m box, to the public cadastre
  service. It isn't logged or stored. Say so in the box's first-use line (§5.2).

### 5.2 Frontend
- **The button:** "Kus ma olen?" (a location icon with text on wide screens, icon only with
  `aria-label` on narrow ones) in the chat input's actions, next to `ShowMapButton`. Shown
  only when `navigator.geolocation` exists; disabled while an answer streams. In an insecure
  context it is disabled with the title "Asukoht vajab turvalist (HTTPS) ühendust."
- **On tap:** `gps.want('lookup', true)`. A small box (a popover above the input, `role=
  "dialog"`) says "Otsin asukohta… ±35 m" and updates. As soon as a fix is within
  `LOOKUP_ACCURACY`, or after 15 s with the best fix so far (if any, with an amber line
  "Asukoht on ebatäpne (±80 m)."), it calls `fetchUnitsNear(point)` (`lib/map/api.ts`) and
  then `gps.want('lookup', false)`. "Loobu" or Escape cancels.
- **The result** in the same box:
  - **Inside a unit:** "Oled katastriüksusel 21401:001:0123" with its address, and buttons
    "Ava kogu kinnistu" (first, the main button) when it has a `property_id`, and "Ava
    katastriüksus" (secondary; the main one when there is no property number).
  - **Nearby units** (also when inside one, under "Lähedal:"): each a row with its number,
    address and distance ("38 m"); tapping a row picks it, with the same two buttons.
  - **Nothing:** "50 m raadiuses ei ole ühtki katastriüksust."
  - Errors: denied, unavailable (texts of §6.2), and the backend's `detail`.
  - Once per browser (`localStorage`), a grey line: "Asukoht saadetakse kinnistute leidmiseks
    Maa- ja Ruumiametile; seda ei salvestata."
- **Opening:** "Ava katastriüksus" / "Ava kogu kinnistu" call
  `ChatStore.openOnMap({ kind: 'unit' | 'property', cadastralId })` (§5.5). The box shows a
  spinner on the button meanwhile and closes when the map opens; an error stays in the box.

### 5.3 Backend: opening without the model
Two endpoints run the map part of `get_cadastral_unit` / `get_property` directly, as the
other map endpoints run tools (spec 04), with no model call:

- `GET /api/map/open/unit/{cadastral_id}` → the events `get_cadastral_unit` would emit
  (`parcel`, scope `ky:<id>`).
- `GET /api/map/open/property/{cadastral_id}` → the events `get_property` would emit for the
  property containing that unit (`parcel` + `property`, scope `kinnistu:<number>`). A unit
  with no property number gives `404 "Katastriüksusel pole kinnistut."`.

Answer: `{ "events": [<map event payloads, exactly as the SSE `map` events>], "title": "…",
"citations": [ … ] }`. `title` is the map note's text (below). Factor the map-building out of
the two tools (`unit_map`, `load_property` + `property_map` in `units.py` already do most of
it) so the tool and the endpoint share it; the tools' results don't change. The cadastral
number is validated as in the tools; unknown → `404 "Katastriüksust ei leitud."`; WFS down →
502 as the other map endpoints. Nature protection and notifications are not in the answer:
the map loads them itself, as it does after a chat answer. No session needed; nothing
stored. Anonymous chats use these.

The map note's text: "Kaardil: katastriüksus 21401:001:0123 (Surju metskond 4)" or "Kaardil:
kinnistu 5765750 (Surju metskond 4 · 3 katastriüksust)", built from the same names
`mapTitle` uses.

### 5.4 Saved chats: the map note
A saved chat's map state comes only from stored messages (`final_map_events`), and saved
measurements are kept only for that state's scope (spec 11 §4.3). So an opening in a saved
chat is stored as a message too, but not one for the model:

- **`messages.role`** gets a third value, `map` (Alembic migration: the check constraint
  `role IN ('user', 'assistant', 'map')`). A map message has `content` = the note's text and
  `map_events` = the opened events; `stopped` false, `stands_scope` null.
- **`POST /api/conversations/open-map`** with `{ "conversation_id": uuid | null, "kind":
  "unit" | "property", "cadastral_id": "…" }`; needs a session and passes `check_origin`.
  It runs §5.3, then appends the map message (creating the conversation when
  `conversation_id` is null, titled with the note's text without "Kaardil: "). Answer:
  `{ "conversation": { "id", "title" }, "events", "citations" }`. `updated_at` moves, as
  after a turn. Another user's or a missing conversation → 404, as everywhere.
- **Repo:** `ConversationRepo.append_map_note(user_id, conversation_id | None, title, content,
  map_events) -> ConversationSummary`, in the Postgres repo and the fakes (contract tests for
  both).
- **`history/rules.py`:**
  - `final_map_events` / `final_scope` take map messages' events like an answer's, in order.
    So a later answer of another scope switches the map, and a map note after an answer
    switches it back.
  - `build_history` must stop pairing rows by position (`rows[0::2]`): it walks the rows,
    pairs each user message with the following assistant one, and turns map notes into
    context. The **last map note before the new message**, if it is newer than the last
    answer, is put in front of the new user message as one line: "(Kasutaja avas kaardil
    kinnistu 5765750, katastriüksus 21401:001:0123.)". Older notes are dropped; the model
    never sees coordinates. The frontend's `toHistory` mirrors it for anonymous chats.
  - `make_title` is unchanged; a chat whose first entry is a map note gets the note's title.
- **The chat shows a map note** as a small grey line with a map icon, not as a bubble:
  "Kaardil: kinnistu 5765750 (Surju metskond 4 · 3 katastriüksust)". Clicking it opens the
  map panel. It has no copy or retry buttons. `Message.role` in `lib/chat/types.ts` gets
  `'map'`.
- **Sources:** the citations are shown under the note as under an answer.

### 5.5 Frontend: `ChatStore.openOnMap`
- Disabled while an answer streams (the button is too).
- **Mode, as for a message:** logged in and the chat is saved or empty → `POST
  /api/conversations/open-map`; a new chat then `goto`s `/c/<id>` like the first
  `conversation` event does. Otherwise (anonymous) → the `GET` of §5.3, and the note is kept
  only in the page.
- It adds the map note to `messages`, then applies the events to `MapState` as a live answer's
  (`apply`): the scope switches, and when the map held lines, areas or notes of another scope,
  the empty set is saved (the rule of `send()`).
- Then: `map.show()` (the panel opens, it doesn't wait for "Näita kaarti"),
  `map.setStandsVisible(true)` so the stands load for the unit or property, and
  `gps.want('map', true)` so the dot shows (§8). The map fits the outlines, as after an
  answer; following starts with the next fix only if the dot is inside the fitted view (else
  "Minu asukoht" brings it there).
- On error, nothing changes; the box shows the `ApiError`'s Estonian `detail`.
- Reopening a saved chat replays the map note's events like an answer's.

## 6. GPS mode in the measuring tools

### 6.1 The switch
In the "Mõõtmine" box, while any measuring tool (`measure`, `path`, `area`) is on, under
"Haaku piiridele": a toggle button "GPS" (`aria-pressed`), with a location-arrow icon. Title:
"Võta punktid telefoni asukohast".

- Shown only when `navigator.geolocation` exists; in an insecure context disabled with the
  title of §5.2.
- `MapState.gpsMode: boolean` remembers it while the page is open, like `snapping`; it isn't
  stored. While `gpsMode` is on and a measuring tool is on, `MapPanel` calls
  `gps.want('measure', true)`; otherwise `false`.
- Map clicks keep adding points in GPS mode. A user may mix taps, clicks and a track.

### 6.2 The GPS lines in the box
Under the toggle, while GPS mode is on:

| Status | Text |
| --- | --- |
| `starting` | Otsin asukohta… |
| `on`, usable | Täpsus ±6 m |
| `on`, accuracy over 20 m | Täpsus ±35 m. Oota, kuni täpsus paraneb. (amber) |
| `on`, fix too old | Asukoht puudub. Oota… (amber) |
| `denied` | Asukoha luba puudub. Luba see brauseri seadetes. |
| `unavailable` | Asukohta ei õnnestu leida. |

When the screen can't be kept on (`ScreenLock.kind` is `'none'`, §4.3), a grey line: "Hoia ekraan sees, muidu
GPS peatub."

## 7. Laying down points

### 7.1 Tap ("Lisa punkt siia")
- A large button (at least 48 px high, full box width) under the GPS lines, in every
  measuring tool while GPS is `on`. Disabled while the fix isn't usable (§4.2).
- A tap does what a map click at the fix's point would do, through the same panel code path:
  `addLinePoint`, `addAreaPoint` with its `on` / `outlines`, the border area's side choice,
  finishing on the first corner of an area, the limits and their messages. So spec 10 and
  spec 12 apply unchanged. The one difference: a GPS point is **not snapped silently**; at
  the start and the end the user is asked instead (§7.6), and middle points stay where they
  were taken.
- Since GPS wanders, a tap rarely lands on the first corner; the area tool's close button
  ("Sulge ala") and the multi-point line's "Lõpeta" are the usual ways to finish.

### 7.2 Track ("Rada")
- Only in the multi-point line tool. A segmented control under the GPS lines: "Punktid" (tap,
  the default) | "Rada". It is `MapState.gpsTrack: boolean`, remembered like `gpsMode`.
- In "Rada", before recording, the buttons are **"Alusta"** and "Lisa punkt siia". "Alusta"
  starts the track at the current fix (or continues the line being drawn, if it has points).
  While recording: **"Lisa punkt siia"** (still the large button), **"Peata"** / **"Jätka"**
  and **"Lõpeta"**; "Võta tagasi" and "Katkesta" stay as in spec 12.
- While recording, each usable fix at least `TRACK_SPACING` from the last track point is added
  (`MapState.addTrackFix(point)`). Unusable fixes are skipped silently; the amber line of
  §6.2 tells why.
- **Manual points in a track:** "Lisa punkt siia" (and a map click) adds a point at once, also
  while paused (`MapState.addTrackFix(point, { manual: true })`). It is a **pinned** point:
  the track's thinning counts from it (the next automatic point comes `TRACK_SPACING` after
  it), and simplifying never removes it (§7.3). Use it at a corner, a ditch crossing or a
  border stone, so that spot is exactly in the line. Pinned points count against
  `MAX_LINE_POINTS`; at 100 the button is disabled with "Kõige rohkem 100 käsitsi punkti."
- "Peata": automatic fixes are ignored. "Jätka": the next usable fix is added, joined by a
  straight segment.
- "Võta tagasi" during a track drops the track points of the last 10 s (or the last one, if
  none); open question 4.
- At `MAX_TRACK_POINTS` recording stops by itself, and the box says "Rada on liiga pikk.
  Lõpeta joon."

### 7.3 Finishing a track
`finishLine()` with a track:
1. Ask about the end point's border (§7.6); the line isn't finished until that is answered.
2. Simplify the track with Douglas–Peucker in metres (`simplify(points, tolerance)` in
   `track.ts`), starting at 1 m and doubling the tolerance until it has at most
   `MAX_LINE_POINTS` (100) points. The first, the last and every pinned point are always
   kept: the track is simplified piece by piece between them.
3. `makeLine` as usual. The line goes to `measurements` and is saved (spec 11 §6.1).

While recording, `MapState` keeps the raw track (`trackPoints`: each a point and `pinned`)
next to `linePoints`, and the
total shown is the raw track's length; the finished line's may be a little shorter
(simplifying cuts out GPS zigzags). That's accepted; the finished one is the measurement. The
saved shape doesn't change.

### 7.4 Locked while a track records
On a phone the map fills the screen, and anything that switches the map would lose the walk.
So from "Alusta" until the track is finished ("Lõpeta") or dropped ("Katkesta"), paused
included, the app is **locked to the map**. On every screen size, so it behaves the same
everywhere.

- **`MapState.recording`** is true over that whole time; `ChatStore.locked` reads it. Every
  item below checks `locked`.
- **Three layers**, so one missed spot doesn't lose a walk:
  1. **Controls disabled** (`disabled`, or `aria-disabled` + no `href` for links), each with
     the title "Rada salvestub. Lõpeta rada enne." unless said otherwise:

     | Where | Control |
     | --- | --- |
     | map panel | ✕ (close); Escape doesn't close it either |
     | chat header | sidebar toggle, "Uus vestlus", "Logi sisse" |
     | history sidebar | closes if open; every chat link, rename, delete, "Kustuta kõik", "Logi välja", search box |
     | chat input | the text box (placeholder "Rada salvestub. Lõpeta rada, et küsida."), "Saada", "Kus ma olen?", "Näita kaarti" |
     | messages | the retry button of a failed answer, a map note's click (§5.4) |
     | empty chat | the example questions |

     Stand-name links in answers stay active: they only highlight a stand in the current
     scope (spec 06) and never switch the map; one of another scope is already inert.
     "Peata vastamine" can't occur, as no answer streams while recording (below).
  2. **The stores refuse:** while `locked`, `ChatStore.send`, `retry`, `openOnMap`, `open`,
     `reset` (new chat), `MapState.close()` and `HistoryStore`'s rename / delete do nothing
     and return (as they do for other refusals). The auth store's logout too. So a control
     missed in layer 1, a keyboard shortcut or a test can't switch the map.
  3. **Navigation stopped:** `beforeNavigate` in the root layout cancels any navigation away
     from the current chat (`/login`, `/register`, another `/c/[id]`, `/`, the browser's back
     button) while `locked`; a `beforeunload` prompt guards a reload or closing the tab (the
     browser's own text).
- **Still allowed:** everything on the map: panning, zooming, layers, "Minu asukoht", the
  measuring box, the other tools (a tool switch asks first, below), dragging finished
  measurements' points.
- **A tool switch** would drop the track (spec 12). While `recording`, picking another tool
  shows a confirm in the box instead: "Rada on pooleli. Lõpeta see enne?" [Lõpeta rada]
  [Katkesta rada] [Tagasi]. "Lõpeta rada" finishes it (with the end question of §7.6), then
  switches.
- **A banner** at the top of the map panel while locked, so it is clear why: "● Rada salvestub
  · 214 m" (red dot, pulsing; static with `prefers-reduced-motion`), and "Peatatud" while
  paused.
- **An answer already streaming:** "Alusta" is disabled with "Oota, kuni vastus on valmis.",
  so no answer can switch the map once recording has started.
- Tap-mode measurements don't lock anything: they are a few points, and losing them works as
  today (spec 12).

### 7.5 Gaps
When the screen turns off or the browser is in the background, fixes stop. When they come
back, the next usable fix is added as usual, so the gap becomes one straight segment. No
message. (The wake lock exists to make this rare.)

### 7.6 Start and end on a border
A GPS point a few metres from a border is usually meant to be on it, but GPS can't tell. So
at the **start** and the **end** of a measurement the app asks.

**When it asks.** With "Haaku piiridele" on, when a GPS point (a tap or a track's start or
end) is within `BORDER_ASK_METERS` (15 m, in `track.ts`) of a visible outline: a unit's
outline, the property's boundary, or a stand's outline while stands are shown (the same
outlines clicks snap to, spec 10). It asks for:

| Tool | Start | End |
| --- | --- | --- |
| straight line | the first point | the second point |
| multi-point line, taps | the first point | on "Lõpeta" (or Enter): the last point |
| multi-point line, track | on "Alusta": the first point | on "Lõpeta": the last point |
| area | the first corner | a corner near an outline the first corner is on (it would end a border area, spec 10) |

Middle points are never asked about and never snapped. An area closed on its first corner
has no end question.

**The question** shows in the "Mõõtmine" box, above the GPS buttons (not a modal; the map
stays usable), and the point it is about is drawn with a pulsing ring:

> **Algpunkt on piirist 7 m kaugusel.** (or "Lõpp-punkt …")
> ○ Eraldis 14 · 7 m
> ○ Katastriüksus 21401:001:0123 · 11 m
> [Pane piirile] [Jäta siia]

- The outlines within `BORDER_ASK_METERS`, nearest first, at most 3; the nearest is chosen.
  Names as in the snapping tooltips: "Eraldis 14", "Katastriüksus …", "Kinnistu piir".
- **"Pane piirile"** moves the point onto that outline, at its nearest place, with `snap()`
  as for clicks (so a corner nearby wins), and keeps the outline as the point's `on` (so a
  border area can follow it). **"Jäta siia"** keeps the GPS point.
- **Start:** measuring goes on while the question is open (a track keeps recording); the
  answer only changes the first point. If the line is finished first, the start question
  counts as "Jäta siia".
- **End:** the line or area isn't finished until it is answered. The box also has "Tagasi"
  (keep walking: the question closes, nothing is finished).
- The point shown on the map moves when the outline in the list changes, so the user sees
  where "Pane piirile" would put it.
- Map clicks in GPS mode snap as today and are never asked about.
- `MapState`: `borderQuestion: { at: 'start' | 'end'; candidates: BorderCandidate[];
  chosen } | null`, `chooseBorder(key)`, `answerBorder(onBorder: boolean)`. (A new name:
  `BorderOption` already means an area's border choice.) The panel finds the outlines (only it has the
  features) and passes them in, as for `addAreaPoint`.

## 8. The position on the map

- **"Minu asukoht"**: a round button (crosshair icon) at the map's right edge, above the zoom
  buttons, shown when `navigator.geolocation` exists. It toggles `gps.want('map', …)`
  (`aria-pressed`). When on and the map isn't following, a tap centres the map and turns
  following back on. It is turned on by the lookup (§5.2) and by GPS mode.
- A vector layer above the measurements, below the notes: a blue dot (`#2563eb`, white
  outline, 8 px) at the fix and a circle of the accuracy's radius on the ground (blue, 15 %
  fill). A fix that isn't usable is drawn grey.
- **Following:** the map centres on each new fix (no zoom change) until the user pans the
  map. On the first fix after turning it on, the map zooms in to at least zoom 17 (but not
  after a lookup, which fits the scope instead, §5.2).
- The dot is not a point handle: it can't be dragged or clicked.
- Closing the map panel turns `'map'` and `'measure'` off; with no other reason, GPS stops.
  Reopening the panel turns `'map'` on again if it was on.

## 9. Saving

- **Openings** in a saved chat are stored as map notes (§5.4); that is the one schema change
  (the `role` constraint). The position is never stored, in the note or anywhere else.
- **Measurements:** no change. GPS points become ordinary lines and areas, saved as version 3
  (spec 14 §7), with the same scope rule; since a map note sets the chat's final scope, they
  are kept for an opened unit or property as for one Sookurg showed.
- The raw track, the accuracy and `gpsMode` are never stored. A track being recorded is the
  line being drawn: like today, it isn't saved, and a scope switch or a tool switch drops it
  (open question 2).
- **List and search** of conversations: a map note's text is searchable like a message's.

## 10. Code

```
backend/app/
  tools/units.py          # units_near(lon, lat, deps): BBOX query, inside / distance;
                          # the unit's and the property's map events, shared with the tools
  tools/geometry.py       # point-to-outline distance in metres, if not there yet
  api/map.py              # GET /api/map/units-near, GET /api/map/open/{unit,property}/{id}
  api/conversations.py    # POST /api/conversations/open-map
  db/models.py, db/repo.py  # role 'map', append_map_note
  history/rules.py        # map notes in final_map_events, final_scope, build_history
alembic/versions/         # the role check constraint
backend/tests/
  fixtures/kataster/      # a BBOX answer around a real spot
  conftest.py             # the fake WFS emulates BBOX for kataster too
  fakes.py                # append_map_note in the fake repo
frontend/src/lib/
  map/
    gps.svelte.ts         # GpsTracker: reasons, watchPosition, status, fix (new)
    wake.ts               # ScreenLock: Wake Lock API, nosleep.js fallback (new)
    track.ts              # usable, thinning, simplify (Douglas–Peucker in metres),
                          # the constants of §4.2 (new)
    api.ts                # fetchUnitsNear, fetchOpenMap
    state.svelte.ts       # gpsMode, gpsTrack, trackPoints, recording, startTrack,
                          # addTrackFix, pauseTrack, resumeTrack; finishLine with a track
  chat/store.svelte.ts    # openOnMap, map notes in messages and toHistory
  chat/types.ts           # role 'map'
  history/api.ts          # openMapInConversation (the POST)
  components/
    Message.svelte        # the map note line
    ChatPanel.svelte      # owns GpsTracker
    LocateButton.svelte   # "Kus ma olen?" and its result box (new)
    GpsControls.svelte    # the GPS part of the "Mõõtmine" box (new)
    MapPanel.svelte       # the position layer, following, "Minu asukoht", tap = the click
                          # path
frontend/vite.config.ts   # optional HTTPS for the dev server
```

`MapPanel.svelte` is close to 3000 lines, so the GPS part of the box is its own component
(`GpsControls.svelte`, taking the tracker and `MapState` as props) and can be tested alone.
`LocateButton` takes the tracker, `ChatStore` and the fetcher as props, as `HistorySidebar`
takes its stores.

**Testing on a phone:** geolocation needs a secure context, and `localhost` on the phone is
the phone. Add `@vitejs/plugin-basic-ssl` to the dev server, on only with `DEV_HTTPS=1`, and
`server.host` then, so `https://<computer's LAN address>:5173` works on a phone in the same
network (accepting the self-signed certificate once). Check that `check_origin` still accepts
the requests (the proxy keeps `Host`, so `Origin` and `Host` agree), and note the command in
the frontend README.

## 11. Tests and docs

- **Backend (`test_map_api.py` or a new `test_units_near.py`):** a point inside a unit (inside
  first, distance 0), a point near two units (sorted by distance), nothing within 50 m (empty
  list), the 5-unit cap, a point outside Estonia and a non-number (422), the WFS down (502).
  The CQL filter holds only formatted numbers.
- **Backend, opening:** the `open/unit` and `open/property` events equal what the tools emit
  for the same unit (one shared fixture); no property number → 404; unknown unit → 404; a bad
  number → 422. `POST /api/conversations/open-map`: creates a chat when `conversation_id` is
  null, appends to an existing one, 401 without a session, 403 with a foreign `Origin`, 404
  for another user's chat; `GET` of the chat returns the note with its events.
- **Backend, rules:** `final_map_events` / `final_scope` with a note after an answer, an
  answer after a note, and only notes; measurements kept for a note's scope; `build_history`
  with notes between pairs (pairing still right), the newest note put in front of the new
  message, an older one dropped. The migration upgrades and downgrades (Postgres run).
- **Repo contract:** `append_map_note` (new and existing chat, another user's → not found),
  against the fakes and Postgres.
- **`track.spec.ts`:** `usable` at the accuracy and age limits; thinning keeps a fix at 5 m
  and skips one at 4 m; `simplify` keeps the ends, drops points of a straight line, keeps a
  corner, and the doubling loop reaches `MAX_LINE_POINTS` for a 5000-point zigzag; pinned
  points survive any tolerance.
- **`gps.svelte.spec.ts`** (node, a fake geolocation): reasons (watches while any wants it,
  stops when none does); status for insecure, missing API, denied, unavailable, timeout then a
  fix; the screen lock only for `'map'` / `'measure'`.
- **`wake.spec.ts`** (a fake `navigator.wakeLock` and a fake NoSleep): native when it
  works; the fallback when the API is missing or refuses; `none` when both fail; asked for
  again when the page becomes visible; `release()` releases whichever holds it.
- **`api.spec.ts`:** `fetchUnitsNear` builds the URL and reads the answer; an `ApiError` with
  the backend's `detail`.
- **`store.spec.ts`:** `openOnMap` anonymous (the `GET`, the note only in the page) and saved
  (the `POST`, a new chat goes to `/c/<id>`); the map opens with the stands on; a scope switch
  with measurements saves the empty set; an error changes nothing; `toHistory` puts the newest
  note in front of the next message, as `build_history` does.
- **`Message.svelte.spec.ts`:** a map note renders as the grey line, and a click opens the map.
- **`state.spec.ts`:** a track adds spaced fixes only while recording; pause and resume;
  `finishLine` simplifies to ≤ 100 points and saves once; the track cap; a tool switch and a
  scope switch drop the track; `gpsMode` and `gpsTrack` survive `clear()`; a manual point
  during a track is pinned and restarts the spacing, also while paused; the 100-pinned cap.
- **`state.spec.ts`, border question:** asked for a start within 15 m and not at 16 m, not
  with snapping off, never for a middle point or a map click; "Pane piirile" moves the point
  onto the chosen outline (a corner when near), "Jäta siia" keeps it; the end question
  blocks finishing until answered, "Tagasi" finishes nothing; an open start question counts
  as "Jäta siia" when the line is finished; an area's end question leads to the side choice.
- **`LocateButton.svelte.spec.ts`:** waits for a fix within 50 m; the 15 s fallback with the
  amber line; inside / nearby / nothing; "Ava katastriüksus" and "Ava kogu kinnistu" call
  `openOnMap` with the right kind; no property button without `property_id`; Escape cancels
  and stops the lookup.
- **`GpsControls.svelte.spec.ts`:** the status texts of §6.2; "Lisa punkt siia" disabled for
  a poor fix; "Punktid" / "Rada" only in the multi-point line tool; "Alusta" → "Peata" →
  "Jätka", with "Lisa punkt siia" shown throughout; the border question's list, choice and
  buttons.
- **Lock (`store.spec.ts`, `MapPanel.svelte.spec.ts`, `HistorySidebar.svelte.spec.ts`):**
  while recording or paused, the panel can't close (button and Escape), the chat input and
  "Kus ma olen?" are disabled, the sidebar's toggle and items are disabled, a tool switch asks
  first; every control in the table of §7.4 is disabled; all come back after "Lõpeta" and
  after "Katkesta"; "Alusta" is disabled while an answer streams. Each store method of §7.4
  layer 2 does nothing while locked (`store.spec.ts`, `state.spec.ts`). `beforeNavigate` and
  `beforeunload` are checked in the manual run.
- **`MapPanel.svelte.spec.ts`:** a tap with a fake fix adds a point at the fix (snapped onto a
  nearby outline); "Minu asukoht" toggles the position; closing the panel stops the tracker.
- **Docs:** `docs/data-notes.md` §1.3 (`BBOX` on `ky_kehtiv`); CLAUDE.md "Map endpoints"
  (`units-near`, `open/…`), "Saved chats" (map notes: role `map`, in the final map state, the
  context line in the history) and "Frontend state" (`GpsTracker` owned by `ChatPanel`, GPS
  mode, `openOnMap`); the
  backend README's endpoint list if it has one; the frontend README (`DEV_HTTPS=1`);
  `future-ideas.md` idea 1 marked as done in this spec, with background tracking, automatic
  unit switching, notes at the position and areas by track still ideas.
- **Manual run, on a real phone outdoors** (it can't be faked well):
  - "Kus ma olen?" in a unit: the right unit is found; open the property; the map opens at
    once with its units, stands and the dot where you stand, and the chat shows the map note;
  - ask "Mis puuliigid siin kasvavad?": Sookurg answers about that property;
  - the same near a boundary: both units are listed with sensible distances;
  - walk a ~100 m track along a road whose length you know; compare;
  - pause, walk aside, resume: no zigzag over the paused part;
  - while recording: the map can't be closed, the history can't be opened, the back button
    and a reload are stopped; after "Lõpeta" all work again;
  - walk an area with taps and close it; walk a border area across a stand and pick a side;
  - start a track 5–10 m from a stand's edge: the question comes, "Pane piirile" moves the
    first point onto the edge; at the end, "Jäta siia" keeps the GPS point; next to a unit
    corner, "Pane piirile" puts the point on the corner;
  - add points by hand during a track at two corners: both are still in the finished line;
  - the screen stays on, on Android and on an iPhone; lock it anyway for a minute, unlock:
    one straight segment;
  - reload the saved chat: the lines and areas are back;
  - deny the location: the message shows and nothing breaks.

## 12. Open questions

Each has a default the implementation follows.

1. **Track for areas:** no (default). Walking round a patch with taps gives fewer, cleaner
   corners, and an area's sides mustn't cross (spec 10), which a GPS track often would.
2. **A track and a map switch:** can't happen (decided 2026-12-19): while a track records,
   the app is locked to the map (§7.4).
3. **`MAX_ACCURACY` of 20 m and `LOOKUP_ACCURACY` of 50 m:** guesses. Under spruce 15–25 m is
   common. Tune after the first walks.
4. **"Võta tagasi" during a track:** drops the last 10 s (decided 2026-12-19). Dropping a
   single 5 m point would hardly be visible.
5. **Opening without the model** (decided 2026-12-19): the map opens at once, and a saved
   chat keeps it as a map note. The model sees only a one-line context of the newest note,
   when the user next asks something (default). Leaving it out would make "siin" (here)
   questions fail.
6. **Walking into another unit:** nothing happens (decided 2026-12-19); the dot just leaves
   the outlines. "Kus ma olen?" opens the other unit.
7. **Unit or property first:** "Ava kogu kinnistu" first (decided 2026-12-19): an owner
   usually means the whole property.
8. **`BORDER_ASK_METERS` of 15 m:** a guess, like the accuracy limits. Asking from farther
   away (e.g. the fix's accuracy when it is worse) would catch more, but also ask about
   borders the user didn't mean.
