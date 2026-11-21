# Spec 12: Lines through several points

> Twelfth step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Builds on the
> measuring tools (commits 7f04b07, 4c0ed5d), [spec 10](10-snapping-and-border-areas.md)
> (snapping) and [spec 11](11-saved-measurements.md) (saved measurements).
> Goal: a forest owner measures the length of something that isn't straight (a ditch, a forest
> road, a planned cutting edge) by clicking points along it, without closing it into an area.

## 1. Goal

Oliver looks at a unit with its stands shown. He clicks the distance button in the tool bar.
A small menu opens above it with "Sirgjoon" and "Murdjoon". He picks "Murdjoon".

He clicks the start of a ditch on the unit's edge, and the point snaps onto the edge. He
clicks four more points along the ditch. Each segment shows its length at its middle, and the
total follows the pointer. He clicks the last point again. The line is finished and shows
"412 m" above it. The "Mõõtmine" box lists it with his two straight lines, as line 3.

The next time he clicks the distance button, its icon is the multi-point line's, and the menu
has "Murdjoon" checked.

## 2. Scope

### In
- A second line tool, the **multi-point line** ("Murdjoon"). It works like the area tool but
  isn't closed: click points, finish on the last one, with Enter or "Lõpeta".
- The **straight line** ("Sirgjoon") stays as it is: two clicks and done.
- **One tool bar button** for both, with a small menu to choose. The button remembers the
  last choice (§5).
- **Labels:** each segment's length, and the total at the line's end (§6.3).
- **Snapping, dragging, hiding, removing and saving**, as for straight lines.
- The saved shape's lines become point lists (version 2, §7).

### Out
- **Following an outline** between two points on it, as the border area does (asked
  2026-11-21: not now). It may come in a later spec.
- **Adding a point** in the middle of a finished line, or deleting one point of it.
- **Closing the line:** for a closed shape, the user takes the area tool.
- Snapping to the line's own points or to other measurements (as spec 10 §2).
- GPS (`docs/future-ideas.md` idea 1). These lines are what that idea will record.

## 3. Terms

| Term in code | Estonian (UI) | What it is |
| --- | --- | --- |
| line | mõõtmine (list), joon | a finished measured line: 2 or more points, oldest first in `measurements` |
| straight line tool, `measure` | Sirgjoon | today's tool: a line of exactly 2 points |
| multi-point line tool, `path` | Murdjoon | the new tool: a line of 2 or more points |
| segment | lõik | the straight piece between two neighbouring points of a line |

The tool id `measure` stays for the straight line, so today's code and tests keep their
meaning.

## 4. The model

### 4.1 One kind of line
A finished line is the same type, whichever tool drew it. A straight line is a line with 2
points. In `measure.ts`:

```ts
export interface Measurement {
	id: number;
	/** The points in drawing order, at least 2. */
	points: LonLat[];
	/** Each segment's length on the ground: point i to i + 1. */
	segments: number[];
	/** The total: the sum of `segments`. */
	meters: number;
}

/** A line through `points`: its segments and total measured. */
export function makeLine(id: number, points: readonly LonLat[]): Measurement;
```

`from` and `to` go away. Every use of them moves to `points` (`MapPanel`, `saved.ts`,
`movePoint`, the tests). The line doesn't store which tool drew it. Nothing after drawing
depends on that: a 2-point line has one segment, and its one label is its total (§6.3).

### 4.2 The line being drawn
`MapState.measureStart: LonLat | null` becomes `linePoints: readonly LonLat[]`: the points of
the line being drawn, by either tool, empty when none is. `Sketch` changes the same way.

- **Straight line tool:** the first click sets `linePoints = [p]`. The second click finishes
  the line, as today.
- **Multi-point line tool:** each click adds a point until the line is finished (§6.2).
- Switching tools drops the line being drawn. That includes switching between the two line
  tools, as every tool switch does today.

### 4.3 Limits
- **Lines:** `MAX_MEASUREMENTS` (5) in total, straight and multi-point together. A line can't
  be started while 5 are finished. The message is today's ("Kõige rohkem 5 mõõtmist. Uue jaoks
  eemalda mõni.").
- **Points per line:** `MAX_LINE_POINTS = 100` in `measure.ts`, mirrored by the backend
  (§7.2). After the 100th point, clicks add nothing. The box says "Kõige rohkem 100 punkti.
  Lõpeta joon." and the line can still be finished.
