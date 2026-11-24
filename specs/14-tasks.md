# Spec 14 tasks

> Work breakdown of [14-map-notes.md](14-map-notes.md). Each task is small enough to do, test
> and commit on its own. "§" refers to sections of the spec. Order follows the dependencies:
> the backend (T1) and the pure model (T2, T3), then `MapState` (T4), then the panel (T5–T7).
> Each task's tests must pass before it counts as done. The full check list runs in T8.

## How to work

- Read `CLAUDE.md` and spec 14 first, and spec 11 §4 and §6 (how measurements are saved).
  Frontend: `lib/map/measure.ts` (`Sketch`, `PointHandle`, `movePoint`), `lib/map/saved.ts`,
  `lib/map/state.svelte.ts` (the measuring part: `setTool`, `startDrag` / `endDrag`,
  `#dropMeasurements`, `savedMeasurements`, `restoreMeasurements`, the save callback),
  `lib/chat/store.svelte.ts` (the scope switch check in `send()`, `MSG_MEASUREMENTS_NOT_SAVED`),
  `components/MapPanel.svelte` (`TOOLS`, `chooseTool`, `cursorAt`, the `PointerInteraction`,
  `singleclick`, `handleAt`, the popups and `popupOverlay`, `onkeydown`, the "Mõõtmine" box).
  Backend: `app/history/measurements.py`, `tests/test_measurements.py`,
  `tests/test_conversations_api.py`.
- Work on `main`, no feature branch. One commit per task (or a few small tasks together), the
  message naming them, e.g. "Notes in the saved measurements (spec 14 T1)". Don't push. After
  each task, mark it done in this file with a short note (as `12-tasks.md` does) and commit
  that too.
- Before committing:
  - backend tasks: `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .`
    (from `backend/`). The DB layer doesn't change, so `TEST_DATABASE_URL` isn't needed.
  - frontend tasks: `npm run check`, `npm run lint`, `npm test` (from `frontend/`). Use the
    Svelte MCP (`svelte-autofixer`) on Svelte files. If the MCP isn't loaded in the session,
    run it through its CLI: `npx @sveltejs/mcp svelte-autofixer <file>`.
- The open questions (spec §10) have defaults. Follow them; don't stop for them.
- Stop and ask Oliver only if something in the spec can't work as written. One example: the
  dim layer can't cover the tool bar without breaking how the panel's controls are stacked
  (§6.3).

## Decisions (agreed with Oliver, 2026-11-24)

- **A tool, not right-click:** a "Lisa märge" button. One click places one note, then the tool
  goes back to "Vali".
- **Stored in the saved measurements object** (version 3), with the same scope rule: a scope
  switch drops the notes.
- **No list:** a note is a marker at its own point. It stores no stand or cadastral unit.
  Clicking the marker opens the note.
- **Viewing** in a small popup at the marker: the text and date with "Muuda" and "Kustuta".
- **Writing and editing** in a box in the middle of the map, with the map dimmed behind it,
  not in the popup. An empty note is dropped.
- **Moving:** drag the marker, in any tool.
- **Limits:** 500 characters, 50 notes.
- **Sookurg doesn't see the notes** for now.

---

## Backend

### T1: Saved shape version 3 with notes (§7.2) · *needs nothing* · ✅ done
> Strict mode takes an ISO string from JSON and refuses one without a time zone, a date
> alone, a number and "eile". `stored()` writes UTC as `…T09:12:03.512000Z` (microseconds,
> `Z`) and keeps other offsets (`+02:00`). A version 3 object without `notes` is refused, as
> are versions 2 and 4. 32 new validation cases and 9 new API cases (backend: 918 passed,
> 18 Postgres skipped).
- `history/measurements.py`:
  - `Note`: `point: Pair`; `text`: 1 to `MAX_NOTE_CHARS`, refused when only whitespace (a
    validator); `created: AwareDatetime`; `edited: AwareDatetime | None`. Check that strict
    mode takes an ISO string from JSON (`model_validate_json`) and refuses one without a time
    zone;
  - `Measurements`: `version: Literal[3]`, `notes` (at most `MAX_NOTES`); `empty` also needs
    no notes;
  - `stored()` gives the dates as ISO strings (`mode="json"` already does). The stored
    string may differ from the one sent (e.g. `Z` → `+00:00`). That's fine: the frontend
    reads both (T3);
  - `MAX_NOTES = 50`, `MAX_NOTE_CHARS = 500`, in the "mirror the frontend" comment;
  - update the module docstring (version 3, versions 1 and 2 still returned by `GET`).
