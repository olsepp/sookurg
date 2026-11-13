# Spec 04: Map panel

> Fourth step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Builds on
> [spec 02](02-cadastral-unit-tool.md) and [spec 03](03-forest-stands.md).
> Data details: [docs/data-notes.md](../docs/data-notes.md) §5 (basemap tiles).
> Goal: once the bot has looked up a parcel, the user can open a map panel on the right (like a
> document panel in ChatGPT or Claude) that shows the parcel and, at the tick of a checkbox, its
> forest stands. The geometry the tools already keep aside goes to the browser as `map` events and
> never to the model.

## 1. Goal

The user asks "Räägi katastriüksusest 21401:001:0123". When the lookup has run, a "Näita kaardil"
button appears next to the message input. Clicking it opens the map panel on the right; the chat
gets narrower. The map is zoomed to the parcel boundary. Ticking "Eraldised" in the map draws the
parcel's 255 stands with their names (SJ286-14) visible when zoomed in; the stands are fetched from
the backend if the bot hasn't fetched them already. After "Mis on eraldise SJ286-14 koosseis?",
that stand is highlighted and the map zooms to it. The panel closes with ✕ and the button brings
it back.

## 2. Scope

### In
- `map` SSE event, emitted by the agent loop after a tool run that returned map data.
- Tools return a structured map update instead of a bare geometry.
- `get_stand_composition` also returns the stand's polygon, so the highlight works on its own.
- `GET /api/map/stands/{cadastral_id}`: stand polygons for the "Eraldised" checkbox, without the model.
- Frontend: "Näita kaardil" button, a closable map side panel (full screen on narrow windows),
  OpenLayers map with Maa- ja Ruumiamet basemaps and an "Eraldised" checkbox, map state per
  conversation.
- Small chat UI updates: empty-state text and example questions now that lookups work.

### Out
- Clicking the map to ask about a stand or parcel (later).
- Several parcels on the map at once, drawing tools, measuring, printing.
- Other map layers (forest notifications, protected areas, …).
- Docker Compose (next step).

## 3. The `map` event

### Contract
New SSE event `map`, data:
```json
{
  "layer": "parcel",
  "cadastral_id": "21401:001:0123",
  "geojson": { "type": "FeatureCollection", "features": [ ... ] },
  "highlight": null
}
```
- `layer`: `"parcel"` (the cadastral unit boundary), `"stands"` (all stand polygons of the parcel)
  or `"stand"` (one stand to highlight).
- `geojson`: a FeatureCollection in EPSG:4326, `[lon, lat]` (as the WFS returns it). Each feature
  has `properties.stand` (the stand name, e.g. `"SJ286-14"` or `"14"`) for `stands` and `stand`;
  `parcel` features have `properties.cadastral_id`. No other properties.
- `highlight`: the stand name for `layer: "stand"`, otherwise `null`.
- The frontend ignores unknown `layer` values and malformed events (same rule as unknown event types).
- `map` is never part of the history sent back to the backend (history stays text-only).

Example sizes: the 255-stand parcel is ~350 KB as one event. That's fine over SSE locally; see §9.

### When it is emitted
In `run_turn`, after all tool calls of one model response have finished and **before** the next
model call: for each tool call in `tool_use` order whose `ToolOutput.map` is not `None`, yield a
`MapEvent`. Tool errors (`is_error`) and not-found results have no map update. The map events go
to the UI only; the `tool_result` content for the model is unchanged.

## 4. Backend changes

### 4.1 `ToolOutput.map` instead of `geometry`
In `tools/base.py`, replace `geometry: dict | None` with `map: MapUpdate | None`:
```python
@dataclass(frozen=True)
class MapUpdate:
    layer: Literal["parcel", "stands", "stand"]
    cadastral_id: str
    geojson: dict          # FeatureCollection, EPSG:4326
    highlight: str | None = None
```
- `get_cadastral_unit`: `MapUpdate("parcel", id, FeatureCollection with the one parcel feature,
  properties `{"cadastral_id": id}`)`.
