# Spec 12 tasks

> Work breakdown of [12-multi-point-lines.md](12-multi-point-lines.md). Each task is small
> enough to do, test and commit on its own. "§" refers to sections of the spec. Order follows
> the dependencies: the backend (T1) and the pure model (T2, T3), then `MapState` (T4), then
> the panel (T5, T6). Each task's tests must pass before it counts as done. The full check
> list runs in T7.

## How to work

- Read `CLAUDE.md` and spec 12 first. Frontend: `lib/map/measure.ts` (`Measurement`,
  `Sketch`, `PointHandle`, `movePoint`), `lib/map/saved.ts`, `lib/map/state.svelte.ts` (the
  measuring part, and how the area tool does `addAreaPoint` / `undoAreaPoint` /
  `cancelArea`), `components/MapPanel.svelte` (`drawDraft`, `clickArea`, `closesArea`, the
  measure-source effect, `onkeydown`, the "Mõõtmine" box), `components/SegmentedControl.svelte`.
  Backend: `app/history/measurements.py`, `tests/test_measurements.py`,
  `tests/test_conversations_api.py`.
- Work on `main`, no feature branch. One commit per task (or a few small tasks together), the
  message naming them, e.g. "Lines through several points in the model (spec 12 T2)". Don't
  push. After each task, mark it done in this file with a short note (as `11-tasks.md` does)
  and commit that too.
- Before committing:
  - backend tasks: `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .`
    (from `backend/`). The DB layer doesn't change, so `TEST_DATABASE_URL` isn't needed.
  - frontend tasks: `npm run check`, `npm run lint`, `npm test` (from `frontend/`). Use the
    Svelte MCP (`svelte-autofixer`) on Svelte files. If the MCP isn't loaded in the
    session, run it through its CLI: `npx @sveltejs/mcp svelte-autofixer <file>`.
- The open questions (spec §10) have defaults. Follow them; don't stop for them.
- Stop and ask Oliver only if something in the spec can't work as written. One example:
  `SegmentedControl` can't hold a menu button without breaking its other uses (§5.2).

## Decisions (agreed with Oliver, 2026-11-21)

- **Two tools behind one button:** "Sirgjoon" (today's, 2 points) and "Murdjoon" (2 or
  more). The distance button opens a small menu to choose, and shows the last choice's icon.
- **Finish** on the last point, with Enter or with "Lõpeta". No double-click.
- **Labels:** each segment's length, plus the total at the end.
- **One list, one limit:** both kinds in the "Mõõtmine" list, numbered together, 5 in total.
- **No outline tracing** for now.

---

## Backend

### T1: Saved shape version 2 (§7.2) · *needs nothing* · ✅ done
> `stored()` no longer needs `by_alias` (no aliased field is left). A version 2 object with a
> version 1 line (`{ from, to }`) is refused too, as is version 3. 13 new or changed
> validation cases and 6 new API cases (backend: 771 passed, 18 Postgres skipped).
- `history/measurements.py`:
  - `version: Literal[2]`;
  - `Line` becomes `points: list[Pair]`, 2 to `MAX_LINE_POINTS`;
  - `MAX_LINE_POINTS = 100` with the "mirror the frontend" comment;
  - update the module docstring.
- **Tests:**
  - `test_measurements.py`: move the valid objects to version 2. Version 1 is refused. A
    line of 1 point is refused, one of `MAX_LINE_POINTS` is valid, one of
    `MAX_LINE_POINTS + 1` is refused, and a non-finite coordinate in a line is refused;
  - `test_conversations_api.py`: the `PUT` bodies are version 2, and a version 1 body is
    422;
  - a version 1 object already stored is still returned by `GET` unchanged (seed it with
    the fake DB).

## Frontend

### T2: One kind of line in `measure.ts` (§4.1, §4.3, §4.4) · *needs nothing* · ✅ done
> `addMeasurePoint` / `cancelMeasureStart` keep their names until T4. `MapPanel` already
> draws a finished line through all its points, with a handle on each, and gives the line
> being drawn `lineDrawing` handles. A line's move to an index past its points gives null.
- `Measurement` gets `points`, `segments` and `meters`; `from` / `to` go away. Add
  `makeLine(id, points)` and `MAX_LINE_POINTS = 100`.
- `Sketch.measureStart` becomes `linePoints: readonly LonLat[]`.
- `PointHandle`: `line` gets `index` (was `end`), and `start` becomes
  `lineDrawing { index }`. In `movePoint`, both re-measure with `makeLine` / move the point
  and are always valid.
- Make the rest compile with as little change as possible: `saved.ts` writes and reads
  `points` (version 2 itself is T3), `state.svelte.ts` uses `linePoints` with today's
  straight line behaviour (the path tool itself is T4), and `MapPanel` draws lines from
  `points` with handles `{ kind: 'line', id, index }`. Nothing visible changes.
- **Tests:**
  - `measure.spec.ts`: `makeLine` with 2 and 4 points; `movePoint` for `line` at the first,
    a middle and the last index, and for `lineDrawing`; a missing id or index gives null;
  - update the existing tests that use `from` / `to`, `measureStart` or `{ kind: 'start' }`.