- **Tests:**
  - `test_measurements.py`: move the valid objects to version 3. Versions 1 and 2 are
    refused. A note of 500 characters is valid; 501, an empty one and one of only spaces
    and line breaks are refused. 50 notes are valid, 51 refused. A non-finite point, a date
    without a time zone, a date that isn't a date, an extra key are refused. `edited: null`
    is valid. Only notes (no lines, no areas) is not `empty`;
  - `test_conversations_api.py`: the `PUT` bodies are version 3; a version 2 body is 422;
    a body with only notes is stored and returned by `GET`; all three lists empty → `null`;
  - a version 2 object already stored is still returned by `GET` unchanged (seed it with the
    fake DB).

## Frontend

### T2: The note model (§4) · *needs nothing* · ✅ done
> Committed together with T3. `noteDate` uses `Intl.DateTimeFormat('et-EE')` with 2-digit day
> and month, which gives "24.11.2026" in Node and Chromium. `MapState`'s sketch and its
> `savedMeasurements()` pass no notes until T4. 6 tests in `notes.spec.ts`, 1 in
> `measure.spec.ts`.
- `lib/map/notes.ts` (new):
  - `MapNote` (§4.1), `MAX_NOTES = 50`, `MAX_NOTE_CHARS = 500`, each with a comment naming
    its backend mirror;
  - `noteText(raw: string): string | null`: trimmed, or null when blank or over
    `MAX_NOTE_CHARS`;
  - `noteDate(note): string`: "24.11.2026" or "24.11.2026 · muudetud 25.11.2026", in the
    browser's time zone (`Intl.DateTimeFormat('et-EE', …)`, or built by hand if that gives
    a different form).
- `lib/map/measure.ts`:
  - `Sketch` gets `notes: readonly MapNote[]` (type-only import, so no import cycle at run
    time);
  - `PointHandle` gets `{ kind: 'note'; id: number }`;
  - `movePoint` for `note`: the note's `point` moved, `edited` unchanged, always valid; a
    missing id gives null.
- Make the rest compile with as little change as possible: `MapState` passes `notes: []` in
  its sketch for now (the real list is T4). Nothing visible changes.
- **Tests:**
  - `notes.spec.ts` (new): `noteText` trims, gives null for blank and for 501 characters,
    keeps inner line breaks; `noteDate` with and without `edited` (fix the time zone in the
    test, or use noon UTC dates);
  - `measure.spec.ts`: `movePoint` for a note, and for a missing note id.

### T3: `saved.ts` version 3 (§7.1) · *needs T2* · ✅ done
> `fromSaved` gives a note's dates as `toISOString()` (UTC, `…T09:12:03.512Z`), whatever form
> the server sent (`…512000Z`, `+00:00`, `+02:00`). Notes in a version 2 object are ignored.
> 22 new `saved.spec.ts` cases; `state.spec.ts` checks version 3 and uses 4 as the unknown
> version. Frontend: 519 tests passed (444 node, 75 browser).
- `SAVED_VERSION = 3`; `SavedNote = { point, text, created, edited }`; `SavedMeasurements`
  gets `notes`.
- `toSaved(scope, measurements, areas, notes)`: notes without their `id`s.
- `fromSaved` reads versions 1, 2 and 3 (1 and 2: no notes, `notes: []` in the result). A
  version 3 note is kept when its point is a finite `[lon, lat]`, `noteText(text)` equals
  the stored text (not blank, not too long; a stored text with spaces at its ends is
  trimmed, not dropped), `created` is a string that `Date.parse` reads and `edited` is null
  or such a string. Otherwise it is dropped and the rest kept. At most `MAX_NOTES`, the
  oldest. New `id`s from `nextId`. A version 3 object without a `notes` array gives null,
  like one without `lines`.
