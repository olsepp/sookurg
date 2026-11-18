# Spec 10: Snapping and closing areas along a border

> Tenth step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Builds on the map's
> measuring tools (commits 7f04b07 and 4c0ed5d; they have no spec of their own). Two parts:
> **A.** measuring points snap to the corners and edges of the outlines shown on the map (§5);
> **B.** an area can be closed along an outline: a drawn line cuts a shape, such as a stand,
> and the user picks which side becomes the area (§6). Part A can ship on its own.
> Goal: a forest owner measures from a boundary corner without having to hit it exactly, and
> gets the area of one part of a stand cut by a planned line.

## 1. Goal

Oliver looks at a unit with its stands shown.

- **Line tool.** He clicks near the unit's corner: the start lands exactly on the corner. He
  clicks near a stand's edge: the end lands on the edge. The length is between those two points.
- **Area tool.** He plans to cut a stand in two. He clicks on its edge (the point snaps), once in
  the middle of the stand, then on the opposite edge. The map shows the stand's two parts with
  their areas, "≈ 1,24 ha" and "≈ 0,81 ha". He clicks the northern one, and it becomes an area
  in the list, like any other.
- He unticks "Eraldised": clicks now snap only to the unit outline and the kinnistu boundary.

## 2. Scope

### In
- Snapping in the line tool (part A) and the area tool (part B), for clicks and drags, to the
  outlines that are visible (§4).
- A "Haaku piiridele" checkbox, and Alt held down, to place a point without snapping (§5.4).
- Closing an area along an outline and picking one of its two sides (§6).

### Out
- **GPS** (discussed 2026-11-18): a later spec places points from the phone's location, snapping
  by the reported accuracy in metres instead of pixels.
- Snapping to the protection layer, to the basemap, or to other measurements' points.
- Changing stand or cadastral data: the result is only a measured shape.
- Holes of the outline inside the result: they count as part of the area (§6.4).
- Saving measurements, showing them to the bot, exporting them.

## 3. Terms

| Term in code | Estonian (UI) | What it is |
| --- | --- | --- |
| outline | piir | one ring of a visible polygon: a unit, the kinnistu boundary, a stand. Outer rings and holes alike; each part of a multipolygon has its own rings |
| snap | haakumine | moving a placed point onto the nearest corner or edge of an outline |
| border area | piiri mööda suletud ala | an area whose drawn line starts and ends on one outline and is closed along it |
| side | pool | one of the two shapes that the drawn line and the outline make |

## 4. Outlines

### 4.1 Which ones
An outline is a snap target while its layer is shown:

| Layer | Shown when | Key | Name in the UI |
| --- | --- | --- | --- |
| unit outlines (`parcel`) | "Katastriüksus(ed)" ticked | `unit:<cadastral_id>` | "katastriüksus 81501:004:0038" |
| kinnistu boundary (`property`) | "Kinnistu" ticked | `property` | "kinnistu" |
| stands | "Eraldised" ticked and loaded | `stand:<cadastral_id>/<stand>` | "eraldis <stand>" |
| highlighted stand | while shown | as the stand (no duplicate) | as the stand |
| search matches | search scope | `unit:<cadastral_id>` | as a unit |

Each ring gets the suffix `#<polygon>.<ring>` on its key. A stand's `cadastral_id` comes from
`MapState.standUnit()`. The protection layer and the measurements themselves are never targets.

