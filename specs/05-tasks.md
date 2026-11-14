# Spec 05 tasks

> Work breakdown of [05-ui-improvements.md](05-ui-improvements.md). Each task is small enough to do,
> test and commit on its own. "§" refers to sections of the spec. Order follows the dependencies.
> Each task's tests must pass before it counts as done; the full check list runs in T15.

## Decisions (agreed with Oliver)

- **Map popup without the model:** clicking a stand shows its composition in the popup, fetched
  from a new backend endpoint that runs the `get_stand_composition` tool directly. There is no
  model call and no prefilled question in the message box, so the draft text stays local to
  `ChatInput`. This replaces the "Küsi koosseisu" button in spec §5.
- **Crane mascot:** drawn in code as a pixel grid (SVG `rect`s), about 32×32 px, as a Svelte
  component. Two states: *idle* is subtle (a blink or breathing), and *working* is one looping
  animation while a reply streams.
- **Header:** a deep forest-green bar with light title text. "Uus vestlus" is a bright or light
  accent button.
- **No extra UX features** beyond the §8 list for now.

---

## Backend

### T1: Stand feature properties (§3)
- `list_forest_stands` and `get_stand_composition` map features carry `stand`,
  `main_species_code`, `main_species` and `area_ha` (2 decimals). `main_species` comes from
  `kl_puuliik`, falls back to the raw code, and is `null` if missing.
- Add `peapuuliik_kood` and `pindala` to `STAND_FIELDS` if they are missing.
- `model_result` stays unchanged.
- **Purpose:** the frontend needs these values for the species colours, the legend (T4) and the popup
  header (T5).
- **Tests:** map-update features have exactly these four properties, for both tools and for
  `GET /api/map/stands/{id}`.

### T2: Citations and the `source` SSE event (§9 backend)
- `Citation(source, detail)` dataclass in `tools/base.py`, and `ToolOutput.citation`.
- Set it in the three tools for found results only, with the texts and date formats from §9.
  `list_forest_stands` gives `inventeeritud <first>–<last>`, or a single year when they are equal.
- The loop yields `source` right after the tool's `map` event, in `tool_use` order. Model input is
  unchanged.
- **Tests:** one citation test per tool, including the equal-years case and no citation on
  error/not-found. Add a loop test for the event order `status` → `map` → `source`.

### T3: System prompt (§6, §9)
- The stand table's first column header is exactly "Eraldis", and its cells hold the bare stand
  name exactly as the tool returned it (needed by T7).
- Sources are shown by the app. The model still names source and date, in one short sentence,
  with no sources section.
- **Tests:** update any prompt wording assertions.

---

## Frontend: map

### T4: Species colours, legend, new highlight (§4) · *needs T1*
- `frontend/src/lib/map/species.ts` holds `speciesGroup(code)`, the group list (label, colour) and
  a pure `legendRows(features)` (groups present, sorted by total area, Estonian number format).
- Stands layer style: fill by group at 45 % opacity, darker 1 px outline.
- Highlight: no fill, 4 px `#dc2626` on a 7 px white halo, label always shown.
- Legend under the "Eraldised" checkbox, shown only while stands are visible.
- **Tests:** every `kl_puuliik` fixture code maps to a group, and unknown or `null` codes map to
  `unknown`. Also test `legendRows` ordering, summing and formatting ("505,55 ha").

### T5: Map popup with stand composition (replaces §5) · *needs T1*
**Backend:** `GET /api/map/stands/{cadastral_id}/{stand}` in `api/map.py`.
- It runs `stand_composition.run` directly, with no model call, like the existing stands endpoint.
- It returns the composition result: `stand`, `area_ha`, `mean_age`, `inventory_date`, and
  `storeys` with formula and species rows.
- Errors:
  - invalid id or stand → 422;
  - not found → 404;
  - `ambiguous_stand` → 409;
  - service down → 503, with Estonian messages.
- It logs the same way as the stands endpoint.

**Frontend:**
- **Opening:** an OpenLayers `Overlay` popup next to the click on the stands or highlight layer.
  - The topmost feature wins (highlight first).
  - Hit tolerance is 4 px, and the cursor is a pointer over stands.
  - The parcel layer is not clickable.
- **Content:**
  - right away: the bold stand name and "mänd · 1,10 ha" from the feature properties (T1), with
    `null` parts left out;
  - after the fetch: per storey, the formula (e.g. `7MA3KU+KS`) and a compact species list
    (species, share %, age, height).
  - A short loading state shows while fetching, and a one-line error if the request fails. The name
    and area stay visible.
- **Closing:** ✕, Escape or a click elsewhere closes it, and only one popup is open at a time.
  Closing or opening another popup aborts the running request.
