# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Sookurg: a chatbot that answers questions about Estonian forests **in Estonian**, using live public
registry data (cadastre from Maa- ja Ruumiamet, forest register from Keskkonnaagentuur, both GeoServer
WFS on `gsavalik.envir.ee`). Two apps: `backend/` (FastAPI + Anthropic SDK, Python 3.14, uv;
Postgres via SQLAlchemy async + Alembic for accounts and saved chats) and `frontend/` (SvelteKit 3 /
Svelte 5 runes, Tailwind 4, OpenLayers map). Only Postgres runs in Docker (`docker-compose.yml`).

Work proceeds in numbered specs in `specs/` (`NN-name.md`, plus `NN-tasks.md` breaking a spec into
tasks T1, T2…). Commit messages reference them, e.g. "(spec 05 T4, T5)". `forest-chatbot-spec.md` is
the overall brief; `docs/data-notes.md` documents what the WFS services actually return — read it
before building or changing a tool.

## Commands

```sh
docker compose up -d db                   # Postgres on :5432 (repo root); dbs sookurg + sookurg_test

# Backend (from backend/)
uv sync
uv run alembic upgrade head               # migrations are never run automatically
uv run fastapi dev app/main.py            # http://localhost:8000, docs at /docs; needs .env with ANTHROPIC_API_KEY
uv run pytest                             # all tests, no services needed (Postgres variants skipped)
TEST_DATABASE_URL=postgresql+asyncpg://sookurg:sookurg@localhost:5432/sookurg_test uv run pytest  # + Postgres
uv run alembic revision --autogenerate -m "…"  # new migration (ruff-formatted by a post-write hook)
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

Full check before finishing a task: both blocks of the README "Checks" section (with and
without `TEST_DATABASE_URL` when the DB layer changed).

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
- **Geometry never goes to the model.** It goes in `ToolOutput.map` (a tuple of `MapUpdate`s) and
  reaches the browser as `map` events. `model_result` is compact JSON with `source` and `fetched_at`.
- **The map holds one scope, not one cadastral number:** every map event has `scope`
  `ky:<cadastral_id>` (one unit), `kinnistu:<property>` (a whole property) or
  `otsing:<name>|<place>` (search matches). Another scope switches the map; the one exception is a
  `stand` event `ky:U` while a property containing `U` is shown (`history/rules.py:stays_in_scope`,
  mirrored by the frontend's `staysInScope`; keep them in step). Stands never go on the map
  without their unit outlines.
- The property number (`kinnistu`) is the land register's kinnistu number: `get_property` and
  `list_property_stands` take either `cadastral_id` or `property_id` (exactly one, '' for the
  other; `units.py:property_ref`).
- Found data sets `ToolOutput.citations` (a tuple) → one `source` event each (emitted right after
  that tool's `map` events, in `tool_use` order).
- **Nature protection** (`tools/protection.py`, EELIS WFS) is not a tool: `get_cadastral_unit` and
  `get_property` add its summary to their result. The map loads the layer from
  `/api/map/protection/{id}` and `/api/map/property-protection/{id}`, **never as a map event**
  (so nothing is stored; a reopened chat loads it again). A failed EELIS layer fails the whole
  lookup: no partial results.
- **Forest notifications** (`tools/notifications.py`, `metsaregister:teatis`, spec 13) work the
  same way: not a tool; `get_cadastral_unit` and `get_property` add a `notifications` summary;
  the map loads the layer from `/api/map/notifications/{id}` and
  `/api/map/property-notifications/{id}`, **never as a map event**. They are **found by shape,
  not by cadastral number** (a `BBOX` request, then only rows reaching more than 5 m into the
  land), so notifications filed under a former number are found too. Only valid ones; the
  decision text is never fetched.
- New tools must also be mentioned in `agent/prompts/system.md`.
- Step-by-step guide: "How to add a tool" in `backend/README.md`.

**Database** (`app/db/`, the only place with SQL): `repo.py` defines the `UserRepo` and
`ConversationRepo` protocols with Postgres implementations; routers get them through
`get_user_repo` / `get_conversation_repo` in `api/deps.py`, so tests swap in fakes. Every
conversation lookup is scoped by `user_id` (another user's ID looks missing → 404). The engine is
created in `lifespan` but connects lazily: the app starts with Postgres down, and a failed call
raises `DatabaseUnavailable` → 503 "Andmebaas pole kättesaadav." (`api/errors.py`). Repos take an
injectable `clock=`. List and search never select `messages.map_events` (large GeoJSON) or
`conversations.measurements`; `get_conversation(..., map_events=False)` skips the map events but
still reads the measurements (small).

**Auth** (`app/auth.py`, `api/auth.py`): email + password (argon2id), an HttpOnly session cookie
`sookurg_session` backed by the `sessions` table (SHA-256 of the token only). Dependencies
`get_current_user_optional` / `get_current_user` (401 "Palun logi sisse."). Only emails in
`ALLOWED_EMAILS` (`Settings.email_allowed`; empty = no one) may register (else 403) or log in
(else the usual 401), and a session of any other user counts as none. `check_origin` rejects
a foreign `Origin` (403) on every mutating endpoint, including register and login; it works
because the Vite proxy keeps the browser's `Host` — never add `changeOrigin` to the proxy.

**Saved chats** (`app/history/`): every chat is saved. `POST /api/chat` takes
`{conversation_id: uuid | null, message}` (both keys required, nothing else) and needs a session
(401 before any model call). `history/turn.py` wraps `run_turn` (which stays DB-free): it stores the user message plus
an assistant placeholder up front, yields a `conversation` event (`{id, title}`) first, passes the
agent events through while collecting them, and overwrites the placeholder on `done`, or with
`stopped=true` (a shielded write) when the client aborts. `history/rules.py` has the pure
`make_title`, `build_history` (the history sent to the model) and `final_map_events` (the map
state a reopened chat replays, following the scope rule). `messages.stands_scope` keeps the scope
of an answer's `stands` event, so its stand names link to the map only while the map shows that
scope. Conversations API: `api/conversations.py`.

**Map notes** (spec 15): opening a unit or property on the map without the model ("Kus ma
olen?") is kept in a saved chat as a message with role `map` ("Kaardil: …", its map events and
source line), stored by `POST /api/conversations/open-map` (`append_map_note`; a null
`conversation_id` starts a chat). Notes count in `final_map_events` / `final_scope` in row
order with the answers, and `build_history` skips them, except that the newest note after the
last pair the model saw (a user message and its non-empty answer) becomes a context line ("(Kasutaja avas kaardil …)") in front of the new
message (`map_note_context`). The model
never sees coordinates. `delete_last_turn` never deletes a note.

**Saved measurements** (spec 11): a saved chat's finished lines and areas live in
`conversations.measurements` (JSONB, NULL for none), one versioned object tied to the map scope
they were measured in (`lib/map/saved.ts`, validated by `history/measurements.py`). Version 3
(spec 14) stores each line as its points and adds the map notes; `PUT` accepts version 3 only,
but chats saved before keep their version 1 (lines as `from`/`to`) or 2 (no notes) object,
which `GET` returns unchanged and `fromSaved` still reads. Lines finished from a GPS track are
ordinary lines. Only the
geometry is stored; lengths and areas are measured again on restore. `PUT
/api/conversations/{id}/measurements` replaces them (empty → NULL) and doesn't touch `updated_at`.
`GET /api/conversations/{id}` returns them only when their scope equals the chat's final map scope
(`rules.py:final_scope`), else `null`. Frontend: `MapState` calls its `onMeasurementsChange`
callback after user actions only (never on `apply`, `clear`, a scope switch or restore);
`ChatStore` then saves, one `PUT` in flight per chat with only the newest set waiting, and keeps
the last set per chat id, which `open()` restores in preference to the server's copy (the latest
set in the page wins). A live answer that switches the scope saves the empty set. A failed save
sets `MapState.measurementsSaveError` (404 and 401 are ignored). A new chat saves nothing until
it has an ID.

**Production** (README "Deploy"): two services, each with its own `Dockerfile`. The frontend
(`frontend/Dockerfile`) is built static (`adapter-static`, fallback `index.html`) and served
by Caddy (`frontend/Caddyfile`), which also forwards `/api` to the backend over the host's
private network (`BACKEND_URL`), so the browser sees one origin: the cookie stays
first-party, and Caddy keeps the browser's `Host` and the edge's `X-Forwarded-Proto` for
`check_origin` (uvicorn trusts them, `--forwarded-allow-ips '*'`). The backend
(`backend/Dockerfile`) has no public domain and is the only service that reaches Postgres.
`config.py` turns a host's `postgresql://` URL into `postgresql+asyncpg://`. Migrations run
as the backend's pre-deploy command, never on start.