### T3: `saved.ts` version 2 (§7.1) · *needs T2* · ✅ done
> Done together with T2. A version 2 line in the version 1 shape is dropped, and a version
> given as a string (`'2'`) gives null. Not asked: a `ChatStore` test that restores a
> version 1 object from the server (the old-chat path). Frontend: 427 tests.
- `SAVED_VERSION = 2`; `SavedLine = { points: LonLat[] }`.
- `fromSaved` reads version 1 (`{ from, to }` → `makeLine(id, [from, to])`) and version 2 (2
  to `MAX_LINE_POINTS` valid points, else the line is dropped). Anything else gives null.
- **Tests (`saved.spec.ts`):**
  - a round trip of a straight and a 4-point line, with the same `segments` and `meters`;
  - a version 1 object with lines and areas restores both;
  - a line of 1 point, with a non-finite point, or over `MAX_LINE_POINTS` is dropped and
    the others are kept;
  - version 3 gives null;
  - move the existing tests to version 2. That includes the version 1 objects in
    `lib/chat/store.spec.ts` and `lib/history/api.spec.ts` that stand for what the frontend
    sends (`PUT` bodies, `savedMeasurements()`). Objects that stand for what the server
    returns may stay version 1: they test the old-chat path. The backend's
    `test_repo_contract.py` stores any dict and needs no change.

### T4: The multi-point line tool in `MapState` (§4.2, §4.3, §5.1, §6.2, §8) · *needs T2* · ✅ done
> `setTool` drops the line being drawn only when the tool changes: picking the tool that is
> already on keeps it, as re-selecting the area tool always did. `finishLine()` returns
> whether it finished. 10 new tests.
- `MapTool` gets `'path'`.
- `lineTool` (default `'measure'`), kept through `clear()` and scope switches, and
  `chooseLineTool(tool)`.
- `addLinePoint(point)` replaces `addMeasurePoint`. In `measure` it starts or finishes as
  today. In `path` it adds the next point, or nothing at `MAX_LINE_POINTS`.
- `canFinishLine`, `finishLine()`, `undoLinePoint()`, `cancelLine()` (replaces
  `cancelMeasureStart`). The tests and `MapPanel` call `addMeasurePoint` and
  `cancelMeasureStart` in about 40 places: rename them all, and don't keep the old names as
  aliases.
- `setTool` drops `linePoints` when leaving the tool, including a switch between `measure`
  and `path`.
- The save callback: on `finishLine`, and on `endDrag` of a `line` handle (already). Never
  for `lineDrawing`.
- **Tests (`state.spec.ts`):**
  - path: points add up; `finishLine` with 1 point does nothing, and with 3 adds a line of 3
    points;
  - undo down to empty; cancel; the 100-point cap (the 101st click adds nothing, and the
    line can still be finished);
  - the shared limit: 3 straight + 2 multi-point lines, and a 6th can't be started in
    either tool;
  - a tool switch drops the line being drawn;
  - `lineTool` survives `clear()` and an `apply` that switches the scope;
  - the callback fires once on finishing and never while placing points;
  - `endDrag` of a middle point of a finished line re-measures it and fires the callback;
  - the existing straight line tests use `linePoints`.

### T5: Drawing, keys and the box in `MapPanel` (§6.1–6.5) · *needs T4* · ✅ done
> Not as in the spec: a finished line's total sits just above its highest point, not at its
> last point (Oliver, 2026-11-21; spec §10.1 updated). The totals (finished and at the
> pointer) sit 20 px above their point, so the point or crosshair stays visible. While
> drawing, the total at the pointer shows from 2 placed points: with 1 it would repeat the
> dashed segment's length. A click on the only point does nothing. Enter is ignored on
> buttons, links and menu rows (`onControl`). A test checks that Enter still finishes after
> clicking points on the map (the focus leaves the tool buttons). 6 new tests; frontend 443.
- Clicks in `path`: a click within `SNAP_PIXELS` of the last point finishes the line
  (`finishLine()`); any other click adds a snapped point. Clicks in `measure` work as today.
- `drawDraft` in `path`:
  - the dashed segment to the pointer with its length, and the total at the pointer;
  - on the last point: the snap ring there and no dashed segment;
  - nothing to draw while 5 lines are finished.
- The measure-source effect, for each finished line:
  - 2 points: one label at the middle, as today;
  - 3 or more: each segment's length at its middle, and the total at the last point in
    the look of `areaLabel`, with the line's number when there are several. Don't reuse
    `areaLabel` itself: its `geometry` function takes a polygon's interior point. Add a
    style with the same text but no geometry function, on a `Point` feature at the last
    point (e.g. `kind: 'total'` in `measureStyle`);
  - a handle on every point.
  The points of the line being drawn get `lineDrawing` handles.
- `onkeydown`:
  - Enter finishes in `path` (not when typing or on a button);
  - Backspace drops the last point in `path`, as in the area tool;
  - Escape drops the line being drawn in either line tool.