- **Tests (`saved.spec.ts`):**
  - a round trip with two notes (one with a line break and `edited`, one with `edited: null`);
  - a date in the backend's form (`+00:00`) is read;
  - versions 1 and 2 restore their lines and areas and no notes;
  - each kind of bad note is dropped alone; 51 notes → 50, the oldest;
  - version 4 gives null;
  - move the existing tests to version 3, including the objects in `lib/chat/store.spec.ts`
    and `lib/history/api.spec.ts` that stand for what the frontend sends. Objects that stand
    for what the server returns may stay version 1 or 2 (spec 12 T3 did the same).

### T4: Notes in `MapState` and `ChatStore` (§5.2, §6.4, §6.5, §7.3) · *needs T3* · ✅ done
> `now` is the constructor's fifth argument (no options object exists yet; no call had to
> change). `#dropMeasurements` is split: `#dropLinesAndAreas` for "Eemalda kõik", which keeps
> the notes and the draft. `editNote` returns true for an unchanged text (nothing happens);
> `saveDraftNote` without a draft returns false. `MapPanel`'s `ToolButton` type gets `'note'`
> so it compiles; the button is T5. The default clock's `new Date()` has an eslint-disable for
> `prefer-svelte-reactivity` (read once, never kept). 15 new `state.spec.ts` tests, 3 new
> `store.spec.ts` tests (frontend: 537 passed, 462 node, 75 browser).
- `MapState`:
  - `MapTool` gets `'note'`;
  - `notes = $state<readonly MapNote[]>([])` and `draftNote = $state<LonLat | null>(null)`;
  - a constructor option `now: () => Date` (default `() => new Date()`). The constructor has
    positional arguments today; add it in the way that touches the fewest calls (e.g. a fifth
    argument, or an options object if one exists by then);
  - `canAddNote` (fewer than `MAX_NOTES`); `placeNote(point)`: sets the draft and the tool to
    `select`, nothing when full. A draft already there is replaced (the panel can't place a
    second one while the note box is open, T7);
  - `saveDraftNote(text): boolean`: with `noteText(text)` not null, adds the note (`created`
    from `now`, `edited: null`), clears the draft, calls the callback, returns true; else
    false and the draft stays;
  - `cancelDraftNote()`; `editNote(id, text): boolean` (same text check, sets `edited`, calls
    the callback only when the text changed); `removeNote(id)` (calls the callback);
  - drag: `startDrag` takes a `note` handle; `endDrag` takes `notes` from the moved sketch
    and calls the callback for `note`; `#measured()` includes the notes;
  - `#dropMeasurements` drops `notes` and `draftNote`. `clearMeasurements` ("Eemalda kõik")
    keeps the notes: split it so it drops lines and areas only, and its "had anything"
    check looks at lines and areas only;
  - `setTool` away from `note` changes nothing about the draft (the draft lives in `select`);
  - `savedMeasurements()` passes the notes; `restoreMeasurements` sets them too.
- `ChatStore`:
  - the scope switch check in `send()`: lines, areas **or notes**;
  - `MSG_MEASUREMENTS_NOT_SAVED` becomes "Mõõtmisi ja märkmeid ei õnnestunud salvestada."
    (update the tests that check the text).
- **Tests:**
  - `state.spec.ts`: `placeNote` sets the draft and `tool === 'select'`, nothing with 50
    notes; `saveDraftNote('  ')` keeps the draft and returns false; with text adds a trimmed
    note with `created` from the fake clock; `editNote` sets `edited`, an unchanged text
    doesn't fire the callback; `removeNote`; dragging a note moves it and keeps `edited`;
    the callback fires for save, edit, remove and drag, never for `placeNote`,
    `cancelDraftNote`, `apply`, `clear` or `restoreMeasurements`; a scope switch drops the
    notes and the draft; "Eemalda kõik" keeps the notes; `savedMeasurements()` →
    `restoreMeasurements()` gives the same notes;
  - `store.spec.ts`: a live scope switch with only notes on the map saves the empty set; a
    reopened chat restores its notes from `#latestMeasurements` and from the server's copy.

