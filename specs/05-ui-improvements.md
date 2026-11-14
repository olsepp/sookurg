# Spec 05: UI improvements: chat and map working together

> Fifth step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Builds on
> [spec 03](03-forest-stands.md) and [spec 04](04-map.md).
> Goal: the chat and the map work as one: a stand on the map can be asked about, a stand in an
> answer can be shown on the map, stands are coloured by main species, long tables stay readable,
> every answer shows where its data came from, and a failed answer can be retried with one click.
> §8 lists visual improvements described by Oliver; they are part of this spec.

## 1. Goal

The user has asked about 21401:001:0123 and its stands, and opened the map.
- The stands are coloured by main species (pine, spruce, birch, …), with a legend of the species
  present on this parcel.
- Clicking a stand on the map shows a small popup next to it with its name, main species, area
  and species composition, fetched straight from the forest register without a model call.
- In the bot's stand table, the stand names are links: clicking "SJ286-14" opens the map (if
  closed), highlights the stand and zooms to it.
- The 60-row stand table shows its first 10 rows, with "Näita kõiki (60)" to expand.
- Under the answer: "Allikad: Maa- ja Ruumiamet, katastriregister (muudetud 17.10.2026) ·
  Keskkonnaagentuur, metsaregister (inventeeritud 2012–2022)".
- If an answer fails ("Keelemudeli teenus andis vea."), a "Proovi uuesti" button sends the same
  question again.

## 2. Scope

### In
- Stand features carry `main_species_code`, `main_species` and `area_ha` (§3).
- Species colours and legend (§4).
- Map click → popup with the stand's composition, no model call (§5).
- Clickable stand names in answer tables → highlight on the map (§6).
- Long tables: horizontal scroll and collapse (§7).
- `source` SSE event and the sources line under an answer (§9).
- "Proovi uuesti" after a failed answer (§10).
- The items Oliver lists in §8.

### Out
- Narrow-screen / phone layout changes (the spec 04 behaviour stays as it is).
- Search by address or place name; clicking the map **outside** a known parcel to find one.
- Docker / deployment.
- New data (restrictions, forest notifications).

## 3. Stand feature properties (backend)