- `list_forest_stands`: `MapUpdate("stands", id, <the FeatureCollection it builds today>)`. Keep
  only `properties.stand`. Features without geometry are dropped. No stands → no map update.
- `get_stand_composition`: fetch the stand **with** geometry in its lookup step. Today the lookup
  passes `property_names=STAND_FIELDS`, which leaves the geometry out; add the forest register's
  geometry field **`shape`** to `STAND_FIELDS` (the `eraldis` fixtures have
  `"geometry_name":"shape"`; the cadastre's field is `geom`, don't mix them up). Save a new fixture
  of that exact request for SJ286-14 for the tests. Return `MapUpdate("stand", id, <one feature>,
  highlight=<stand name>)`. Ambiguous / not found → no map update.
- Update the tests that assert on `.geometry` to assert on `.map`. The rule "no geometry in
  `model_result`" and its tests stay as they are.

### 4.2 Events and loop
- `agent/events.py`: `MapEvent(type="map", layer, cadastral_id, geojson, highlight)`, added to the
  `Event` union. `to_sse` needs no change.
- `agent/chat.py`: `_run_tool` returns the `ToolOutput` (or `None` on unknown tool / exception)
  alongside the `tool_result` block; the loop yields the `MapEvent`s as in §3.
- Log one `map` line per event: `layer`, `cadastral_id`, `feature_count`, `bytes` (length of the
  JSON). No coordinates in logs.

### 4.3 Stands endpoint
`GET /api/map/stands/{cadastral_id}` in a new router `api/map.py`, for the "Eraldised" checkbox.
No model call, no SSE.
- Validate with the shared cadastral number check (`tools/validation.py`). Invalid → `422` with
  `{"detail": "Vigane katastritunnus."}`; no WFS request is made.
- Get `ToolDeps` with the existing `get_tool_deps` dependency (now in `api/chat.py`; move it to
  `api/deps.py` together with `get_anthropic_client` so both routers import it from there). Tests
  override it the same way as the chat tests.
- Run the `list_forest_stands` tool's `run()` with those deps (same WFS client, cache, code lists),
  and return its map update:
  `200 {"cadastral_id": "...", "geojson": <FeatureCollection>}`. No stands → `200` with an empty
  FeatureCollection. The tool's `model_result` is not returned.
- Service failure (`is_error` with `service_unavailable`) → `503 {"detail": "Metsaregistri teenus ei vastanud. Proovi hiljem uuesti."}`.
- Because the cache is keyed by the request URL, a stands question after the checkbox (or the
  other way round) doesn't hit the WFS twice.
- Logs: the existing `wfs_request` line, plus one `map_stands` line (`cadastral_id`,
  `feature_count`, `duration_ms`, `status`).
- Tests with `TestClient` and the fixtures: valid id, invalid id (no request), no stands, 503.

### 4.4 System prompt
Add one short paragraph: the app has a map panel the user can open with "Näita kaardil"; parcels and
the stand being discussed are put on it when the tools run, and the user can show all stands with
the "Eraldised" checkbox. The model may mention that the parcel can be seen on the map, but must
not describe shapes or positions it can't see, and must not tell the user to open another map for
something the panel already shows. Keep the register.metsad.ee pointer for data the bot doesn't have.

## 5. Basemap (checked live 2026-11-13)

Maa- ja Ruumiamet tile service, Web Mercator (`@GMC`, EPSG:3857), TMS y-axis (counted from the
bottom), zoom 0–18, `Access-Control-Allow-Origin: *`, `Cache-Control: max-age=432000`:

| Use | URL template (OpenLayers `{-y}` = TMS y) |
| --- | --- |
| Map (default) | `https://tiles.maaamet.ee/tm/tms/1.0.0/kaart@GMC/{z}/{x}/{-y}.png` |
| Orthophoto | `https://tiles.maaamet.ee/tm/tms/1.0.0/foto@GMC/{z}/{x}/{-y}.jpg` |
| Labels over the photo | `https://tiles.maaamet.ee/tm/tms/1.0.0/hybriid@GMC/{z}/{x}/{-y}.png` |