### T5: The note tool and the markers in `MapPanel` (§5.1, §6.1, §6.5, §6.6) · *needs T4* · ✅ done
> Committed together with T6. One `notePopup` id stands for both `openNote` (T5) and the
> popup's state (T6): the open note's marker is drawn larger, and so is the draft's. The pin
> is an SVG `Icon` (tip at the point); a pin is grabbed anywhere on it and keeps its distance
> to the pointer while dragged, so it doesn't jump onto the cursor. "Haaku piiridele" is
> hidden in the note tool. No test read the map's features yet, so the marker test checks
> them through the cursor instead: `grab` over each note's marker, not over the draft's.
- The tool bar: the fourth button (`id: 'note'` in `ToolButton` and `TOOLS`), with the pin
  icon, label and title of §5.1. `chooseTool` as for the other tools.
- A click in the note tool (not on a marker or a measuring point) calls
  `map.placeNote(lonLat(event.coordinate))`, not snapped. The note box for the draft is T6;
  for now nothing opens.
- The marker layer (§6.1): a vector source fed from `map.sketch.notes` (so a dragged note
  follows the pointer) and `map.draftNote`, above the measurement and search layers. A pin
  style (an SVG `Icon` with `anchor: [0.5, 1]`, or a `RegularShape` if that is simpler), the
  open note larger (an `openNote: number | null` the panel keeps; T6 sets it).
- `handleAt` (or a `noteAt(pixel)` next to it) finds a note marker within the marker's
  shape. The `PointerInteraction` grabs it as `{ kind: 'note', id }` in every tool. The
  draft isn't grabbed.
- `cursorAt`: `grab` over a note, `crosshair` in the note tool while `canAddNote`.
- `singleclick`: a note marker comes first, in any tool (for now it only sets `openNote`; T6
  opens the popup).
- The box (§5.1): "Klõpsa kaardil kohta, kuhu märge lisada." in the note tool; "Kõige rohkem
  50 märget. Uue jaoks kustuta mõni." when full. Use `MAX_NOTES` in the text, as the other
  limits do.
- **Tests (`MapPanel.svelte.spec.ts`):**
  - the note button is in the tool bar and is pressed while the tool is on;
  - a click on the map in the note tool sets `map.draftNote` and the pressed button goes
    back to "Vali";
  - the box texts, empty and with 50 notes (seed through `restoreMeasurements` or a loop of
    `placeNote` + `saveDraftNote`);
  - the marker layer has one feature per note plus the draft (read it from the map's layers,
    as other tests read features).