- The box: the texts of §6.4, "Kokku: …" while drawing, the "Lõpeta" / "Võta tagasi" /
  "Katkesta" buttons, and the list row tooltip "Murdjoon, N lõiku" (§6.5).
- For now `path` can be turned on with `map.chooseLineTool('path')` in tests. The menu is
  T6.
- **Tests (`MapPanel.svelte.spec.ts`):**
  - Enter finishes a 3-point line, and Backspace drops a point;
  - "Lõpeta" is disabled with 1 point and finishes with 2;
  - "Katkesta" drops the line;
  - the box texts for 0, 1, 2+ points and for 5 finished lines;
  - a finished 3-point line's row has the tooltip.

### T6: The tool menu (§5) · *needs T5* · ✅ done
> The focus goes to the checked row when the menu opens (in `openLineMenu`, not when the
> menu mounts: a menu reopened while it still fades out is the same element). Tab closes the
> menu from the distance button, so it goes on to the next tool button. A press outside the
> menu and the distance button closes it (a capturing `pointerdown` on the window); on the map
> in a line tool that click also places a point. Existing tests that clicked "Mõõda kaugust"
> now pick "Sirgjoon" from the menu (`pickLineTool`). 6 new tests; frontend 449.
> Afterwards (Oliver, 2026-11-21): the green block moves to the distance button as soon as
> the menu opens, and back when it closes without a pick (spec §5.1 updated).
> A press on another tool button no longer closes the menu itself: its click does, in the
> same step as the tool switch, so the block slides straight there (it went back to the
> start tool first). A second click on the distance button keeps the menu open and puts the
> focus back on its checked row (it closed the menu, which moved the block back; spec §5.1
> updated).
- `SegmentedControl`: an option `popup?: boolean` (`aria-haspopup="menu"`) and a prop
  `expanded?: T | null` (`aria-expanded` on that option). Other uses don't change.
- `MapPanel`:
  - the tool bar's options are `select`, `line` (the distance button, `popup: true`) and
    `area`. These are button ids, not `MapTool`s: give them a local type in `MapPanel`
    (e.g. `ToolButton = 'select' | 'line' | 'area'`). The control's value is `'line'` while
    `measure` or `path` is on;
  - the button's icon follows `map.lineTool`; add the polyline icon;
  - selecting `line` opens or closes the menu, and doesn't change the tool;
  - the menu (§5.2): above the button, two `menuitemradio` rows with icon, name and line
    under it. ↑ / ↓ / Enter / Space / Escape / Tab and focus as in §5.2. It closes on a
    click outside;
  - picking a row calls `map.chooseLineTool(...)` and closes the menu. `chooseTool`'s side
    effects (closing the popup, clearing `refusal`) apply as for the other tools;
  - Escape closes an open menu before anything else (§5.3).
- **Tests (`MapPanel.svelte.spec.ts`):**
  - the button opens the menu (`aria-expanded="true"`, the checked row has focus);
  - picking "Murdjoon" turns on `path`, closes the menu, focuses the button and changes
    the icon (check the remembered tool, e.g. an `aria-checked` row on reopening);
  - Escape closes the menu and leaves the tool alone;
  - a click outside closes it;
  - while a line tool is on, the distance button is the pressed one.

## Finish

### T7: Docs and checks (§9) · *needs T1–T6* · ✅ done, manual run *pending*
> CLAUDE.md updated (saved measurements, `MapState`, cross-app constants). The frontend
> README doesn't list the tools: no change. Spec §1 and §6.3 no longer show "≈" (Oliver,
> 2026-11-21: totals look like straight lines' lengths). Checks: backend 771 passed,
> 18 skipped (Postgres, not needed: the DB layer didn't change); ruff clean; frontend check
> and lint clean, 449 tests.
>
> Manual run *pending* (Oliver), logged in, with the backend and the local Postgres:
> - the distance button opens the menu above it; pick "Murdjoon" and the icon changes;
> - draw a 5-point line along a stand edge with snapping, finish by clicking the last point:
>   segment lengths at their middles, the total above the line's highest point;
> - draw another and finish with Enter, a third with "Lõpeta";
> - a straight line ("Sirgjoon") still takes two clicks and looks as before;
> - drag a middle point: the segments and the total change;
> - reload the saved chat: the lines are back with the same numbers;
> - open a chat saved before spec 12: its straight lines are back.
- CLAUDE.md:
  - "Cross-app constants": `MAX_LINE_POINTS` in `lib/map/measure.ts` mirrors
    `MAX_LINE_POINTS` in `history/measurements.py`;
  - "Saved measurements": lines are point lists (version 2), and version 1 is still read
    on restore;
  - the `MapState` description in "Frontend state": lines through several points, and the
    distance button's menu.
- The frontend README, if it lists the tools.
- Run both blocks of the README "Checks" section (without `TEST_DATABASE_URL`; the DB layer
  didn't change) and note the counts here.
- Manual run in the browser (`npm run dev` with the backend and the local Postgres, logged
  in), and note the outcome here. If it can't run, write "*pending*". Steps: spec §9
  "Manual run".