Check: for the sample parcel at zoom 10 the real tile is `kaart@GMC/10/581/716.png`; the XYZ index
`.../10/581/307.png` returns an empty 116-byte tile. If the map shows blank tiles, the y-axis is wrong.

- Attribution on the map: "Aluskaart: Maa- ja Ruumiamet". Data attribution stays in the chat answers.
- Put the URLs in one frontend module (`map/basemaps.ts`), not scattered in components.
- The browser loads tiles directly from Maa- ja Ruumiamet. This is the one allowed exception to
  "the browser only talks to the backend" (main spec §4). Everything else (WFS, API) stays in the
  backend.

## 6. Frontend

### 6.1 Library: OpenLayers
Use `ol` (OpenLayers 10, latest 10.x release that is at least two weeks old; pin it in
`package.json`). Reasons: stand labels are drawn with the browser's own fonts (MapLibre needs a
glyph server for text, i.e. another external service), TMS tiles work with the `{-y}` placeholder,
and GeoJSON in EPSG:4326 is read straight into an EPSG:3857 view. Import only the modules used
(`ol/Map`, `ol/View`, `ol/layer/Tile`, `ol/source/XYZ`, `ol/layer/Vector`, `ol/source/Vector`,
`ol/format/GeoJSON`, `ol/style`, `ol/extent`) and `ol/ol.css`.

OpenLayers touches `window`: create the map only in the browser (an attachment or `onMount`, with a
dynamic `import()` if `npm run check` / SSR complain). No map code runs during SSR.

### 6.2 Code structure
```
frontend/src/lib/
  chat/
    types.ts            # + MapEvent in ChatEvent
    api.ts              # parse `map` (validate layer, cadastral_id, geojson.type === "FeatureCollection")
    store.svelte.ts     # passes map events to the map state; reset() clears it
  map/
    basemaps.ts         # the tile URLs + attribution (§5)
    api.ts              # fetchStands(cadastralId, signal) -> FeatureCollection (GET /api/map/stands/…)
    state.svelte.ts     # MapState ($state): parcel, stands, highlight, panel open, checkbox; apply(event)
    state.spec.ts       # unit tests for apply() and the checkbox logic
  components/
    MapPanel.svelte     # OpenLayers map, layers, styles, fit, basemap switch, "Eraldised" checkbox, ✕
    ShowMapButton.svelte  # "Näita kaardil" next to the input
    ChatPanel.svelte    # + layout with the side panel
```

### 6.3 Map state (one parcel at a time)
Ownership: `ChatStore` creates and owns one `MapState` (`chat.map`), passes it every `map` event and
calls `map.clear()` in `reset()`. `ChatPanel` passes `chat.map` to `ShowMapButton` and `MapPanel` as
a prop. `MapState` takes `fetchStands` as a constructor argument (default: the real one) so tests can
pass a fake.

`MapState` holds:
- `cadastralId`, `parcel`, `stands`, `highlight` (GeoJSON + the stand name)
- `standsVisible` (the "Eraldised" checkbox), `standsStatus`: `"idle" | "loading" | "empty" | "error"`
- `open` (panel open), `unseen` (map content changed while the panel was closed)
- `fitTarget` (`"parcel"`, `"stands"` or `"stand"`), consumed once by the panel to zoom

`apply(event)`:
- `parcel` for a **different** `cadastral_id` than the current one: replace everything (parcel set;
  stands, highlight, `standsVisible` and `standsStatus` reset). Same id: replace the parcel geometry.
- `stands` (the bot listed the stands): if the id differs from the current one, reset as above
  first. Set `stands` and tick the checkbox (`standsVisible = true`): the conversation is about them.
- `stand`: if the id differs, reset first. Set `highlight` to the feature (keep its geometry, so it
  shows even when the stands are hidden or not loaded).
- Each `apply` sets `fitTarget`, and sets `unseen = true` while the panel is closed.
- Map events never open the panel by themselves.