- A line may cross itself and touch its own points. Unlike an area, no crossing check is
  made.

### 4.4 Dragging
`PointHandle` changes for lines:
- `{ kind: 'line'; id; index }`: any point of a finished line (was `end: 'from' | 'to'`);
- `{ kind: 'lineDrawing'; index }`: a point of the line being drawn (was `{ kind: 'start' }`).

`movePoint` moves the point and measures the segments and total again with `makeLine`. A
line's move is always `valid`. A dragged point snaps as today (spec 10 §5.2). A moved point
of a finished line is a change to save (spec 11 §6.1); a point of the line being drawn isn't.

## 5. The tool bar

### 5.1 One button, two tools
The tool bar keeps three buttons: "Vali", the distance button, "Mõõda pindala".

- The **distance button** shows the icon of the line tool last chosen: the ruler (today's)
  for "Sirgjoon", or a polyline with dots for "Murdjoon" (an inline SVG like the others, e.g.
  a zigzag through 4 points, each a small filled circle, as in the area icon). The button is
  pressed (the green block) while either line tool is on, and while its menu is open
  (decided 2026-11-21: the block moves when the menu opens; closing it without a pick moves
  it back).
- **Clicking it opens the menu**, whether or not a line tool is on. Clicking it again keeps
  the menu open (decided 2026-11-21: like a second click on a chosen tool, it changes
  nothing). A click outside the menu or Escape closes it without changing the tool. Picking
  a tool in the menu turns it on and closes the menu.
- **Remembered:** `MapState.lineTool: 'measure' | 'path'`, by default `'measure'`. It is set
  when the user picks a tool in the menu and kept while the page is open, through scope
  switches and new conversations, like `snapping`. It isn't stored.
- Name and tooltip: `aria-label="Mõõda kaugust"`, `title="Mõõda kaugust: sirgjoon või
  murdjoon"`.

### 5.2 The menu
A small box above the button (the tool bar sits at the map's bottom-left corner), styled like
the control box (white, rounded, shadow, ring). Two rows, each with the tool's icon, its name
and a short line under it:

| Tool | Name | Line under it |
| --- | --- | --- |
| `measure` | Sirgjoon | Kahe punkti vahel |
| `path` | Murdjoon | Mitme punkti kaudu |

The remembered tool's row is marked (a check, or the green text of a pressed control).

Accessibility (WAI-ARIA menu button):
- the distance button has `aria-haspopup="menu"` and `aria-expanded`;
- the menu has `role="menu"` and `aria-label="Kauguse mõõtmine"`; its rows are
  `role="menuitemradio"` with `aria-checked`;
- on opening, focus goes to the checked row. ↑ / ↓ move between the rows, Enter or Space
  picks one, and Escape or Tab closes the menu;
- after picking, or after closing with Escape, focus goes back to the distance button.

`SegmentedControl` needs a way to mark one option as a menu button: an option field
`popup?: boolean` (renders `aria-haspopup="menu"`) and a prop `expanded?: T | null` (that
option's `aria-expanded`). The control's value is `'line'` while a line tool is on, so the
green block sits on the distance button. The menu itself is rendered by `MapPanel`, which
also owns whether it is open.

### 5.3 Escape order
`MapPanel`'s Escape handling gets one step at the front: an open tool menu closes first. Then,
as today: a drag, the line being drawn (either line tool), an area being drawn, the popup,
the panel.

## 6. The multi-point line tool

### 6.1 Placing points
- A click adds the next point, snapped as in the straight line tool (spec 10 §5; Alt and
  "Haaku piiridele" turn it off).
- A click within `SNAP_PIXELS` of the line's **last** point finishes the line (§6.2). It adds
  no point, so no zero-length segment is made.
- A click near any other point of the line is an ordinary point. It may snap to an outline,
  not to the line's own points.
- A click while 5 lines are finished starts nothing (no crosshair, as today).

### 6.2 Finishing, undoing, cancelling
- **Finish:** a click on the last point, **Enter**, or "Lõpeta" in the box. All need at
  least 2 points. With 1, they do nothing (the "Lõpeta" button is disabled). The finished
  line goes to the end of `measurements` and the change is saved (spec 11 §6.1).
- **Enter** finishes only while the multi-point line tool is on with a line being drawn. It
  is ignored when the key goes to a text field (`typing()`) or a button, so Enter on
  "Katkesta" doesn't also finish the line.
- **Undo:** Backspace or "Võta tagasi" drops the last point. Dropping the only point leaves no
  line being drawn.
- **Cancel:** Escape or "Katkesta" drops the line being drawn.
- In the straight line tool, Backspace and Enter do nothing new. Escape drops the first
  point, as today.

### 6.3 On the map
- **Finished line:** the line as today (solid, `MEASURE_COLOR` on a white halo), with its
  points as handles.
  - Each segment's length at its middle, in the side-length label style of areas
    (`measureLabel`).
  - The total just above the line's highest point (decided 2026-11-21, §10), in the stronger
    area-label style (`areaLabel`: white bold text on `MEASURE_COLOR`), as "412 m", without
    "≈" (decided 2026-11-21: as straight lines show it). It comes after the line's number when there are
    several lines ("3 · 412 m").
  - **A 2-point line** has one label only: the total, at its middle with its number, as
    straight lines show today. So a straight line looks the same as now.
- **While drawing:** the placed segments with their lengths. A dashed segment runs from the
  last point to the pointer with its length, and the total so far (including the dashed
  segment) shows at the pointer. When a click would finish the line (the pointer is on the
  last point), the snap ring shows on the last point (the `snap` ring the area tool shows on
  its first point) and there is no dashed segment.
- The unit switch (m / ha / km) applies to all labels, as today.

### 6.4 The box
While the multi-point line tool is on, the "Mõõtmine" box says:

| State | Text |
| --- | --- |
| no line, can start | Klõpsa kaardil joone esimest punkti. |
| 1 point | Klõpsa järgmist punkti. |
| 2+ points | Klõpsa järgmist punkti. Lõpeta viimasel punktil või Enteriga. |
| 100 points | Kõige rohkem 100 punkti. Lõpeta joon. |
| 5 lines finished | Kõige rohkem 5 mõõtmist. Uue jaoks eemalda mõni. |

While a line is being drawn there is also "Kokku: 1,2 km", the total of the placed points
(not the pointer), in the unit switch's unit. Then three buttons: "Lõpeta" (disabled below 2
points), "Võta tagasi" and "Katkesta", in `BOX_BUTTON_CLASS`, with titles "Lõpeta joon
(Enter)", "Eemalda viimane punkt (Backspace)" and "Loobu joonest (Esc)". "Haaku piiridele"
shows as in the other measuring tools.

### 6.5 The list
Lines are listed as today, one list numbered together: the total, the eye button, ✕. A line
of 3 or more points has the tooltip "Murdjoon, 4 lõiku" (the number of segments). Nothing
else in the row changes.

## 7. Saving

### 7.1 Shape (version 2)
Lines are stored as their points:

```json
{
  "version": 2,
  "scope": "ky:21401:001:0123",
  "lines": [{ "points": [[24.51, 58.06], [24.515, 58.063], [24.52, 58.07]] }],
  "areas": [ "… as in version 1 …" ]
}
```

- `toSaved` writes version 2: `{ points }` for every line, straight ones too. Areas are
  unchanged.
- `fromSaved` reads **version 1 and 2**. Chats saved before this spec still have version 1 in
  the database, and `GET` returns the stored object as it is. A version 1 line
  `{ from, to }` becomes `makeLine(id, [from, to])`. A version 2 line needs 2 to
  `MAX_LINE_POINTS` valid points, else it is dropped. Any other version gives null.
- Lengths are measured again on restore, as before (spec 11 §4.1).

### 7.2 Backend (`history/measurements.py`)
- `version: Literal[2]`. The frontend only writes version 2 from now on. Version 1 is
  refused on `PUT` (`422 "Mõõtmised on vigased."`). Stored version 1 objects are still
  returned by `GET`, unchanged.
- `Line`: `points`, 2 to `MAX_LINE_POINTS` pairs; `from` / `to` go away.
- `MAX_LINE_POINTS = 100`, with the "mirror the frontend" comment that `MAX_LINES` has.
- No migration: the column is JSONB and the old rows stay readable.

## 8. Code

```
frontend/src/lib/
  map/
    measure.ts            # Measurement.points/segments, makeLine, MAX_LINE_POINTS,
                          # PointHandle 'line' {index} and 'lineDrawing', movePoint
    saved.ts              # version 2, reads version 1 too
    state.svelte.ts       # MapTool + 'path', lineTool, linePoints, addLinePoint,
                          # finishLine, undoLinePoint, cancelLine, canFinishLine
  components/
    SegmentedControl.svelte  # popup option, expanded prop
    MapPanel.svelte       # the menu, drawing and labels, keys, the box
backend/app/history/measurements.py   # version 2, Line.points, MAX_LINE_POINTS
```

`MapState` API (names are a suggestion; keep them consistent with the area tool's):
- `tool: MapTool` with `MapTool = 'select' | 'measure' | 'path' | 'area'`;
- `lineTool: 'measure' | 'path'`; `chooseLineTool(tool)` sets it and calls `setTool(tool)`;
- `linePoints`; `addLinePoint(point)`: in `measure`, a start or the end; in `path`, the next
  point, or nothing at `MAX_LINE_POINTS`. It refuses a start while 5 lines are finished;
- `canFinishLine` (path tool, 2+ points); `finishLine()`; `undoLinePoint()`; `cancelLine()`
  (replaces `cancelMeasureStart()`);
- `canStartMeasurement` stays as it is.

Whether the click on the last point finishes the line is decided by the panel (it knows the
pixels), as `closesArea` is today. The panel then calls `finishLine()`.

## 9. Tests and docs

- **`measure.spec.ts`:** `makeLine` with 2 and 4 points (segments, total). `movePoint` for
  `line` at any index and for `lineDrawing`, always valid.
- **`saved.spec.ts`:** round trip of a straight and a 4-point line. A version 1 object
  restores its lines and areas. A line with 1 point, a non-finite one, or more than
  `MAX_LINE_POINTS` is dropped. Version 3 gives null. Update the existing tests to
  version 2.
- **`state.spec.ts`:**
  - the path tool: points add up, `finishLine` needs 2. Undo to empty, cancel, the
    100-point cap;
  - the shared 5-line limit across both tools;
  - a tool switch drops the line being drawn;
  - `lineTool` is kept through `clear()` and scope switches;
  - the save callback fires on finishing, on dragging a finished line's point and on
    removing a line, and never for points of the line being drawn;
  - today's straight line tests pass with `linePoints` in place of `measureStart`.
- **`MapPanel.svelte.spec.ts`:**
  - the distance button opens the menu (`aria-expanded`), picking "Murdjoon" turns the tool
    on and changes the button's icon, and Escape closes the menu first;
  - Enter finishes a line, and Backspace drops a point;
  - "Lõpeta" is disabled with 1 point;
  - the box texts of §6.4.
- **Backend (`test_measurements.py` and the API tests):** version 2 is valid. Version 1 is
  422 on `PUT`. A line of 1 point, of `MAX_LINE_POINTS` (valid) and of
  `MAX_LINE_POINTS + 1` (422). Update the existing fixtures to version 2.
- **Docs:** CLAUDE.md "Cross-app constants" (`MAX_LINE_POINTS`) and "Saved measurements"
  (version 2, version 1 still read). The frontend README if it lists the tools.
- **Manual run** (Oliver, or a Playwright script with screenshots):
  - pick "Murdjoon", draw a 5-point line along a stand edge with snapping, and finish by
    clicking the last point;
  - draw another and finish with Enter, and a third with "Lõpeta";
  - a straight line still takes two clicks and looks as before;
  - drag a middle point: the segments and total change;
  - reload a saved chat: the lines are back, with the same numbers;
  - open a chat saved before this spec: its straight lines are back.

## 10. Open questions

Each has a default the implementation follows.

1. **Where the total sits on a finished line:** at the last point (default). The middle of a
   winding line can be far from the line itself. *Decided (Oliver, 2026-11-21): just above
   the line's highest point, so it reads as the whole line's and stays next to it.*
2. **A tool switch while drawing a multi-point line:** drops it (default), as for areas.
   Finishing it instead would keep work, but would surprise a user who switched to get
   rid of it.
3. **Remembering the line tool across reloads:** no (default), as `snapping`. `localStorage`
   would be a one-line change if Oliver wants it.