### T6: The note popup (§6.2, §6.4, §6.5) · *needs T5* · ✅ done
> The popup sits above the pin (its own overlay offset), has a ✕ like the other popups, and
> its buttons listen with `on()` as the overlay keeps clicks from reaching the page. Escape
> closes it. OpenLayers counts a press on a popup button towards a double click, so a map
> click within 250 ms of it zooms instead (as for the other popups' ✕); the test waits it
> out. 7 new panel tests, the tool bar test has 4 buttons (frontend: 544 passed, 462 node,
> 82 browser).
- In `MapPanel`, next to the other popups (no text field, so it works like them):
  - a `notePopup: number | null` state (the open note's id); `openNotePopup(id)` closes the
    others and puts the overlay at the note; `closePopup` closes it too. `openNote` (T5)
    follows it;
  - the content: the text (`whitespace-pre-wrap break-words`), `noteDate(note)` in small
    grey text, "Muuda" and "Kustuta" in `BOX_BUTTON_CLASS`;
  - a click on a note marker in any tool opens it;
  - "Kustuta" calls `removeNote` and closes the popup; "Muuda" closes it and, until T7, does
    nothing else;
  - the overlay follows the note while it is dragged (`map.sketch.notes`);
  - the popup closes when its note is gone (a scope switch, a restore without it).
- **Tests (`MapPanel.svelte.spec.ts`):**
  - a click on a marker opens the popup with the text and the date; a note with `edited`
    shows "muudetud";
  - "Kustuta" removes the note and closes the popup;
  - a click on a stand while a note popup is open opens the stand popup instead;
  - a scope switch closes the popup.

### T7: The note box (§5.2, §6.3, §6.6) · *needs T6* · ✅ done
> The dim layer is the last child of the map's wrapper, with `z-10`: it covers the control
> box, the zoom buttons and the tool bar (none has a z-index), not the header, so "Sulge
> kaart" stays usable; closing the panel drops the draft. On a touch screen
> (`pointer-coarse`) the box sits near the top instead of the middle, so the on-screen
> keyboard can't cover "Salvesta". The focus goes back to the map element (now
> `tabindex="-1"`, so it also takes OpenLayers' arrow keys). A click on the dim layer counts
> only when the press started there too (a text selection ending outside isn't one). While
> the box is open no other key reaches the map, and its Escape is `preventDefault`ed so the
> history drawer stays open. The note being edited is drawn larger, as the open one. 8 new
> panel tests (frontend: 552 passed, 462 node, 90 browser).
- `components/NoteDialog.svelte` (new):
  - props: `heading`, `text` (the starting text), `onsave(text)`, `oncancel()`,
    `onbackdrop(text)`;
  - the dim layer over the whole map panel (`absolute inset-0`, above the tool bar and the
    other controls), the box in the middle, about 24rem wide and 16px from the sides on a
    phone;
  - a heading, a `textarea` (`aria-label="Märke tekst"`, `maxlength={MAX_NOTE_CHARS}`, 4
    rows growing to about 10, focused on mount with the cursor at the end), the counter over
    400 characters, "Salvesta" (disabled while blank) and "Loobu". Ctrl/⌘+Enter saves;
    plain Enter is a line break;
  - `role="dialog"`, `aria-modal="true"`, `aria-labelledby` the heading; Tab and Shift+Tab
    stay inside the box. A press on the dim layer (not inside the box) calls `onbackdrop`.
- `MapPanel`:
  - a `noteBox: { id: number | 'draft'; text: string } | null` state;
  - placing a note (T5) opens the box for the draft ("Uus märge", empty);
  - "Muuda" in the popup closes the popup and opens the box for that note ("Muuda märget",
    its text);
  - save: `saveDraftNote` or `editNote`, then the box closes and the note's popup opens (for
    a draft: the new note, the last in `notes`). Cancel: a draft is dropped
    (`cancelDraftNote`) and nothing opens; an existing note's popup opens again, unchanged.
    The dim layer: as save when the text is non-blank (and, for an existing note, changed),
    else as cancel;
  - the box closes, without saving, when the draft or the note is gone (a scope switch,
    `clear()`, switching chats) and when the map panel closes. The focus goes back to the
    map panel;
  - Escape order (§6.6): an open box first (as cancel), then as today.
- **Tests (`MapPanel.svelte.spec.ts`):**
  - placing a note opens the box with "Uus märge" and the text box focused; "Salvesta" is
    disabled while blank;
  - typing and "Salvesta" adds the note, closes the box and opens the popup with the text;
    Ctrl+Enter saves too; plain Enter adds a line break;
  - Escape drops a draft; "Loobu" too;
  - a click on the dim layer saves a written draft and drops a blank one;
  - "Muuda" opens the box with the text; change → Escape keeps the old text and reopens the
    popup; change → "Salvesta" shows "muudetud";
  - while the box is open, a click on a tool button does nothing (the dim layer takes it);
  - Tab from "Loobu" goes back to the text box;
  - a scope switch while the box is open closes it and drops the draft.

## Finish

### T8: Docs and checks (§9) · *needs T1–T7*
- CLAUDE.md:
  - "Saved measurements": version 3 holds the notes too; versions 1 and 2 are still read;
    "Eemalda kõik" leaves the notes;
  - "Cross-app constants": `MAX_NOTES` / `MAX_NOTE_CHARS` in `lib/map/notes.ts` mirror the
    same names in `history/measurements.py`;
  - the `MapState` description in "Frontend state": the note tool, the notes and the draft.
- `docs/future-ideas.md` idea 3: a "Done in spec 14" note like idea 4's, naming what is
  still an idea (GPS, photos, the model seeing them, right-click).
- Backend README "Accounts and saved chats", if it describes the measurements body: notes.
- Run both blocks of the README "Checks" section (without `TEST_DATABASE_URL`; the DB layer
  didn't change) and note the counts here.
- Manual run in the browser (`npm run dev` with the backend and the local Postgres, logged
  in), and note the outcome here. If it can't run, write "*pending*". Steps: spec §9
  "Manual run".
