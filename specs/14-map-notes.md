# Spec 14: Notes on the map

> Fourteenth step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Idea 3 of
> [docs/future-ideas.md](../docs/future-ideas.md). Builds on [spec 11](11-saved-measurements.md)
> (saved measurements) and [spec 12](12-multi-point-lines.md) (the tool bar).
> Goal: a forest owner puts short notes on spots of the map ("tormimurd", "kraav kinni
> kasvanud"), and they stay with the saved chat like the measurements.

## 1. Goal

Oliver looks at his unit 21401:001:0123 in a saved chat. He clicks the note button in the tool
bar and clicks a spot in stand 14. A marker appears there, the map dims, and a box with an
empty text box opens in the middle of the map. He writes "tormimurd, ~20 puud" and clicks
"Salvesta". The box closes, a small popup at the marker shows the note, and the tool is back
to "Vali".

Later he clicks the marker: the popup shows the text and "24.11.2026". He clicks "Muuda",
the box opens again, he adds "kevadel koristada" and saves. He drags the marker a bit to the east. He reloads the page:
the note is there, where he dropped it. When he asks about another unit in that chat, the map
switches and the note is gone, like the measurements.

## 2. Scope

### In
- A **note tool** in the tool bar: one click on the map places one note, then the tool goes
  back to "Vali" (§5).
- **Markers** on the map. A click opens the note's popup at the marker: the text, the date,
  "Muuda" and "Kustuta" (§6.2).
- **The note box:** writing and editing happen in a box in the middle of the map, with the
  map dimmed behind it (§6.3).
- **Moving** a note by dragging its marker, in any tool, like measuring points (§6.5).
- **Saving** with the chat, inside the saved measurements object (version 3, §7). Same scope
  rule as measurements: a scope switch drops them.

### Out
- **GPS** ("Lisa märge siia" where the phone is): waits for idea 1.
- **Photos.**
- **The model:** Sookurg never sees the notes (asked 2026-11-24: not yet).
- **A list of notes**, by stand or otherwise (asked 2026-11-24: not wanted; the marker shows
  where the note is). A note stores no stand or cadastral unit, only its point.
- **Right-click** to add a note: maybe later as a desktop shortcut.
- **Snapping:** a note is not tied to an outline. "Haaku piiridele" doesn't apply.
- **Company properties** (idea 2): notes stay with the chat.
- Hiding notes, notes of earlier scopes, export.

## 3. Terms

| Term in code | Estonian (UI) | What it is |
| --- | --- | --- |
| note | märge (pl. märked) | a point with a short text and dates, in `MapState.notes` |
| note tool, `note` | Lisa märge | the tool bar button that places one note |
| draft note | – | a placed note whose text hasn't been saved yet (§5.2) |
| note popup | – | the small popup at a marker that shows a note (§6.2) |
| note box | Uus märge / Muuda märget | the box in the middle of the map for writing a note (§6.3) |

## 4. The model

### 4.1 Note
In `lib/map/notes.ts` (new, pure):

```ts
export interface MapNote {
	id: number;
	/** Where it is, `[lon, lat]`. */
	point: LonLat;
	/** 1 to `MAX_NOTE_CHARS` characters, not only whitespace; may hold line breaks. */
	text: string;
	/** When it was written and when its text last changed: ISO 8601, UTC. */
	created: string;
	edited: string | null;
}
```

- `id`s come from `MapState`'s counter, like the lines and areas.
- `created` and `edited` are set by the browser's clock (`MapState` takes an injectable
  `now: () => Date` for tests). Moving a note doesn't change `edited`.
- The text is stored as typed, with the ends trimmed. A text that is empty after trimming is
  not a note (§5.2, §6.3).

### 4.2 Limits

| What | Limit | Note |
| --- | --- | --- |
| notes | ≤ 50 | `MAX_NOTES` in `notes.ts`, mirrored by the backend |
| text | 1–500 chars | `MAX_NOTE_CHARS`, mirrored |

The text box has `maxlength={MAX_NOTE_CHARS}`, which counts UTF-16 units. Python counts code
points, which are never more, so a text the browser allows always passes the backend.