### 4.2 Reading them
Outlines come from the panel's vector sources, and only from features whose extent comes within
the tolerance of the pointer (the sources' spatial index, `getFeaturesInExtent`). That keeps a
kinnistu with hundreds of stands fast on every pointer move.

## 5. Snapping (part A: the line tool)

### 5.1 Rule
A pure function in `measure.ts`: the pointer, the nearby outlines and the tolerance go in, and
the snapped point (or none) comes out.

- **Tolerance:** `SNAP_PIXELS` (10 px, the constant that already closes areas), measured on
  the screen. Zoomed in, the tolerance is fewer metres.
- **Corners first:** the nearest corner within the tolerance. Otherwise, the nearest point on an
  edge within it. Otherwise nothing: the point stays where it was clicked.
- Computed in view coordinates (Web Mercator, like the screen), stored as `[lon, lat]` as today.
- The result also lists **every outline the point lies on** (within 0.1 view units, about 5 cm
  on the ground), each with its position: the edge's index and the fraction along it. A unit
  corner can lie on the unit, the kinnistu and two stands at once. Part B uses this; part A
  ignores it.

### 5.2 Where
In the line tool: the start, the end, and dragging an end of a finished line. The dashed draft
line ends at the snapped point.

### 5.3 Showing it
While a click would snap: a ring at the snapped point (the existing `snap` style) on a corner, a
smaller one on an edge. While dragging, the dragged point sits at the snapped place.

### 5.4 Turning it off
- A checkbox **"Haaku piiridele"** in the "Mõõtmine" box, ticked by default. Kept while the page
  is open, not stored.
- **Alt** held down: no snapping for that click or drag (mouse only; touch uses the checkbox).

## 6. Closing an area along an outline (part B)

### 6.1 Snapping in the area tool
Every corner snaps as in §5, for clicks and drags, including the corners of finished ordinary
areas.

### 6.2 Ending the drawn line
When the first point of the area being drawn snapped onto an outline, the area can also be
closed along that outline. A click is handled in this order:

1. On the first point: the area closes as today.
2. It snaps onto an outline that the first point also lies on: the line ends there and the tool
   moves on to choosing a side (§6.3). This also works with only two points, a straight cut.
3. Otherwise: the next corner, as today.

- **The line must not cross the outline** between its ends, or itself. Such a click is refused
  like a crossing side today, with red text "Joon ei tohi piiri ületada.", and the point is not
  added.
- **Several shared outlines** (a stand edge lying on the unit's edge): the default is the
  outline that encloses the smallest area. A "Piir:" switch in the box lists them by name
  (§4.1); it is shown only when there are several.

The hint while drawing from a snapped first point: "Klõpsa järgmist punkti. Lõpeta samal piiril,
et sulgeda ala piiri mööda."

### 6.3 Choosing a side
- The map shows **both sides**, each with its area label; the side under the pointer has a
  stronger fill.
- The box says "Vali, kumb pool jääb alaks." and has the buttons **"Pool 1 · 1,24 ha"** and
  **"Pool 2 · 0,81 ha"** (the larger is Pool 1), **"Jätka joonistamist"** (back to drawing,
  keeping the last point), **"Võta tagasi"** (Backspace: back to drawing without the last
  point) and **"Katkesta"** (Esc: drop the area).
- A click or tap inside a side picks it. A click anywhere else does nothing.
- The picked side becomes an area. It counts towards `MAX_AREAS` like any other; when the areas
  are full, no new one can be started, as today.

### 6.4 The shape
- The drawn points, then the outline from the last point back to the first, going one way round
  for one side and the other way for the other. The outline's corners on the way are copied
  into the shape.
- Other rings are ignored: a hole inside a side counts towards its area.
- The area is measured as today (on the ground, `areaSquareMeters`). Only the drawn sides get
  length labels, not the many short edges along the outline.
- A side is valid when it doesn't cross itself (`selfCrosses`).

### 6.5 Afterwards
A border area keeps its drawn points, a **copy of the outline ring** and which way round it goes.
So it doesn't depend on the layers: unticking "Eraldised" keeps it as it is.

Dragging its points:
- **A drawn corner between the ends:** moves freely (snapping as in §5); the shape is computed
  again. If it would cross itself, the corner goes back, as today.
- **An end:** slides along its outline, always to the nearest point of the copied ring, whatever
  the distance; nothing else is snapped to. If the ends slide past each other, the area flips
  to the other side: accepted.
- **The corners along the outline:** can't be grabbed.

In the list, the row shows the area as now, with the tooltip "Suletud piiri mööda: eraldis …"
(the outline's name).

It is removed like other areas: by its ✕, by "Eemalda kõik", or when the scope switches.

## 7. Code

The split stays as it is: `measure.ts` holds the pure geometry, `MapState` the rules, and the
panel the screen.

- **`measure.ts`:** `Outline` (key, name, ring, enclosed area), `BorderPosition`, `snap()`,
  `closeAlong()` (the drawn points plus an outline and the two positions give both sides), and an
  optional `border` on `AreaMeasurement` (the ring copy, the direction, which points were drawn).
  `movePoint` handles border areas (§6.5). Tested in node.
- **`state.svelte.ts`:** the `snapping` flag; the choosing state of the area tool (its two sides
  and the shared outlines); methods to end along an outline, pick a side, continue, undo and
  cancel. Points come in from the panel already snapped, with their `BorderPosition`s: only the
  panel knows the screen.
- **`MapPanel.svelte`:** collects the outlines near the pointer (§4.2), calls `snap()`, draws the
  ring and the two sides, and handles Alt and clicks inside a side.

## 8. Tests and docs

- **`measure.spec.ts`:** `snap()`: a corner wins over a nearer point on an edge, the point on an
  edge, outside the tolerance, a point on several outlines, no outlines. `closeAlong()`: both
  sides; for a line inside the ring, the two sides add up to the ring's area; ends on the same
  edge; an end on a corner; ends on a hole's ring; a line outside the ring; a crossing line
  refused. `movePoint` on border areas: an end slides along the ring, a drawn corner moves, a
  crossing move goes back.
- **`state.spec.ts`:** the order of §6.2; pick, continue, undo, cancel; `MAX_AREAS`; a border
  area stays when its layer is hidden; a scope switch clears it.
- **`MapPanel.svelte.spec.ts`:** the "Haaku piiridele" checkbox, the side buttons with their
  areas, and the "Piir:" switch only when there are several outlines.
- **Docs:** in CLAUDE.md, the `MapState` description mentions the measuring tools with snapping
  and border areas.
- **Manual run**, noted in the tasks file: on a unit with stands, snap to a corner and to an edge;
  untick "Eraldised" and see snapping stop on stands; a straight cut and a cut with a bend
  across a stand, whose two sides add up to about the stand's area (the register's `area_ha`
  differs slightly); a shared edge in a kinnistu with the "Piir:" switch; touch, in the browser's
  device mode.

## 9. Open questions

Each has a default the implementation follows.

1. **Several shared outlines:** default the smallest plus the "Piir:" switch. Without the
   switch, the user would hide layers to choose.
2. **Side order:** default the larger side is "Pool 1".
3. **Snapping to other measurements' points** (chaining lines): default out (§2), easy to add
   later on top of `snap()`.
4. **Alt as the key to not snap:** on some Linux desktops, Alt and drag moves the window.
   Default Alt; the checkbox works everywhere.
