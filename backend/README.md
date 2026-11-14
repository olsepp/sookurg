# Backend

FastAPI backend for the Estonian forest data chatbot. Managed with [uv](https://docs.astral.sh/uv/).

```sh
uv sync                          # install dependencies into .venv
cp .env.example .env             # then set ANTHROPIC_API_KEY
uv run fastapi dev app/main.py   # dev server with reload on http://localhost:8000
uv run pytest                    # tests (no real API calls)
uv run ruff check . && uv run ruff format .   # lint + format
```

API docs: http://localhost:8000/docs

## Try the chat endpoint

```sh
curl -N -X POST http://localhost:8000/api/chat \
  -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"Mis on eraldis?"}]}'
```

The response is a Server-Sent Events stream: `text` events (`{"delta": "..."}`), `status` events
while a tool runs (`{"message": "Otsin katastriüksust 21401:001:0123…"}`), `map` events after a
tool run that found something to show (see below), a `source` event after each tool run that
found data (`{"source": "Keskkonnaagentuur, metsaregister", "detail": "inventeeritud 2012–2022"}`,
for the sources line under the answer; right after that tool's `map` event), an optional `error`
event (`{"message": "..."}`), and always a final `done` event. Try a parcel lookup with
`"content": "Räägi katastriüksusest 21401:001:0123"`, or forest stands with
`"content": "Millised eraldised on katastriüksusel 21401:001:0123?"`.

A `map` event carries geometry for the map panel; it goes to the browser only, never to the model:

```json
{"layer": "parcel", "cadastral_id": "21401:001:0123", "geojson": {"type": "FeatureCollection", "features": [...]}, "highlight": null}
```

`layer` is `parcel` (the boundary; features have `properties.cadastral_id`), `stands` (all stand
polygons) or `stand` (one stand to highlight, its name in `highlight`). Stand features have
`properties.stand` (the name), `main_species_code` (`"MA"`), `main_species` (`"mänd"`) and
`area_ha`. Coordinates are EPSG:4326, `[lon, lat]`. The 255-stand sample parcel is about 350 KB
as one event.

The map's "Eraldised" checkbox gets the stand polygons without a model call:

```sh
curl http://localhost:8000/api/map/stands/21401:001:0123
# 200 {"cadastral_id": "...", "geojson": <FeatureCollection, empty if no stands>}
# 422 invalid cadastral number, 503 the forest register did not respond
```

It runs the `list_forest_stands` tool with the same WFS client and cache as the chat, so the
forest register is asked once whichever comes first.

The map popup gets one stand's composition the same way, also without a model call:

```sh
curl http://localhost:8000/api/map/stands/21401:001:0123/SJ286-14
# 200 {"cadastral_id", "stand", "area_ha", "mean_age", "inventory_date", "storeys": [...]}
# 422 invalid cadastral number or stand name, 404 no such stand, 409 several stands with
# this name, 503 the forest register did not respond
```

At startup the app loads the forest register code lists (species, site types, ownership forms,
storeys). If the service is down, it starts anyway and the forest tools retry the load (at most
once per minute); until then they show raw codes.

## Layout

```
app/
  main.py            # app, lifespan (logging, Anthropic client, WFS client, code lists), routers
  config.py          # settings from .env (defaults here; .env overrides)
  codes.py           # forest register code lists (kl_*) + development classes; lazy reload
  logging.py         # JSON-lines logging
  api/
    chat.py          # POST /api/chat: validation, SSE encoding
    map.py           # GET /api/map/stands/{cadastral_id}[/{stand}]: stand polygons and one
                     # stand's composition for the map
    deps.py          # shared dependencies (Anthropic client, ToolDeps); tests override them
  agent/             # UI-independent: yields events, knows nothing about HTTP
    chat.py          # run_turn(): the tool-use loop around streamed Claude calls
    events.py        # TextEvent, StatusEvent, MapEvent, SourceEvent, ErrorEvent, DoneEvent
    messages.py      # ChatRequest / ChatMessage + history validation
    prompts/system.md
  tools/
    base.py          # Tool, ToolOutput (model_result / is_error / map / citation), MapUpdate,
                     # Citation, ToolDeps
    registry.py      # TOOLS list -> definitions for Claude, lookup by name
    validation.py    # shared cadastral number check (only validated values go into CQL)
    cadastral_unit.py     # get_cadastral_unit
    forest_stands.py      # list_forest_stands
    stand_composition.py  # get_stand_composition
  wfs/
    client.py        # WfsClient.get_features(): GeoJSON, optional filter and propertyName,
                     # timeout, one retry, logging
    cache.py         # in-memory TTL cache keyed by the full request URL
tests/               # no test calls the Anthropic API or the live services
  conftest.py        # fake Anthropic client; fixture_server: a fake WFS over the fixtures
  fixtures/kataster/ # saved cadastre responses
  fixtures/metsaregister/  # saved forest register responses (stands, composition, kl_*)
```

## The agent loop

Each user turn runs `run_turn()`: stream Claude's answer, append its full content (thinking, text
and `tool_use` blocks) unchanged, run any requested tools concurrently, yield a `map` event and
then a `source` event for each tool output that has a map update or citation (in `tool_use`
order), send all `tool_result` blocks back
in one user message, repeat. At most `MAX_TOOL_CALLS_PER_TURN` (6) tool calls per turn;
after that, tool calls get an error result, and if the model still insists the turn ends with an
`error` event. Tool calls live only inside one turn: the browser sends text-only history.

Log lines (JSON on stdout): one `llm_call` per model request (with `iteration`, `tool_calls`), one
`tool_call` per tool run, one `wfs_request` per WFS lookup (with `cache_hit`), one `map` per map
event (`layer`, `feature_count`, `bytes`; no coordinates), one `map_stands` per request to the
stands endpoint and one `map_stand` per request to the composition endpoint.

## How to add a tool

1. Add a module in `app/tools/`, e.g. `forest_stands.py`, that builds a `Tool`:
   - `name`, `description` (English, for the model) and `input_schema` (JSON Schema with
     `required` and `additionalProperties: false`; tools are sent with `strict: true` and
     `eager_input_streaming: true`).
   - `status_message(input) -> str`: the Estonian status line shown while it runs.
   - `async run(input, deps) -> ToolOutput`. **Validate the input yourself first** (eager input
     streaming skips the API's validation), and only put validated values into CQL filters.
     Return compact JSON in `model_result` with `source` and `fetched_at`, or `error` + `message`
     with `is_error=True`. Put any geometry in `map` (a `MapUpdate`: layer, cadastral number,
     FeatureCollection), never in `model_result`; it reaches the browser as a `map` event.
     For found data, set `citation` (a `Citation`: source name and an Estonian date note); it
     reaches the browser as a `source` event.
   - Use `deps.wfs` (shared client with cache and retry), `deps.settings` and `deps.codes`
     (code lists; call `deps.codes.ensure_loaded(...)` before using them).
2. Add it to `TOOLS` in `app/tools/registry.py`.
3. Mention it in `app/agent/prompts/system.md` (what it can answer, how to cite it).
4. Test it with saved fixtures in `tests/fixtures/` and `tests.conftest.make_wfs` (an
   `httpx.MockTransport`).