**Map endpoints** (`api/map.py`, all behind `get_current_user`) run the same tools directly,
without a model call, sharing the WFS
client and its TTL cache (`wfs/cache.py`, keyed by full URL) with the chat. Spec 15 adds
`GET /api/map/units-near?lon=&lat=` (the units containing the position or within 50 m, at most
5, no geometry; one cadastre `BBOX` request, `units.py:units_near`; the position is never
logged). `map.py:opening` gives the map events `get_cadastral_unit` / `get_property` would
emit, the note's text and the citation, without the model (cadastre only, no EELIS or
notifications), for `POST /api/conversations/open-map`.

**Code lists** (`codes.py`): forest register `kl_*` lists loaded at startup; if the service is down the
app still starts and tools retry the load lazily (raw codes shown meanwhile). Call
`deps.codes.ensure_loaded(...)` before use.

**Frontend state** lives in runes classes, not components: `lib/chat/store.svelte.ts` (`ChatStore`:
messages, streaming, sources, `conversationId`, `open()`) owns a `lib/map/state.svelte.ts`
(`MapState`: `scope`, the unit outlines and their derived `units`, property boundary, stands,
highlight, search matches, layer checkboxes, the protection and forest notification layers,
which it loads itself once per unit or property scope when the outlines arrive, through
`lib/map/land-layer.svelte.ts` (`LandLayer`); notifications stay off until the user ticks them,
and the measuring tools: lines and
areas whose points snap to the visible outlines, and border areas, closed along an outline
on the side the user picks; a line is straight (`measure`, 2 points) or through several
points (`path`, spec 12), both behind one distance button whose menu (in `MapPanel`) sets
the remembered `lineTool`; the geometry is pure in `lib/map/measure.ts`, and the panel
snaps the points, as only it has the features) that it feeds `map` events via `apply()`;
`lib/auth/store.svelte.ts` (`AuthStore`:
`user`, `status` unknown/ready/unavailable) and `lib/history/store.svelte.ts` (`HistoryStore`: the
sidebar list, search, optimistic rename/delete). `ChatPanel` owns a `lib/map/split.svelte.ts`
(`MapSplit`: the map's width beside the chat, dragged with the panel's left-edge handle, kept
as a share of the row in `localStorage`).

