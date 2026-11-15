# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Sookurg: a chatbot that answers questions about Estonian forests **in Estonian**, using live public
registry data (cadastre from Maa- ja Ruumiamet, forest register from Keskkonnaagentuur, both GeoServer
WFS on `gsavalik.envir.ee`). Two apps: `backend/` (FastAPI + Anthropic SDK, Python 3.14, uv) and
`frontend/` (SvelteKit 2 / Svelte 5 runes, Tailwind 4, OpenLayers map).

Work proceeds in numbered specs in `specs/` (`NN-name.md`, plus `NN-tasks.md` breaking a spec into
tasks T1, T2…). Commit messages reference them, e.g. "(spec 05 T4, T5)". `forest-chatbot-spec.md` is
the overall brief; `docs/data-notes.md` documents what the WFS services actually return — read it
before building or changing a tool.

## Commands

```sh
# Backend (from backend/)
uv sync
uv run fastapi dev app/main.py            # http://localhost:8000, docs at /docs; needs .env with ANTHROPIC_API_KEY
uv run pytest                             # all tests
uv run pytest tests/test_tool_forest_stands.py::test_name   # one test
uv run ruff check . && uv run ruff format --check .

# Frontend (from frontend/)
npm install
npm run dev                               # http://localhost:5173, proxies /api to BACKEND_URL (default :8000)
npm run check                             # svelte-check / types
npm run lint                              # prettier --check + eslint
npm test                                  # vitest, both projects, single run
npx vitest run src/lib/chat/store.spec.ts # one file
npx vitest run --project server           # node tests only (*.spec.ts)
npx vitest run --project client           # browser tests only (*.svelte.spec.ts, Playwright chromium)
```

Full check before finishing a task: both blocks of the README "Checks" section.

## Architecture

**Request flow.** Browser → `POST /api/chat` (text-only history) → `agent/chat.py:run_turn()` runs the
tool-use loop around streamed Claude calls → yields typed events (`agent/events.py`) → `api/chat.py`
encodes them as SSE. Event types: `text`, `status`, `map`, `source`, `error`, and always a final `done`.
The agent layer knows nothing about HTTP. Tool calls live only within one turn; at most
`MAX_TOOL_CALLS_PER_TURN` per turn.

**Tools** (`backend/app/tools/`): each module builds a `Tool` (name, English description, strict JSON
schema, Estonian `status_message`, `async run(input, deps) -> ToolOutput`) and is listed in
`registry.py:TOOLS`. Key invariants:
- Tools use `eager_input_streaming`, so the API does not validate inputs — validate yourself
  (`validation.py`) and only put validated values into CQL filters (CQL injection risk).
- **Geometry never goes to the model.** It goes in `ToolOutput.map` (`MapUpdate`) and reaches the
  browser as a `map` event. `model_result` is compact JSON with `source` and `fetched_at`.
- Found data sets `ToolOutput.citation` → `source` event (emitted right after that tool's `map` event,
  in `tool_use` order).
- New tools must also be mentioned in `agent/prompts/system.md`.
- Step-by-step guide: "How to add a tool" in `backend/README.md`.

**Map endpoints** (`api/map.py`) run the same tools directly, without a model call, sharing the WFS
client and its TTL cache (`wfs/cache.py`, keyed by full URL) with the chat.

**Code lists** (`codes.py`): forest register `kl_*` lists loaded at startup; if the service is down the
app still starts and tools retry the load lazily (raw codes shown meanwhile). Call
`deps.codes.ensure_loaded(...)` before use.

**Frontend state** lives in runes classes, not components: `lib/chat/store.svelte.ts` (`ChatStore`:
messages, streaming, sources) owns a `lib/map/state.svelte.ts` (`MapState`) that it feeds `map` events
via `apply()`. Components only render. Large GeoJSON uses `$state.raw`. `lib/chat/api.ts` + `sse.ts`
read the SSE stream via `fetch` (not `EventSource`) and skip unknown event types. Dependencies like
`streamChat`/`fetchStands` are injectable for tests. Imports use the `#lib/*` alias.

**Cross-app constants** that must stay in sync: `MAX_HISTORY_MESSAGES`/`MAX_INPUT_CHARS` in
`store.svelte.ts` mirror backend `CHAT_MAX_MESSAGES`/`CHAT_MAX_MESSAGE_CHARS` (`config.py`).

## Testing

- No test calls the Anthropic API or live WFS services. `backend/tests/conftest.py` provides a fake
  Anthropic client and a fake WFS (`make_wfs`, an `httpx.MockTransport`) over saved responses in
  `tests/fixtures/{kataster,metsaregister}/`. Add fixtures for new queries.
- Frontend: `*.spec.ts` run in node; `*.svelte.spec.ts` run in a real browser via
  `vitest-browser-svelte`. Vitest requires every test to make an assertion (`requireAssertions`).

## Conventions

- User-facing text (UI, status messages, errors, model answers) is Estonian; code, comments, tool
  descriptions and docs are English.
- Backend: ruff, line length 100. Frontend: tabs, prettier with svelte + tailwind plugins.
- `frontend/.claude/` enables the Svelte plugin (MCP with docs and `svelte-autofixer`); use it when
  writing Svelte code.