Checkbox (`setStandsVisible(on)`):
- Off: hide the stands layer, keep the data.
- On with stands loaded for the current parcel: show them, `fitTarget = "stands"`.
- On without stands: `standsStatus = "loading"`, call `fetchStands(cadastralId)`. On success set
  `stands` (or `standsStatus = "empty"` for an empty FeatureCollection, and untick). On failure
  `standsStatus = "error"` and untick. Ignore a response for a parcel that is no longer current
  (abort the request when the parcel changes or the conversation is reset).

"Uus vestlus" (`reset()`) clears the map state and closes the panel. A stopped or failed answer
keeps whatever already arrived. This logic is plain TypeScript with unit tests (fake `fetchStands`);
the components only render it.

### 6.4 Map panel
- Initial view: all of Estonia (center `[25.0, 58.6]`, zoom 7 in EPSG:3857 terms via `fromLonLat`),
  min zoom 6, max zoom 18.
- Panel header: title "Kaart" with the cadastral number (e.g. "Kaart · 21401:001:0123") and a close
  button (✕, `aria-label="Sulge kaart"`). Escape also closes the panel.
- Controls in a small box over the map's top-left corner:
  - Basemap switch with two buttons: "Kaart" (default) and "Ortofoto" (photo + hybrid labels).
  - Checkbox "Eraldised". Disabled when there is no parcel. While loading, the label reads
    "Eraldised (laen…)". After `empty`: "Eraldisi pole" next to it, checkbox disabled for this
    parcel. After `error`: "Laadimine ebaõnnestus" next to it; ticking again retries.
- The OpenLayers map is created when the panel opens and disposed (`map.setTarget(undefined)`) when
  it closes. On opening, zoom to the most specific content (highlighted stand, else parcel).
- Layers, bottom to top: basemap, stands, parcel, highlighted stand.
  - Parcel: no fill, 3 px dark outline (e.g. `#1c1917`), visible on both basemaps (add a 5 px white
    halo under it).
  - Stands (only while "Eraldised" is ticked): 1 px emerald outline, light emerald fill (≈15 %
    opacity). Labels with `properties.stand` at zoom ≥ 14 only, `declutter: true`, dark text with a
    white halo.
  - Highlighted stand: 3 px amber outline, amber fill ≈30 %, label always shown.
- Zooming: on a new `fitTarget`, `view.fit(extent, { padding: 40px, maxZoom: 17, duration: 300 })`
  to the target layer's extent. Don't zoom again when unrelated state changes.
- An empty map state shows just the basemap of Estonia; no placeholder text needed.
- Map container: `role="region"`, `aria-label="Kaart"`. The map is a visual aid; all facts are in
  the chat text, so no extra screen-reader description is needed.

### 6.5 Layout: the map as a side panel
- **Closed (default):** the chat uses the full width as today. The map is not rendered.
- **"Näita kaardil" button:** shown next to the message input (left of the send button, same
  height) once the map state has a parcel or a highlighted stand, and only while the panel is
  closed. A small inline SVG map icon (no icon library; the project has none) + text "Näita kaardil". A small emerald dot on it while `unseen` is true. Not
  disabled while an answer streams.
- **Open, ≥ `lg` (1024 px):** the page splits: chat on the left, map panel on the right at
  `w-[min(56rem,55%)]`, full height, with a left border. The chat column keeps its inner
  `max-w-3xl` centring inside the narrower space. Opening and closing doesn't reset the chat scroll.
- **Open, < `lg`:** the panel covers the screen (`fixed inset-0`) above the chat, with the same
  header and ✕; closing returns to the chat as it was.
