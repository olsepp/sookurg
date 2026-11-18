# Spec 10 tasks

> Work breakdown of [10-snapping-and-border-areas.md](10-snapping-and-border-areas.md). Each
> task is small enough to do, test and commit on its own. "§" refers to sections of the spec.
> Order follows the dependencies. Each task's tests must pass before it counts as done; the full
> check list runs in T7. Frontend only: the backend doesn't change.

## How to work

- Read `CLAUDE.md` and spec 10 first, then `frontend/src/lib/map/measure.ts`,
  `map/state.svelte.ts` (the measuring part: `measurements`, `areaPoints`, `drag`, `movePoint`)
  and `components/MapPanel.svelte` (`near`, `drawDraft`, `clickArea`, the measure layers and the
  "Mõõtmine" box). The new code follows their patterns: geometry pure in `measure.ts`, rules in
  `MapState`, the screen in the panel.
- Work on `main`, no feature branch. One commit per task (or a few small tasks together), the
  message naming them, e.g. "Snap measuring points to outlines (spec 10 T1)". Don't push. After
  each task, mark it done in this file with a short note (as `09-tasks.md` does) and commit that
  too.
- Before committing: `npm run check`, `npm run lint`, `npm test` (from `frontend/`). Use the
  Svelte MCP (`svelte-autofixer`) on Svelte files.
- The open questions (spec §9) have defaults; follow them, don't stop for them.
- Stop and ask Oliver only if something in the spec can't work as written (e.g. the sources'
  spatial index can't give the outlines near the pointer fast enough on a large kinnistu).

## Decisions (agreed with Oliver)

- **Only visible outlines are snap targets:** an unticked layer (e.g. "Eraldised") doesn't
  snap. Never the protection layer.
- **Part A first:** snapping in the line tool (T1–T2) can ship and be checked on its own before
  part B.
- **The shape is split, not the stand:** a border area is only a measured shape that uses an
  outline to close. Stand and cadastral data never change, and holes are ignored (§6.4).
- **The user picks the side** after the drawn line ends on the outline.
- **GPS comes later**, in its own spec.

---

## Part A: snapping in the line tool

### T1: Outlines and `snap()` (§4.1, §5.1) · *needs nothing* · ✅ done (`4f29a10`)
> `measure.ts`: `OutlineOwner` (unit, kinnistu, stand) → key and name; `outlinesOf(owner,
> geometry)` gives every ring of a Polygon/MultiPolygon (view coordinates, closed, with its
> enclosed area on the view, for comparing only). `snap()` returns `{ point, corner, on }`:
> `corner` (not in the spec) tells the panel which ring to draw. A point on a corner is
> reported as the next edge at fraction 0. Outlines with the same key count once in `on`, so
> the panel can pass the highlighted stand and the stands layer as they are. 14 new tests.
- `map/measure.ts`:
  - `Outline`: key (`unit:<id>#p.r`, `property#p.r`, `stand:<id>/<stand>#p.r`), name ("katastriüksus
    …", "kinnistu", "eraldis …"), ring (closed, view coordinates), the area it encloses;
  - a helper that turns a feature's Polygon/MultiPolygon into its outlines (every ring, holes
    too);
  - `BorderPosition` (outline key, edge index, fraction along the edge);
  - `snap(pointer, outlines, tolerance)` → `{ point, on: BorderPosition[] } | null`: the nearest
    corner within the tolerance wins, else the nearest point on an edge within it. `on` lists
    every outline the point lies on (within 0.1 view units).
- Tolerance in view units goes in (the panel works it out from `SNAP_PIXELS` and the
  resolution), so `snap()` needs no map.
- **Tests (node):** a corner beats a nearer point on an edge; a point on an edge (projection, the
  fraction); just outside the tolerance → null; no outlines → null; a corner shared by a unit, the
  kinnistu and a stand → `on` has all three; a MultiPolygon and a hole give their own rings and
  keys; the highlighted stand and the same stand from the stands layer give one key.