Add both pairs to the "Cross-app constants" list in CLAUDE.md.

## 5. Placing a note

### 5.1 The tool bar
A fourth button after "Mõõda pindala": `id: 'note'`, `aria-label="Lisa märge"`, `title="Lisa
märge: klõpsa kaardil kohta"`, with a map pin icon (inline SVG like the others).
`MapTool` becomes `'select' | 'measure' | 'path' | 'area' | 'note'`.

While the note tool is on:
- the cursor is the crosshair, unless `MAX_NOTES` notes exist;
- the box where the measuring tools show their hints says "Klõpsa kaardil kohta, kuhu märge
  lisada." With 50 notes: "Kõige rohkem 50 märget. Uue jaoks kustuta mõni.";
- measuring points can still be dragged, as in every tool.

### 5.2 The draft
- A click in the note tool (not on a measuring point or note marker; those can be dragged)
  calls `MapState.placeNote(point)`. That sets `draftNote: LonLat | null` and the tool back to
  `select`. With 50 notes it does nothing.
- The draft shows as a marker, and the note box opens (§6.3) with an empty text box, focused.
- "Salvesta" (or Ctrl/⌘+Enter in the text box) calls `saveDraftNote(text)`: with a non-blank
  text, the note goes to the end of `notes` and the change is saved (§7.3). The box closes
  and the new note's popup opens at its marker. A blank text keeps the draft and disables
  "Salvesta".
- "Loobu" or Escape drops the draft (`cancelDraftNote()`) and closes the box.
- **A click on the dim layer** saves a non-blank text (as "Salvesta") and drops a blank
  draft. So a click beside the box doesn't lose what was written. (Open question 1.)
- There is at most one draft: while the box is open, the map and the tool bar can't be
  clicked.
- The draft can't be dragged. It is dropped by a scope switch, `clear()` and switching chats,
  without saving; the box closes with it.

## 6. On the map

### 6.1 Markers
- A vector layer above the measurements and the search markers, so a note is never under
  something else. One marker per note and one for the draft: a pin, its tip at the point, in a
  colour not used elsewhere (amber, e.g. `#d97706`, with a white outline). The open note's
  marker is drawn a bit larger.
- In "Vali", the cursor is `pointer` over a marker, `grab` while it can be dragged, as for
  measuring points.
- Markers show whatever layers are ticked; the stands checkbox doesn't hide them.