- Opening sets `open = true` and `unseen = false`; ✕, Escape and "Uus vestlus" close it. Escape
  only closes the panel (it doesn't stop a streaming answer), and only while the panel is open.
  After closing, focus goes back to the "Näita kaardil" button; after opening, to the panel's ✕.
- Remove the "map panel will sit next to the chat" comment in `+page.svelte`.

### 6.6 Chat UI text
The empty state still says "Katastriüksuste ja metsaeraldiste andmete päringud tulevad peagi."
Replace it with a line saying the bot can look up a parcel by its cadastral number, and change the
example chips to: "Räägi katastriüksusest 21401:001:0123", "Millised eraldised on katastriüksusel
21401:001:0123?", "Mis on boniteet?".

## 7. Implementation steps

1. **Backend: `MapUpdate`.** Replace `geometry` in `ToolOutput` and the three tools (§4.1); save a
   fixture for the single-stand lookup with geometry if the existing one has none.
   *Check:* tool tests assert the map update (layer, id, feature count, properties) and still assert
   no geometry in `model_result`.
2. **Backend: `MapEvent` and loop.** §4.2.
   *Check:* fake-client tests:
   - one tool call → `status`, `map`, then text; the request sent to the model has no coordinates
   - two tools in one response (unit + stands) → two `map` events in `tool_use` order
   - tool error / not found / unknown tool → no `map` event
   - `to_sse` output for a `map` event (API test)
3. **Backend: stands endpoint** (§4.3), with its tests.
4. **System prompt** (§4.4).
5. **Frontend: event + state.** Types, `api.ts` parsing, `map/api.ts`, `map/state.svelte.ts`,
   store wiring.
   *Check:* `api.spec.ts` stream test includes a `map` event and a malformed one (skipped);
   `state.spec.ts` covers the rules in §6.3, including the checkbox (loading, empty, error, a late
   response for an old parcel ignored).
6. **Frontend: button, panel + layout.** Install `ol`, `ShowMapButton.svelte`, `MapPanel.svelte`,
   layout, basemap switch, checkbox.
   *Check:* `npm run check`, `npm run lint`, `npm test`; svelte-autofixer on the changed
   `.svelte` / `.svelte.ts` files if the Svelte MCP is available.
7. **Chat UI text** (§6.6).
8. **Manual end-to-end** in a browser (frontend on a free port, e.g. `--port 5180 --strictPort`).
   If the implementing agent has no browser tool, drive the page with a small Playwright script
   (Playwright is already a dev dependency), take screenshots at each step and look at them; if
   neither is possible, say in the report that the visual check was not done.
   - "Räägi katastriüksusest 21401:001:0123" → "Näita kaardil" appears; the panel stays closed
   - click it → panel opens on the right, zoomed to the parcel near Häädemeeste
   - tick "Eraldised" → "laen…", then 255 stands, labels at zoom ≥ 14; untick → hidden
   - "Mis on eraldise SJ286-14 koosseis?" → SJ286-14 highlighted and zoomed to
   - close with ✕ → "Räägi katastriüksusest 20301:001:0027" → dot on the button; open → new
     parcel; tick "Eraldised" → "Eraldisi pole"
   - "Uus vestlus" → button gone, panel closed; "Ortofoto" on and off; narrow window → full-screen
     panel with ✕
9. **Docs.** Root README (current state), backend README (`map` event in the SSE list), frontend
   README if it lists the structure.

## 8. Definition of done

- After a parcel lookup, "Näita kaardil" opens a side panel zoomed to the parcel; the panel never
  opens by itself and closes with ✕ or Escape.
- "Eraldised" shows the parcel's stands with names, loading them without a model call when needed;
  asking about a stand highlights it. All from live data.
- No coordinates or geometry reach the model (tests check the request content).
- Basemap tiles load in both modes, attribution is shown, nothing else is fetched from outside.
- The layout works on a wide and a narrow window; "Uus vestlus" clears the map.
- `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .`, `npm run check`,
  `npm run lint` and `npm test` pass; no test calls the real API or the live services.

## 9. Decisions to make during implementation

- **Event size:** if the 255-stand event (~350 KB) makes the stream feel slow, round coordinates to
  6 decimals (~0.1 m) in `list_forest_stands` before sending. Measure first.
- **Stand colours:** uniform for now. Colouring by main species would need `main_species` in the
  feature properties and a legend; leave it unless it's cheap.
- **Map state across parcels:** one parcel at a time (§6.3). Revisit if users compare parcels.