`list_forest_stands` (and so `GET /api/map/stands/{id}`, which reuses it) and
`get_stand_composition` add three properties to every stand feature. Spec 04 §3 ("no other
properties") is changed accordingly:

| Property | Source | Example |
| --- | --- | --- |
| `stand` | as today | `"SJ286-14"`, `"4"` |
| `main_species_code` | `peapuuliik_kood` as is | `"MA"` (`null` if missing) |
| `main_species` | `kl_puuliik` name, raw code if unknown | `"mänd"` (`null` if missing) |
| `area_ha` | `pindala`, 2 decimals | `1.1` |

For `get_stand_composition`, add `peapuuliik_kood` and `pindala` to `STAND_FIELDS` if they aren't
there. Nothing of this goes into `model_result` beyond what is already there. Tests: the map update
features have exactly these four properties.

## 4. Species colours and legend

### Colours
One fill colour per main species group, defined once in `frontend/src/lib/map/species.ts`
(`speciesGroup(code) -> SpeciesGroup` and the group list with label and colour):

| Group | Codes | Legend label | Fill (RGB) |
| --- | --- | --- | --- |
| pine | `MA` | mänd | `#e08a2c` |
| spruce | `KU` | kuusk | `#1f6f43` |
| birch | `KS` | kask | `#9bc53d` |
| aspen | `HB` | haab | `#4fa3c7` |
| black alder | `LM` | sanglepp | `#7b5ea7` |
| grey alder | `LV` | hall lepp | `#c3a6e0` |
| other conifers | `NU`, `LH`, `SD`, `TS`, `TO`, `JP`, `KD` | muu okaspuu | `#5b7f2a` |
| other broadleaves | every other known code | muu lehtpuu | `#b8a98c` |
| unknown | `null` or a code not in the list | teadmata | `#d6d3d1` |

- Fill at 45 % opacity, outline 1 px in the same colour darkened (or `#44403c` at 60 %), so stand
  borders stay visible on both basemaps.
- The colours may be adjusted for contrast against the basemaps during the visual check; keep the
  table, `species.ts` and the legend in sync. Keep them clearly apart from the highlight (below).
- Unit test: every code in the `kl_puuliik` fixture maps to a group; unknown codes → `unknown`.

### Highlight
The amber highlight from spec 04 would clash with the pine colour. Change it to: no extra fill, a
4 px red outline (`#dc2626`) on a 7 px white halo, label always shown.

### Legend
- Shown in the map's control box under the "Eraldised" checkbox, only while stands are visible.
- Lists only the groups present in the current stands, ordered by their total area (largest first),
  each with a colour swatch, label and area: "mänd 505,55 ha". Area in Estonian number format
  (decimal comma). Computed from the features' `area_ha` (a pure function with a unit test).
- At most 9 rows (the number of groups), so no scrolling.

## 5. Map click → stand popup

Showing a stand's composition is a plain register lookup, so it does not go through the model.

### Backend
- `GET /api/map/stands/{cadastral_id}/{stand}` in `api/map.py` runs the `get_stand_composition`
  tool directly (no model call), like the stands endpoint. It returns the composition result:
  `stand`, `area_ha`, `mean_age`, `inventory_date`, and `storeys` with formula and species rows.
- Errors, with Estonian messages:
  - invalid id or stand → 422;
  - not found → 404;
  - `ambiguous_stand` → 409;
  - service down → 503.
- It logs like the stands endpoint.

### Frontend
- **Opening:** clicking (or tapping) a stand feature on the stands layer or the highlight layer
  opens an OpenLayers `Overlay` popup at the click point.
  - With overlapping features, use the topmost (highlight first, then stands). Hit tolerance is
    4 px.
  - The cursor is a pointer over stands.
- **Closing:** clicking elsewhere on the map, pressing Escape or ✕ in the popup closes it. Only one
  popup is open at a time.
- **Content:**
  - right away: the **stand name** in bold, then "mänd · 1,10 ha" (`main_species` and `area_ha`;
    leave out what is `null`);
  - after the fetch: per storey, the composition formula (e.g. `7MA3KU+KS`) and a compact species
    list (species, share %, age, height);
  - a short loading state while fetching, and a one-line error if it fails. The name and area stay
    visible.
- Closing the popup or opening another one aborts the running request.
- The parcel layer is not clickable (no popup) in this spec.
- The message box is not touched: the draft text stays local to `ChatInput`.

## 6. Stand names in answers → map

### Which cells become links
After an assistant message is rendered (spec 01 Markdown + DOMPurify), enhance its tables in the
DOM (an attachment on the prose container that re-runs when the HTML changes):
- Only tables whose **first header cell** text, trimmed and lower-cased, starts with `eraldis`
  (covers "Eraldis", "Eraldise nr").
- Only the **first column** of those tables. This matters: private stands are plain numbers ("4"),
  and the same digits appear in other columns (areas, ages).
- Only cells whose trimmed text exactly equals a `stand` name in the stands of the **parcel this
  message is about** (below). Other cells stay plain text.
- A link cell gets its text wrapped in a `<button type="button" class="stand-link"
  data-stand="SJ286-14">` (styled as an underlined emerald link). Clicks are handled by one listener
  on the container (event delegation), so re-renders during streaming need no re-binding.

### Which parcel a message is about
- Add `standsParcel?: string` to `DisplayMessage`. In `ChatStore.send()`, when a `map` event with
  `layer: "stands"` arrives during that reply, set `reply.standsParcel = event.cadastral_id`.
- A message's table cells are links only while `chat.map.cadastralId === message.standsParcel` and
  the map state has the stands loaded. When the user moves on to another parcel, the older answers'
  links turn back into plain text (reactively), so a click can never highlight a stand of the wrong
  parcel. Accepted limitation: no links for older parcels.

### On click
`MapState.focusStand(name)`:
- Find all stand features with `properties.stand === name` (a duplicate name gives two; highlight
  both).
- Set `highlight = { name, geojson }`, `fitTarget = "stand"`, open the panel (`show()`).
- Nothing found (shouldn't happen given the rules above): do nothing.

### System prompt
Make the stand table format explicit (it is relied on now): the first column header is exactly
"Eraldis", and its cells contain the stand name exactly as the tool returned it (e.g. "SJ286-14" or
"4"), with no extra text or formatting.

## 7. Long tables

Applies to every table in an assistant answer, by the same enhancement pass as §6:
- Wrap each table in a `div` with `overflow-x: auto`, so wide tables scroll sideways inside the
  chat column instead of overflowing it.
- If a table has more than **10 body rows**, hide rows 11+ and add a button under it: "Näita kõiki
  (60)"; when expanded: "Näita vähem". The state is kept per message and table index (in the
  component, e.g. a `Set` of expanded table indexes), so it survives re-renders while the answer
  streams.
- While the answer is still streaming, don't collapse (the table is still growing); apply the rule
  when the message is complete.

## 8. Visual improvements

> Treat each item as part of this spec. If an item is unclear or conflicts with
> another section, ask before guessing.

- We should have a small pixelated character of common crane animal above the input area, on the left side. Similar to claude where it has orange octabus. It should have a small animation when request is being worked on that indicates the model is thinking or doing some actions.
- Header should be improved to me more visually appealing. New chat button("Uus vestlus") should stand out more. Also title text in the header should standout more. header should use a different color than the main section bg. 
- Messages UI should look more premium, probably no big changes are needed to improve the UX and premium feeling.
- User input area and buttons near it need a small make over to also feel premium, no need for big changes probably.
- When the map opens in the UI the section should slide out smoothly, currently it just appears, doesnt feel smooth. 
- Any suggestions about how to improve the UX and the premium feeling for user are welcome.

In case of any questions or confusion, ask questions immediately instead of guessing.

## 9. Sources line

### Backend
- New `Citation` dataclass in `tools/base.py`: `source: str`, `detail: str | None` (Estonian, e.g.
  "muudetud 17.10.2026", "inventeeritud 2012–2022"). `ToolOutput.citation: Citation | None`.
- Set by the tools for found results only (not for errors, invalid input or not found):
  - `get_cadastral_unit`: "Maa- ja Ruumiamet, katastriregister", `muudetud <last_changed>`.
  - `list_forest_stands`: "Keskkonnaagentuur, metsaregister", `inventeeritud <first>–<last>` from
    the oldest and newest inventory year, or `inventeeritud <year>` when they are equal.
  - `get_stand_composition`: "Keskkonnaagentuur, metsaregister", `inventeeritud <inventory_date>`.
  - Dates as `DD.MM.YYYY`; years as `YYYY`.
- New SSE event `source` with `{"source": "...", "detail": "..."}`, yielded by the loop right after
  the tool's `map` event (if any), in `tool_use` order. Model input unchanged.
- Tests: one per tool for the citation; loop test for the event order (`status`, `map`, `source`).

### Frontend
- `ChatEvent` gets `{ type: 'source'; source: string; detail: string | null }`; `api.ts` parses it.
- `DisplayMessage.sources: { source: string; details: string[] }[]`: grouped by `source`, each
  detail kept once, in arrival order.
- Under the answer text (and under the error, if any), a small grey line:
  "Allikad: Maa- ja Ruumiamet, katastriregister (muudetud 17.10.2026) · Keskkonnaagentuur,
  metsaregister (inventeeritud 2012–2022; inventeeritud 01.01.2012)". Shown as soon as the first
  `source` event arrives. Not part of the history sent to the backend.

### System prompt
The app now shows the sources under each answer. Keep naming the source and data date in the text
when giving parcel or stand data (spec 02/03 rules), but say it in one short sentence; no separate
sources section.

## 10. "Proovi uuesti"

- Shown under the error box of the **last** assistant message when it has an `error` (not when it
  was stopped with "Peata"), and only while nothing is streaming.
- Clicking it removes that failed user/assistant pair from `messages` and calls `send()` with the
  same user text. Map state stays as it is.
- Also for request errors from `api.ts` (backend down, non-2xx).
- Unit test in `store` with a fake `streamChat`: error → retry → one user message, a fresh answer.
  (Make `streamChat` injectable in `ChatStore` the same way `fetchStands` is in `MapState`.)

## 11. Implementation steps

1. **Backend: feature properties** (§3) and **citations + `source` event** (§9), with tests.
2. **System prompt** (§6 table format, §9 sources sentence).
3. **Frontend: species colours, legend, new highlight style** (§4).
   *Check:* unit tests for `speciesGroup` and the legend areas.
4. **Backend endpoint and frontend stand popup** (§5).
5. **Frontend: table enhancement** (§6, §7): one function `enhanceTables(container, options)` used
   by an attachment in `Message.svelte`.
   *Check:* `*.svelte.spec.ts` browser tests (they run in Chromium): only first-column cells of
   "Eraldis" tables become links; a "4" in the area column stays plain; links vanish when the
   parcel changes; a 60-row table collapses to 10 with the right button text, expands, and stays
   expanded across a re-render.
6. **Frontend: sources line** (§9) and **"Proovi uuesti"** (§10).
7. **§8 items.**
8. **Checks:** `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .`,
   `npm run check`, `npm run lint`, `npm test`; svelte-autofixer on changed `.svelte` /
   `.svelte.ts` files if the Svelte MCP is available.
9. **Manual end-to-end** in a browser (as in spec 04 step 8; Playwright screenshots if no browser):
   - "Räägi katastriüksusest 21401:001:0123" → sources line with the cadastre and its date
   - "Millised eraldised seal on?" → collapsed table (10 of 60), names are links; open the map →
     coloured stands, legend with mänd and kask
   - click "SJ286-14" in the table → map highlights and zooms to it
   - click a stand on the map → popup with name, species, area and composition; no chat message
   - "Räägi katastriüksusest 10501:001:0003" and its stands → the old table's links are plain text
   - stop the backend, ask something → error + "Proovi uuesti"; start it again, retry → answer
   - every §8 item

## 12. Definition of done

- Stands are coloured by main species with a legend of what is on the parcel; the highlight stands
  out from every species colour.
- A stand clicked on the map shows its composition in a popup, without a model call; a stand name
  clicked in an answer is shown on the map. Neither ever points at a stand of the wrong parcel.
- Long tables scroll sideways and collapse to 10 rows.
- Every answer built on tool data shows its sources and data dates under it.
- A failed answer can be retried with one click.
- All §8 items are done or explicitly agreed to be dropped.
- All checks in step 8 pass; no test calls the real API or the live services.

## 13. Decisions to make during implementation

- Final colour values after seeing them on both basemaps (§4).
- Whether 10 rows is the right collapse limit for the stand table (§7).
- Whether the sources line makes the model's own source sentence redundant enough to drop from the
  prompt (§9). Keep it for now.