- **Tests:**
  - backend endpoint: found, invalid input, not found, ambiguous and service down;
  - frontend: a unit test of the pure function that builds the popup content from feature
    properties plus the composition.
  - The click itself is checked manually in T15.

---

## Frontend: answers

### T6: Table enhancement and long tables (§7)
- `enhanceTables(container, options)` runs from an attachment on `Message.svelte`'s prose
  container and re-runs when the HTML changes.
- Every table is wrapped in an `overflow-x: auto` div.
- Tables with more than 10 body rows are collapsed once the message is complete, never while it
  streams. The button reads "Näita kõiki (N)" or "Näita vähem". The expanded state is kept per table
  index in the component.
- **Tests (`*.svelte.spec.ts`):** a 60-row table collapses to 10 with the right text, expands, and
  stays expanded across a re-render. A table is not collapsed while streaming.

### T7: Stand names in answers → map (§6) · *needs T3, T6*
- `DisplayMessage.standsParcel`, set in `send()` from a `map` event with `layer: "stands"`.
- `enhanceTables` turns cells into links only when all of these hold: the first header starts
  with `eraldis`, the cell is in the first column, its text exactly matches a loaded stand name, and
  `chat.map.cadastralId === message.standsParcel`. Each link is a
  `<button class="stand-link" data-stand>` and one delegated click listener handles them all.
- `MapState.focusStand(name)` highlights all features with that name, sets `fitTarget = "stand"`
  and calls `show()`.
- **Tests:** only first-column cells become links, and a "4" in the area column stays plain. Links
  vanish when the parcel changes. `focusStand` unit tests cover a duplicate name (two features) and
  an unknown name (no-op).

### T8: Sources line (§9 frontend) · *needs T2*
- `ChatEvent` gets a `source` variant, and `api.ts` parses it.
- `DisplayMessage.sources` is grouped by source, with details deduplicated in arrival order. It is
  not sent in the history.
- A small grey "Allikad: …" line sits under the answer (and under the error). It appears with the
  first `source` event.
- **Tests:** `api.ts` parsing, store grouping and deduplication, and the history excluding sources.

### T9: "Proovi uuesti" (§10)
- `streamChat` is injectable in `ChatStore`, the same way `fetchStands` is in `MapState`.
- The button shows on the last assistant message that has an `error`, not one stopped with "Peata",
  and only while idle. It also shows for request errors from `api.ts`.
- A click removes the failed pair and re-sends the same text. The map state is kept.
- **Tests:** a store test with a fake `streamChat`: error → retry → one user message and a fresh
  answer. A second test covers a non-2xx request error.

---

## Frontend: visual (§8)

### T10: Crane mascot
- A `Crane.svelte` pixel-art common crane (grey body, black and white neck, red crown), drawn with
  SVG `rect`s and `shape-rendering: crispEdges`.
- Placed above the input on the left side.
- *Idle:* an occasional blink or breathing. *Working:* while `chat` is streaming, one looping
  animation, e.g. a head bob or peck.
- Respects `prefers-reduced-motion` with a static pose. It is decorative only (`aria-hidden`).

### T11: Header makeover
- A deep forest-green background that differs clearly from the main section, with a stronger title.
- "Uus vestlus" becomes a clear accent button with good contrast and hover and focus states.

### T12: Messages polish
- Small refinements, not a redesign: spacing, bubble styling, typography and table styling. Must
  fit with T6–T9 (table button, stand links, sources line, retry button), so it is best done after
  them.

### T13: Input area polish
- Refine the input box and its buttons (send, "Peata", "Näita kaardil"): radius, focus ring,
  shadow, and hover and disabled states. Leave room for the crane (T10).

### T14: Smooth map panel open/close
- The map panel slides in from the side when it opens and slides out when it closes. The
  OpenLayers map calls `updateSize()` once the animation finishes.
- Respects `prefers-reduced-motion`. Narrow-screen behaviour stays functionally the same.

---

## Wrap-up

### T15: Checks and manual end-to-end (§11 steps 8–9)
- `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .`, `npm run check`,
  `npm run lint` and `npm test`. Run the Svelte autofixer on changed `.svelte` / `.svelte.ts` files.
- The manual browser run-through from §11 step 9, with the popup step now reading: "click a stand
  on the map → popup shows name, species, area and composition; no chat message is sent". It also
  covers every §8 item.
- Settle the §13 decisions: final colours, the 10-row limit, and keeping the prompt's source
  sentence.

## Dependency overview

```
T1 ──> T4, T5
T2 ──> T8
T3 ─┐
T6 ─┴─> T7
T9, T10, T11, T13, T14 independent
T12 best after T6–T9 · T15 last
```
