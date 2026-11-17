# Estonian Forest Data Chatbot: High-Level Spec

> Brief for the coding agent implementing the MVP. It describes **what** to build and the key constraints.
> Implementation details are left to you. Where something is marked *verify*, check it against the live service before building on it.

## 1. Goal

A web chatbot that answers questions about a specific land parcel in Estonia. The user gives a **cadastral number** (katastritunnus, format `NNNNN:NNN:NNNN`). The bot uses tools to fetch live public data about that parcel and its **forest stands** (metsaeraldised), answers **in Estonian**, and shows the parcel and stands on a map next to the chat.

This is a personal learning project. Keep it simple, readable and easy to extend with more tools later.

**Target users:** private forest owners and forestry professionals (foresters, timber buyers, consultants).

## 2. Scope

### In the MVP
- Look up a cadastral unit by cadastral number: location, area, land-use purpose, land-cover areas (incl. forest land).
- List the forest stands on that cadastral unit: main species, age, area, site type, inventory date, ownership form.
- Show the stand composition of a single stand: layers, species, share, age, height, diameter (only what is public).
- Web UI: chat panel plus a map panel that shows the parcel boundary and the stand boundaries.
- The bot speaks Estonian only.
- Runs locally with Docker Compose.

### Out of scope (later phases, but design so they are easy to add)
- Forest notifications (metsateatised), damage records, protected areas and restrictions (Natura 2000 and others).
- National statistics (SMI, Statistics Estonia).
- Search by address, place name or map click. *(Partly done in spec 07: search by property name, narrowed by a municipality, settlement or county.)*
- User accounts and persisted chat history.
- Telegram or other messenger channels.
- Management advice, timber value estimates.
- Public deployment.

## 3. Tech stack

| Layer | Choice |
| --- | --- |
| Frontend | SvelteKit |
| Map | MapLibre GL JS or OpenLayers. OpenLayers handles EPSG:3301 natively; MapLibre is lighter. Pick one in the first prototype and note why. |
| Backend | Python, FastAPI |
| LLM | Claude via the Anthropic API (official Python SDK), using native tool use. The model name comes from config. |
| HTTP client | `httpx` (async) |
| Runtime | Docker Compose with two services: `frontend` and `backend` |

## 4. Architecture

```
Browser (SvelteKit)                FastAPI backend                         External
┌──────────────────┐  POST /chat   ┌───────────────────────────┐  API     ┌──────────────────┐
│ Chat panel       │ ────────────▶ │ Agent loop                │ ◀──────▶ │ Claude API       │
│                  │ ◀──── SSE ─── │  (system prompt, history, │          └──────────────────┘
│ Map panel        │ ◀── map evts  │   max N tool calls)       │  WFS     ┌──────────────────┐
└──────────────────┘               │ Tools ────────────────────│ ───────▶ │ Cadastre WFS     │
        ▲                          │ WFS client + cache        │          │ Forest reg. WFS  │
        │ basemap tiles (WMS)      └───────────────────────────┘          └──────────────────┘
   Land and Spatial Development Board
```

Key principles:
- **The LLM never calls external services.** It only picks tools. The backend runs them.
- **The agent loop doesn't depend on the UI.** It produces a stream of events, and the web layer only sends them to the browser. That way a Telegram bot or another channel can reuse it later without changes.
- **Geometry goes to the map, not to the model.** Tools return compact attribute data to Claude. Geometries are sent to the frontend as separate `map` events to save tokens.
- **The API key and all registry requests stay in the backend.** The browser only talks to the backend, plus the public basemap tiles.

### Request flow
1. The browser sends the user message plus the conversation history (kept in browser memory) to `POST /api/chat`.
2. The backend calls Claude with the system prompt, the tool definitions and the history.
3. If Claude returns `tool_use`, the backend validates the input, runs the tool (WFS query, cache, code-to-name mapping) and returns a `tool_result`. Any geometry is sent as a `map` event.
4. Steps 2–3 repeat until Claude answers without a tool call, or until the tool-call limit is reached.
5. Text is streamed to the browser over SSE.