**Phone layout** (spec 16): `MapPanel` narrower than 64rem (`wide`, a `MediaQuery`). Both
layouts draw "Mõõtmine" with the same `MeasureBox`: wide, in the top-left box; on a phone, with
`touch` (thumb sizes, "Puuduta", nothing the bar's row already shows) in the sheet of
`MeasureBar`. The bar has three states (`sheetState`, owned by `MapPanel`, not stored): `'bar'`
(one row), `'sheet'` (at most half the map) and `'pill'` (hidden). A question opens the sheet and
can't be hidden until answered, except a start question. What the bar and pill say (the table of
states, the hints, the warnings and their order) is pure in `lib/map/bar.ts`; the GPS buttons'
"why not" is in `lib/map/gps-buttons.ts`, shared with `GpsControls`. "Kihid" holds the basemap,
the layers, the legends and the highlight's row; there are no zoom buttons. The view's `padding`
is the height of the bar or sheet (`onheight` → `coverBottom`; 0 with the pill, no bar or the
wide layout), so following, fitting and popups use the visible part of the map: centre through
the view, never on the whole map element. The map's interactions are made with
`onFocusOnly: false`, as its `tabindex` would otherwise stop dragging without the focus.

**GPS** (spec 15): `ChatPanel` owns a `lib/map/gps.svelte.ts` (`GpsTracker`: one
`watchPosition` while any reason wants it, `'lookup'`, `'map'` or `'measure'`; the status,
`insecure` outside a secure context; the screen kept on for `'map'` / `'measure'` through
`lib/map/wake.ts`, the Wake Lock API with `nosleep.js` as fallback) and passes it to
`LocateButton` ("Kus ma olen?", logic in `lib/map/locate.svelte.ts`: `LocateLookup`) and
`MapPanel` (the position dot, "Minu asukoht", `GpsControls`). The tracker knows nothing of
the map: the panel passes its fixes on. `ChatStore.openOnMap({ kind, cadastralId })` opens a
unit or property without the model (a map note, see "Saved chats"). In `MapState`, GPS mode
(`gpsMode`; `gpsTrack` for the multi-point line's "Rada") makes the measuring tools take
points at the position as well as from clicks: a tap point, or a track recorded while walking
(pure helpers in `lib/map/track.ts`: spacing, `simplifyTrack` down to `MAX_LINE_POINTS` on
"Lõpeta", pinned hand-added points kept). A GPS start or end point near an outline asks
whether to put it on the border (`borderQuestion`; the panel sets the finder). **The lock:**
while a track records or is paused (`MapState.recording`), `ChatStore.locked` is true: the
store methods that could switch the map or leave the chat do nothing, `HistoryStore` and
`AuthStore` (option `{ locked }`) refuse, the controls are disabled with
`MSG_TRACK_LOCKED`, a tool switch asks first (`toolSwitch`), and the root layout's
`beforeNavigate` cancels (which also shows the browser's prompt for a reload or closing the
tab). Escape never drops a recording track. **"GPS-rada"** (spec 16), the distance menu's third
row, sets the multi-point line, GPS and track mode at once (`MapState.startTrackMode()`);
"● Alusta" starts recording. Only "Lõpeta" or a confirmed "Katkesta" ends a track: GPS mode can't
be turned off meanwhile (`setGpsMode`), and on a phone the locked ✕ and "GPS" are
`aria-disabled` and say why in the bar. The dev server serves HTTPS for a phone with
`DEV_HTTPS=1` (frontend README).

The root `+layout.svelte` creates one of each store and
provides them via `createContext` (`lib/context.ts`: `getChat`/`getAuth`/`getHistory`), so they
survive navigation. SSR is off (`routes/+layout.ts`). Components only render. Large GeoJSON uses
`$state.raw`. `lib/chat/api.ts` + `sse.ts` read the SSE stream via `fetch` (not `EventSource`) and
skip unknown event types. Dependencies (`streamChat`, the history/auth APIs, `fetchStands`, the
protection and notification fetchers: `MapState`'s third argument, `LandFetchers`; tests that
apply a `parcel` pass fakes) are
injectable for tests. JSON calls go through `lib/http.ts` (`ApiError` carries the backend's
Estonian `detail` and the status). Imports use the `#lib/*` alias.

The chat needs a login: the `(chat)` layout shows nothing until the auth status is known and
sends a logged-out visitor to `/login` (with the backend down, `unavailable`, it shows the chat
with `MSG_UNAVAILABLE`). There is no register page: accounts are limited to `ALLOWED_EMAILS`
(the backend's `/api/auth/register` still works for those). Routes: `/` and `/c/[id]` share the `(chat)` group layout (sidebar,
`ChatPanel`), so the chat stays mounted when a new chat's first `conversation` event `goto`s it to
`/c/<id>` (`replace: true, reset: false`); the pages only reset or `open()` the chat. Route IDs
include the group: `resolve('/(chat)')`, `resolve('/(chat)/c/[id]', { id })`. Plus `/login`.

**Cross-app constants** that must stay in sync: `MAX_INPUT_CHARS` in `lib/chat/history.ts`
mirrors backend `CHAT_MAX_MESSAGE_CHARS` (`config.py`);
`MAX_MEASUREMENTS`/`MAX_AREAS`/`MAX_LINE_POINTS` in `lib/map/measure.ts` and `MAX_NOTES` in
`lib/map/notes.ts` mirror `MAX_LINES`/`MAX_AREAS`/`MAX_LINE_POINTS`/`MAX_NOTES` in
`history/measurements.py`.

## Testing

- No test calls the Anthropic API or live WFS services. `backend/tests/conftest.py` provides a fake
  Anthropic client and a fake WFS (`make_wfs`, an `httpx.MockTransport`) over saved responses in
  `tests/fixtures/{kataster,metsaregister,eelis}/` (EELIS: the fake emulates `BBOX`). Add
  fixtures for new queries.
- No backend test needs Postgres by default: `tests/fakes.py` has an in-memory `FakeDb` with fake
  repos (`down` makes every call fail, `conflict_next_append`, sync seeding helpers), injected into
  the `api` client fixture; `log_in(api, fake_db)` gives a session. `tests/test_repo_contract.py`
  runs the same cases against the fakes and, with `TEST_DATABASE_URL`, against Postgres (rolled-back
  transactions; skipped with "TEST_DATABASE_URL not set" otherwise). Keep the fakes' behaviour in
  step with the Postgres repos.
- Frontend: `*.spec.ts` run in node; `*.svelte.spec.ts` run in a real browser via
  `vitest-browser-svelte`. Vitest requires every test to make an assertion (`requireAssertions`).
  `lib/testing.ts` has a recording fake `fetch` (`fakeFetch`, `json`). Components that tests render
  take stores as props (e.g. `HistorySidebar`) rather than reading the context.

## Conventions

- User-facing text (UI, status messages, errors, model answers) is Estonian; code, comments, tool
  descriptions and docs are English.
- Backend: ruff, line length 100. Frontend: tabs, prettier with svelte + tailwind plugins.
- `frontend/.claude/` enables the Svelte plugin (MCP with docs and `svelte-autofixer`); use it when
  writing Svelte code.