### T2: Snapping in the line tool (§4.2, §5.2–5.4) · *needs T1* · ✅ done (`241cb2b`), by eye *pending*
> `MapState.snapping` (on by default; kept through scope switches and `clear()`). The panel
> collects outlines from the visible parcel, kinnistu, stands, highlight and matches layers
> (`getFeaturesInExtent`, pointer ± 10 px) and snaps the line tool's clicks, its draft line
> and drags of a line's ends (also the start of the line being drawn). Rings: `snap` on a
> corner, `snap-edge` (radius 7, so it still shows around a dragged point) on an edge, also
> while dragging. Alt is read from each pointer event, and from Alt's keydown/keyup so the
> ring goes away without a move. The checkbox shows only in the line tool for now (the area
> tool doesn't snap until T4), with the tooltip "Alt-klahvi all hoides punkt ei haaku."
> Checks: check 0 errors/warnings, lint clean, 301 tests passed. Svelte MCP autofixer not
> available in this session. Not yet checked by eye by Oliver.
- `MapState`: `snapping` (ticked by default, not stored, not reset by a scope switch).
- `MapPanel.svelte`:
  - the visible outlines near the pointer (§4.1's table; `getFeaturesInExtent` on the sources
    of the visible layers, an extent of the pointer grown by the tolerance);
  - in the line tool, the start and the end are placed at the snapped point, and the draft line
    ends there; dragging a finished line's end snaps too;
  - the ring at the snapped point: the existing `snap` style on a corner, a smaller one on an
    edge (a new `kind`, e.g. `snap-edge`);
  - no snapping while `snapping` is off or Alt is held (`originalEvent.altKey`, for clicks,
    pointer moves and drags);
  - the "Haaku piiridele" checkbox in the "Mõõtmine" box (`CHECKBOX_CLASS`).
- The area tool doesn't snap yet (T4).
- **Tests:** `MapState`: `snapping` defaults on and survives a scope switch. Component
  (`MapPanel.svelte.spec.ts`): the checkbox is shown in the line tool, ticked, and unticking it
  sets `snapping`. The snapping itself is checked by eye (T7): the panel only wires T1's
  function.
- **Checkpoint:** part A is complete here. Note in the done note whether Oliver has checked it by
  eye.

## Part B: closing an area along an outline

### T3: `closeAlong()` and border areas (§6.4, §6.5) · *needs T1* · ✅ done (`d422cb9`)
> `measure.ts`: `closeAlong(points, ring, start, end)` → two `BorderSide`s (corners
> `[lon, lat]`, area, `valid`, `direction` `forward`/`backward` = with or against the ring's
> corner order, from the last drawn point back to the first), the larger first. Both are
> invalid when the drawn line meets the ring other than at its two ends, or crosses itself; a
> side also when it crosses itself or has fewer than 3 corners. `makeBorderArea(id, drawn,
> border)` builds the area; `AreaBorder` holds the outline's `name` (for T6's tooltip), the
> ring copy (view coordinates, like `Outline.ring`), `direction`, `start`/`end` positions and
> `drawn`. New handle `{ kind: 'border', id, index }` for drawn points only; an `area` handle
> on a border area gives null. Not in the spec: a dragged border area is also invalid when its
> line would cross the ring (§6.2's rule), not only when it crosses itself. 14 new tests;
> check 0 errors, lint clean, 315 tests passed.
- `map/measure.ts`:
  - `closeAlong(points, ring, start, end)` → the two sides (corners in `[lon, lat]`, area,
    validity), the larger first. `start` and `end` are the `BorderPosition`s of the first and
    last drawn point on that ring. The outline's corners between them are copied in, one way
    round for each side;
  - `AreaMeasurement.border` (optional): the ring copy, the direction, how many points were
    drawn. `makeArea` stays for ordinary areas; a border area's `sides` holds only the drawn
    sides (the labelled ones, §6.4);
  - `movePoint` for border areas: a drawn corner moves freely; an end slides to the nearest point
    of the ring copy; the shape is computed again; `valid` false when it crosses itself. The
    corners along the outline have no handle (a new `PointHandle` only for the drawn points).
- **Tests (node):** a square ring with a straight cut through the middle → two sides, each half,
  adding up to the ring's area; a cut with a bend; both ends on the same edge; an end on a
  corner; ends on a hole's ring; a line outside the ring (both sides valid, one containing the
  whole ring); a line crossing the ring between its ends → both sides invalid. `movePoint`: an
  end slides along the ring, even when dragged far from it; a drawn corner moves; a crossing
  move gives `valid: false`; ends sliding past each other flip the side (accepted, §6.5).