### SSE event types (suggested)
`text` (token chunk), `status` (e.g. "Otsin katastriüksust…"), `map` (GeoJSON + what to highlight/zoom to), `error`, `done`.

## 5. Data sources

Both are public GeoServer WFS services. Query them **live per request**, with light caching. No bulk downloads.

| Source | Endpoint | Layers | License / terms |
| --- | --- | --- | --- |
| Cadastre (Maa- ja Ruumiamet) | `https://gsavalik.envir.ee/geoserver/kataster/` (WFS/WMS) | `ky_kehtiv` (valid cadastral units: `tunnus`, county, municipality, settlement, address, area, purposes, land-cover areas) | MTP data service terms, free use |
| Forest register (Metsaregister, Keskkonnaagentuur) | `https://gsavalik.envir.ee/geoserver/metsaregister/ows` (WFS 2.0.0) | `eraldis` (valid stands), `eraldis_element` (stand composition by layer and species), classifiers `kl_puuliik`, `kl_rinne`, `kl_kasvukoht`, `kl_omandivorm` | CC BY 4.0, attribute "Metsaregister" |
| Basemap (frontend only) | Maa- ja Ruumiamet public WMS/WMTS | base map or orthophoto | attribution required |

Notes:
- The forest register WFS supports `application/json` output. The default CRS is EPSG:3301 (L-EST97); EPSG:4326 is also offered.
- Join `eraldis.id = eraldis_element.eraldis_id`. Resolve classifier codes to Estonian names in the backend.
- Linking a cadastral unit to its stands: either `eraldis` has a cadastral-number attribute, or you use a spatial `INTERSECTS` filter with the parcel geometry. *Verify* with `DescribeFeatureType`.
- *Verify* the exact cadastre WFS URL and field names.

### Data visibility rules (important)
- State forest inventory data is fully public.
- Private forest inventory data is public **only if the owner has published it**. Data for stands owned by legal entities is always public.
- Growing stock (tagavara), basal area and stocking density of private forests are not public.
- Tools must distinguish **"no data exists"** from **"data exists but is not public"**, and the bot must explain which one applies. It must never estimate or derive missing values.

## 6. Tools (MVP)

Three tools. Each has a JSON Schema input, a short English description written for the model, and returns compact JSON. Every result includes the `source` and a `fetched_at` timestamp.

| Tool | Input | Returns to model | Sends to map |
| --- | --- | --- | --- |
| `get_cadastral_unit` | `cadastral_id` (`NNNNN:NNN:NNNN`) | ID, county, municipality, settlement, address, area (ha), land-use purposes, land-cover areas incl. forest land | parcel boundary, zoom to it |
| `list_forest_stands` | `cadastral_id` | list of stands: stand id, quarter + stand number, area (ha), main species, age, site type, inventory date, ownership form, a flag if data is not public | stand boundaries with labels |
| `get_stand_composition` | `stand_id` | layers with species, share, age, height, diameter (public fields only) | highlight that stand |

Tool rules:
- Validate input before any network call. Return a clear, model-readable error for an invalid ID, not an empty result.
- Map classifier codes to names (the model should see "kuusk", not a code).
- Handle timeouts and service errors gracefully and return a readable error the model can relay.

## 7. Bot behaviour (system prompt requirements)

- Always answer in **Estonian**, even if the user writes in another language.
- **Facts only:** every number or fact about a parcel must come from a tool result. No management advice, no felling recommendations, no value estimates.
- Cite the source (Maa- ja Ruumiamet / Metsaregister) and the data date.
- If data is missing or not public, say so plainly and point to the forest portal (register.metsad.ee) or the Environmental Board.
- Mention when inventory data is older than 10 years.
- For out-of-scope questions (notifications, protected areas, statistics), say this isn't supported yet.
- Include a short glossary of Estonian forestry terms (eraldis, kvartal, rinne, peapuuliik, kasvukohatüüp, boniteet, etc.) so the wording is correct.