### 6.2 The note popup (viewing)
A click on a marker, in any tool, opens it in the same overlay as the other popups
(`popupOverlay`); opening it closes the others. It shows:
- the text, keeping its line breaks (`whitespace-pre-wrap`, `break-words`);
- under it in small grey text: "24.11.2026", or "24.11.2026 · muudetud 25.11.2026" when
  `edited` is set (Estonian date format, the browser's time zone);
- two buttons in `BOX_BUTTON_CLASS`: "Muuda" (closes the popup and opens the note box) and
  "Kustuta" (§6.4).

It has no text field, so it works like today's popups.

### 6.3 The note box (writing)
For a new draft (§5.2) and for "Muuda".
- **Where:** an ordinary element above the map, not an OpenLayers overlay, so the map never
  takes its keys or pointer moves. A dim layer (e.g. `bg-stone-900/40`) covers the whole map
  panel, the tool bar and its buttons included; the marker stays visible through it. The box
  sits in the middle, about 24rem wide, less on a phone (16px from the sides).
- **Content:** a heading, "Uus märge" or "Muuda märget"; a `textarea` (`aria-label="Märke
  tekst"`, `maxlength` of §4.2, 4 rows, growing to about 10); a counter "123 / 500" once the
  text is over 400 characters; "Salvesta" (disabled while the text is blank) and "Loobu".
  Ctrl/⌘+Enter saves; plain Enter is a line break.
- **Accessibility:** `role="dialog"`, `aria-modal="true"`, `aria-labelledby` the heading. The
  text box gets the focus on opening, with the cursor at the end. Tab and Shift+Tab stay
  inside the box. On closing, the focus goes back to the map panel.
- **An existing note:** the text box starts with its text. "Salvesta" calls
  `editNote(id, text)` (sets `edited` when the text changed, saves), closes the box and opens
  the note's popup again. "Loobu" and Escape close the box and open the popup again,
  unchanged. A click on the dim layer saves a changed, non-blank text and keeps the old one
  otherwise, then opens the popup.
- **Closing from outside:** a scope switch, `clear()`, switching chats or closing the map
  panel closes the box. A draft is dropped (§5.2); a changed text of an existing note is
  lost too, as the work in progress of the measuring tools is.

### 6.4 Deleting
"Kustuta" in the popup removes the note at once (`removeNote(id)`), closes the popup and
saves. No confirmation, like the ✕ of a line or area. (Open question 2.)

### 6.5 Moving
- `PointHandle` gets `{ kind: 'note'; id }`. A note's marker is grabbed like a measuring
  point, in every tool: `startDrag`, `dragTo`, `endDrag`. It isn't snapped.
- A move is always valid. `endDrag` for a `note` handle calls the save callback.
- If the note's popup is open, it follows the marker.
- Escape while dragging puts it back, as today.

### 6.6 Clicks and keys
- **Click order in "Vali"**: a note marker, then a measuring point (to drag), a search
  marker, a stand, the notifications, protection, as today.
- **Escape order** (`MapPanel`'s `onkeydown`): the note box first (§6.3), then as today: the
  tool menu, a drag, the line or area being drawn, the popup, the panel.
- Backspace and Enter already skip text fields (`typing()`), so typing in the note doesn't
  undo points.

## 7. Saving

### 7.1 Shape (version 3)
The saved measurements object (spec 11 §4.1) gets `notes`:

```json
{
  "version": 3,
  "scope": "ky:21401:001:0123",
  "lines": [],
  "areas": [],
  "notes": [
    {
      "point": [24.5132, 58.0641],
      "text": "tormimurd, ~20 puud\nkevadel koristada",
      "created": "2026-11-24T09:12:03.512Z",
      "edited": "2026-11-25T14:40:51.008Z"
    }
  ]
}
```

- `toSaved(scope, measurements, areas, notes)` writes version 3, without the `id`s.
- `fromSaved` reads **versions 1, 2 and 3**; 1 and 2 have no notes. A bad note is dropped and
  the rest kept: a malformed point, a text that is blank or over `MAX_NOTE_CHARS`, a `created`
  that isn't a date, an `edited` that is neither null nor a date. At most `MAX_NOTES` are kept,
  the oldest. New `id`s are given.
- Its result gets `notes`; `restoreMeasurements` sets them as well (same scope check).
- The draft is never stored.

### 7.2 Backend (`history/measurements.py`)
- `version: Literal[3]`; `PUT` refuses 1 and 2 (`422 "Mõõtmised on vigased."`). Stored
  objects of version 1 and 2 are returned by `GET` unchanged.
- `Note`: `point: Pair`; `text`: 1 to `MAX_NOTE_CHARS` characters and not only whitespace;
  `created: AwareDatetime`, `edited: AwareDatetime | None`. `stored()` dumps them as ISO
  strings.
- `Measurements.notes`: at most `MAX_NOTES`. `empty` also needs no notes (all three empty →
  NULL).
- `MAX_NOTES = 50`, `MAX_NOTE_CHARS = 500`, with the "mirror the frontend" comment.
- The 2 MB body limit stays: 50 notes of 500 characters are far below it.
- No migration, no new endpoint.

### 7.3 Frontend saving
- The note actions call `onMeasurementsChange` after a user action: `saveDraftNote`,
  `editNote`, `removeNote`, `endDrag` of a `note` handle. Never `placeNote`,
  `cancelDraftNote`, `apply`, `clear` or `restoreMeasurements`.
- `ChatStore` is unchanged apart from the scope switch check in `send()`: the map "held
  something" when it had lines, areas **or notes**.
- "Eemalda kõik" in the "Mõõtmine" box removes lines and areas only, as its place says. Notes
  go one by one ("Kustuta").
- `#dropMeasurements` (scope switch, `clear()`) drops the notes and the draft too.
- The save error text becomes "Mõõtmisi ja märkmeid ei õnnestunud salvestada." It shows in
  the "Mõõtmine" box as today, which shows with only the error too.
- Anonymous chats: notes work but aren't saved, like measurements.

## 8. Code

```
frontend/src/lib/
  map/
    notes.ts              # MapNote, MAX_NOTES, MAX_NOTE_CHARS, makeNote, the date label
    measure.ts            # PointHandle 'note', movePoint for notes
    saved.ts              # version 3, notes; reads 1 and 2
    state.svelte.ts       # MapTool 'note', notes, draftNote, placeNote, saveDraftNote,
                          # cancelDraftNote, editNote, removeNote, now
  chat/store.svelte.ts    # the scope switch check, the error text
  components/
    MapPanel.svelte       # the button, the marker layer, the note popup, clicks, keys
    NoteDialog.svelte     # the note box (new)
backend/app/history/measurements.py   # version 3, Note, MAX_NOTES, MAX_NOTE_CHARS
```

`MapPanel.svelte` is already large. The note box is its own component (`NoteDialog.svelte`:
the heading, the starting text, `onsave(text)`, `oncancel()`, `onbackdrop(text)`), rendered
by `MapPanel` above the map. The note popup is small and goes inside the shared overlay
element next to the other popups.

## 9. Tests and docs

- **`notes.spec.ts`:** the date label with and without `edited`; trimming.
- **`saved.spec.ts`:** round trip with notes (point, text with a line break, both dates).
  Versions 1 and 2 restore with no notes. Each bad note is dropped alone; the cap of 50.
  Version 4 gives null. Update the existing tests to version 3.
- **`state.spec.ts`:**
  - `placeNote` sets the draft and the tool to `select`; nothing with 50 notes;
  - `saveDraftNote` with a blank text keeps the draft; with text adds the note;
  - `editNote` sets `edited`, a move doesn't;
  - the callback fires for saving, editing, removing and dragging a note, never for placing,
    cancelling, `apply`, `clear` or restoring;
  - a scope switch drops the notes and the draft; "Eemalda kõik" keeps the notes.
- **`store.spec.ts`:** a live scope switch with only notes saves the empty set.
- **`MapPanel.svelte.spec.ts`:** the button places a draft and goes back to "Vali"; the note
  box opens with a focused text box; "Salvesta" is disabled while blank; Escape drops the
  draft; a click on the dim layer saves a written draft; after saving, the popup shows the
  text and date; "Muuda" opens the box with the text; "Kustuta"; Tab stays in the box; the
  hint texts of §5.1.
- **Backend (`test_measurements.py`, API tests):** version 3 with notes is valid; versions 1
  and 2 are 422 on `PUT`; a note of 500 characters is valid, 501 and a blank one are 422; 50
  notes valid, 51 refused; a date without a time zone is refused; only notes → stored, all
  three empty → NULL. Update the existing fixtures to version 3.
- **Docs:** CLAUDE.md "Saved measurements" (version 3 with notes, 1 and 2 still read) and the
  cross-app constants; the "Frontend state" paragraph (the note tool); `future-ideas.md` idea
  3 marked as done in this spec, with GPS, photos and the model still ideas.
- **Manual run:** place a note, write, save; click it, edit, check the date; drag it; reload
  the saved chat: it's there; delete it; place one and click the dim layer: saved; place one
  and press Escape: gone; ask about another unit: the notes are gone. On a phone-sized
  window, the box fits and the keyboard doesn't hide "Salvesta".

## 10. Open questions

Each has a default the implementation follows.

1. **A click on the dim layer with unsaved text:** saves it (default), so nothing written is
   lost by a stray click. Escape and "Loobu" are the ways to throw it away.
2. **Deleting without a confirmation** (default), like lines and areas. A note holds the
   user's own text, so "Kustuta märge?" with "Kustuta" / "Loobu" in the popup could be worth
   it.
3. **A "Märkmed" layer checkbox** to hide all notes: not now (default). Worth adding if the
   markers get in the way of clicking stands.
4. **The note tool after placing:** back to "Vali" (decided 2026-11-24).
5. **Where to write:** in a box in the middle of the map with the map dimmed, not in the
   popup at the marker (decided 2026-11-24). Viewing stays in the popup at the marker.