### T4: Snapping in the area tool (§6.1) · *needs T2* · ✅ done (`2bb8f84`)
> The area tool snaps its clicks, its draft side (and the ring before the first click) and
> the drags of every measuring point, as T2 does for lines; closing on the first point is
> checked first and draws its own ring. `addAreaPoint(point, on)` keeps the first point's
> positions in `MapState.areaStartOn`, cleared with that point (undo, cancel, closing,
> another tool, a scope switch). Not in the spec: `dragTo(point, on)` carries the snapped
> positions, so dragging the first point of the area being drawn updates `areaStartOn`.
> "Haaku piiridele" now shows in both measuring tools. 2 new tests; check 0 errors/warnings,
> lint clean, 317 tests passed. Svelte MCP autofixer not available in this session.
- `MapPanel.svelte`: the area tool's clicks, its draft side and the drags of area corners
  (finished ordinary areas and the area being drawn) use the snapped point, as T2 does for
  lines. Closing on the first point (`closesArea`) is checked first and is unchanged.
- The snapped point's `on` positions go with it to `MapState` (`addAreaPoint(point, on)`); the
  state keeps the first point's positions. Nothing uses them yet.
- **Tests:** `MapState` keeps the first point's positions and forgets them on undo of that point,
  cancel, and a scope switch.

### T5: Ending along an outline and choosing a side, in `MapState` (§6.2, §6.3) · *needs T3, T4* · ✅ done (`61e258c`)
> `addAreaPoint(point, on, outlines)` returns true or the refusal (`full`, `choosing`,
> `sides`, `border`) and follows §6.2's order: a point equal to the first closes as
> `closeArea()`; an end whose `on` shares a key with `areaStartOn` (and whose ring the
> panel passed) starts `areaChoice` (`points`: the line with its end, `options` with ring
> copies, positions and both sides, smallest first, `chosen`); else a corner. `areaPoints`
> keeps the line without its end while choosing. `setChoiceOutline`, `chooseSide(i)`
> (refused for an invalid side or full areas), `continueDrawing`, and `undoAreaPoint` /
> `cancelArea` / `setTool` / scope switch drop the choice. Decided here (not in the spec):
> of several shared outlines, those the line would cross are left out of `options`; the
> click is refused (`border`) only when it crosses them all. While choosing, the line's
> corners can't be dragged and `closeArea` is refused. The panel doesn't pass the rings
> yet (T6), so it never starts a choice. 12 new tests; check 0 errors/warnings, lint
> clean, 329 tests passed.
> Fix after Oliver's try: after "Jätka joonistamist" the line is drawn freely
> (`canEndAlongOutline` false), so a click on the outline is a corner and the area closes
> on its first point. Before, every such click was refused ("Joon ei tohi piiri
> ületada."): the continued end already touched the outline. Undoing below that point
> allows ending along the outline again.
- `MapState`:
  - a click (`addAreaPoint`) follows §6.2's order: on the first point → close as today; on an
    outline shared with the first point → end the line and start choosing; else a corner as
    today;
  - when the line would cross the outline or itself (both sides invalid), refuse: return false
    with the reason, and the panel shows "Joon ei tohi piiri ületada.";
  - `areaChoice`: the two sides, the shared outlines and the chosen one (default the one
    enclosing the smallest area, §9.1); `setChoiceOutline(key)` computes the sides again;
  - `chooseSide(i)` → a border area (refused when `MAX_AREAS` are full, as today);
    `continueDrawing()` (keeps the last point); `undoAreaPoint()` and `cancelArea()` also work
    while choosing; `setTool` and a scope switch drop the choice.
  - The outline rings: the panel gives the state the ring of each shared outline when the line
    ends (only the panel has the features); the state keeps copies.
- **Tests (node, `state.spec.ts`):** §6.2's order (the first point wins over a shared outline); a
  two-point straight cut starts choosing; a refused crossing line adds no point; the default
  outline is the smallest; switching the outline gives other sides; pick → one more area, choice
  gone; continue → drawing with all points; undo → drawing without the last point; cancel →
  nothing; `MAX_AREAS` full → picking refused; a border area stays when `standsVisible` is
  turned off; a scope switch clears it.

### T6: The choice and border areas on the map (§6.2, §6.3, §6.5) · *needs T5* · ✅ done (`ed62b80`)
> The panel passes the rings of the outlines a click snapped onto (`outlinesNear` around
> the snapped point, ± `ON_OUTLINE`), so a line can end along an outline. While choosing:
> both sides in the draft layer, dashed, labelled "1 · …" and "2 · …" like their buttons,
> the one under the pointer filled stronger (an invalid side red); a click or tap inside a
> side picks it (the smaller first, when one holds the other), elsewhere nothing; the
> pointer cursor over a side. The box: "Vali, kumb pool jääb alaks.", "Piir:" (a `select`,
> only with several options), "Pool 1 · …" / "Pool 2 · …" (disabled when invalid), "Jätka
> joonistamist" (tooltip "Joonista edasi, viimane punkt jääb"), "Võta tagasi", "Katkesta";
> Backspace and Escape as §6.3. The drawn line shows with its end, not grabbable. The
> hint of §6.2 replaces the others while the first point lies on an outline. The red
> "Joon ei tohi piiri ületada." stays until the next click, undo, cancel or tool change
> (the crossing-sides text still follows the pointer). While the pointer would end the
> line on the outline, the draft has no straight-back preview fill. Border areas: `border`
> handles on the drawn points only, ends not snapped while dragged (they slide), the list
> row's tooltip. 3 new component tests (two click the parcel's edges at computed pixels);
> check 0 errors/warnings, lint clean, 332 tests passed. Svelte MCP autofixer not
> available in this session.
- `MapPanel.svelte`:
  - while choosing: both sides drawn with their area labels, the side under the pointer filled
    stronger; a click inside a side calls `chooseSide`, a click elsewhere does nothing;
  - the "Mõõtmine" box: the hints of §6.2 and §6.3, the buttons "Pool 1 · … ha" and "Pool 2 · …
    ha" (in the chosen unit, `formatArea`), "Jätka joonistamist", "Võta tagasi", "Katkesta"; the
    "Piir:" switch, only with several shared outlines; the red "Joon ei tohi piiri ületada.";
  - Backspace and Escape while choosing as §6.3 says;
  - border areas: length labels only on the drawn sides, handles only on the drawn points, the
    list row's tooltip "Suletud piiri mööda: <name>".