## 8. UI

- One page, two panels: chat on the left, map on the right. On narrow screens they stack.
- Streamed answers, a status line while tools run, and a source line under each answer.
- Stand lists render as tables (Markdown rendering in chat).
- Map layers: basemap, parcel boundary, stand boundaries with numbers, the selected stand highlighted. Clicking a stand shows a small info popup. In the MVP it doesn't send a chat message.
- Chat history lives in browser memory only and is lost on reload.

## 9. Non-functional requirements

| Topic | Requirement |
| --- | --- |
| Agent loop | Max ~6 tool calls per user turn, then stop and explain |
| External calls | ~10 s timeout, one retry, readable error to the model |
| Caching | In-memory TTL cache (e.g. 1 h) keyed by query; load classifiers once at startup |
| Load | One parcel per query, no mass downloads (respect the service terms) |
| Config | `.env`: `ANTHROPIC_API_KEY`, model name, service URLs, limits. Nothing hard-coded. |
| Logging | Structured JSON logs for every model call and tool call (input, duration, tokens, errors) |
| Testing | Unit tests for tools using recorded WFS responses (fixtures), plus a small eval set of 10–20 example questions with expected behaviour (incl. "not public", invalid ID, out-of-scope) |
| Docs | README with setup, `docker compose up`, and how to add a new tool |

## 10. Suggested order of work

1. **Data spike:** run `GetCapabilities` / `DescribeFeatureType` on both WFS services. Record real field names, find how stands link to cadastral units, and save sample responses as test fixtures. Write the findings down (e.g. `docs/data-notes.md`) before building tools.
2. **Backend tools** with unit tests against the fixtures.
3. **Agent loop** with SSE streaming; test it with curl or a CLI before the UI exists.
4. **Frontend** chat panel, then the map panel driven by `map` events.
5. **System prompt + eval set**, then iterate on answer quality.
6. **README** and cleanup.

## 11. Definition of done (MVP)

- `docker compose up` starts the app locally with only an API key in `.env`.
- Given a valid cadastral number with public forest data, the bot answers in Estonian with the parcel summary and a table of its stands. The map shows and zooms to the parcel and stands.
- Asking about a specific stand returns its composition and highlights it on the map.
- An invalid ID, a parcel with no forest, private non-public data and an out-of-scope question each get a clear, honest answer, with no made-up data.
- Tool tests and the eval set pass.

## 12. Open questions to resolve during the spike

- Exact attribute names in `eraldis` and `eraldis_element`. Is the inventory date public?
- Does `eraldis` carry a cadastral number, or is a spatial query needed?
- Exact cadastre WFS endpoint and fields.
- Is paging needed for parcels with many stands? (GeoServer may cap features per request.)
- MapLibre vs OpenLayers.
- Which Claude model gives the best cost/quality trade-off for this task?

## 13. Future extensions (keep the design open to these)

1. Forest notifications, damage and stand peculiarities (same forest register WFS: `teatis`, `teatis_arhiiv`, `kahjustused`, `isearasused`).
2. Restrictions and protection: `natura_2000_alad`, `pesitsusrahu_maatriks`, `yp_kaitsemets`, and the Land Board's restrictions service. *(Partly done in spec 08: protected areas, zones, Natura 2000, key habitats and protected objects from EELIS, on the map and in answers; spec 09 added the sites of category III protected species and forest compensation zones. Category I and II species sites and püsielupaigad are not public.)*
3. Search by address or place name, and by map click. *(Partly done in spec 07: by property name.)*
4. National statistics, user accounts with history, server deployment.
5. Other channels (e.g. a Telegram bot reusing the same agent loop), and exposing the tools as an MCP server.