- **Tests (component):** after ending a line (driven through the state), the two side buttons
  show the areas and picking one adds a list row; "Piir:" only with two shared outlines; the red
  text after a refused crossing line; the row's tooltip.

## Finish

### T7: Docs and checks (§8) · ✅ done (commit below), manual run *pending*
> CLAUDE.md: the `MapState` description mentions the measuring tools, snapping and border
> areas, and where the geometry and the snapping live. Checks: backend 666 passed, 15
> skipped (Postgres variants, no `TEST_DATABASE_URL`; the DB layer didn't change), ruff
> clean; frontend check 0 errors/warnings, lint clean, 332 tests passed. The manual run
> couldn't be done in this session (no browser to drive), so every item is *pending*:
> - a unit with stands: line snaps to a unit corner and a stand edge, rings; unticking
>   "Eraldised" stops stand snapping; Alt and the checkbox stop it everywhere: *pending*
> - a straight cut and a cut with a bend across a stand, sides adding up to about
>   `area_ha`; picking one gives a list row; its ends slide along the border: *pending*
> - a kinnistu with a stand edge on a unit edge: the "Piir:" switch changes the sides:
>   *pending*
> - touch (device mode): tapping a side picks it: *pending*
> - by eye (Oliver): the two rings, the sides' fills, the wording: *pending*
- CLAUDE.md: the `MapState` description mentions the measuring tools with snapping and border
  areas.
- Run the frontend checks from the README "Checks" section (the backend doesn't change; run its
  block too, to be sure nothing else broke).
- Manual run in the browser (`npm run dev` with the backend; needs `backend/.env` with
  `ANTHROPIC_API_KEY` to put a unit on the map through the chat), and note the outcome here; if
  it can't run, write "*pending*":
  - a unit with stands: the line snaps to a unit corner and to a stand edge, both rings shown;
    unticking "Eraldised" stops snapping to stands; Alt and the checkbox stop it everywhere;
  - a straight cut and a cut with a bend across a stand: the two sides add up to about the
    stand's area (compare the popup's `area_ha`; it differs slightly); picking one gives a list
    row; dragging its ends slides them along the border;
  - a kinnistu where a stand edge lies on the unit edge: the "Piir:" switch changes the sides;
  - touch: the browser's device mode, tapping a side to pick it;
  - by eye (Oliver): the two rings, the sides' fills, the wording.
