# Backend

FastAPI backend for the Estonian forest data chatbot. Managed with [uv](https://docs.astral.sh/uv/).

```sh
uv sync                          # install dependencies into .venv
cp .env.example .env             # then set ANTHROPIC_API_KEY
docker compose up -d db          # Postgres, from the repo root
uv run alembic upgrade head      # create or update the tables (never run automatically)
uv run fastapi dev app/main.py   # dev server with reload on http://localhost:8000
uv run pytest                    # tests (no real API calls, no database needed)
uv run ruff check . && uv run ruff format .   # lint + format
```

API docs: http://localhost:8000/docs

## Try the chat endpoint

The chat and the map endpoints need a session (else `401 "Palun logi sisse."`): log in once
with an email in `ALLOWED_EMAILS` (see "Accounts and saved chats"), saving the cookie in
`jar`, and pass `-b jar`.

```sh
curl -c jar -X POST http://localhost:8000/api/auth/login \
  -H "Content-Type: application/json" -d '{"email":"oliver@example.ee","password":"salasõna123"}'
curl -N -b jar -X POST http://localhost:8000/api/chat \
  -H "Content-Type: application/json" \
  -d '{"conversation_id":null,"message":"Mis on eraldis?"}'
```

The response is a Server-Sent Events stream: `text` events (`{"delta": "..."}`), `status` events
while a tool runs (`{"message": "Otsin katastriüksust 21401:001:0123…"}`), `map` events after a
tool run that found something to show (see below), a `source` event after each tool run that
found data (`{"source": "Keskkonnaagentuur, metsaregister", "detail": "inventeeritud 2012–2022"}`,
for the sources line under the answer; right after that tool's `map` event), an optional `error`
event (`{"message": "..."}`), and always a final `done` event. Try a parcel lookup with
`"message": "Räägi katastriüksusest 21401:001:0123"`, or forest stands with
`"message": "Millised eraldised on katastriüksusel 21401:001:0123?"`.

A `map` event carries geometry for the map panel; it goes to the browser only, never to the model:

```json
{"layer": "parcel", "scope": "ky:21401:001:0123", "cadastral_id": "21401:001:0123", "geojson": {"type": "FeatureCollection", "features": [...]}, "highlight": null, "outline": null}
```

`scope` says what the map shows, one at a time: `ky:<cadastral_id>` (one unit),
`kinnistu:<property>` (a whole property) or `otsing:<name>|<place>` (search matches).
`cadastral_id` is set in a `ky:` scope and null otherwise. An event of another scope switches
the map, except a `stand` event `ky:U` while the map shows a property that has unit `U`: it only
sets the highlight (`history/rules.py:stays_in_scope`, mirrored in the frontend's `MapState`).

`layer` is one of:
- `parcel`: unit outlines (features have `properties.cadastral_id`, and `name` for a property's
  units);
- `property`: a property's outer boundary, the union of its units (`name`, `unit_count`);
- `stands`: all stand polygons; a property's stands also carry `cadastral_id`;
- `stand`: one stand to highlight, its name in `highlight`, and its unit's outline in `outline`
  (drawn when the highlight switches the map; a stand is never shown without its unit);
- `matches`: search matches, every unit of every match, with `n` (the number in the bot's list),
  `name`, `municipality` and `cadastral_id`.

Stand features have `properties.stand` (the name), `main_species_code` (`"MA"`), `main_species`
(`"mänd"`) and `area_ha`. Coordinates are EPSG:4326, `[lon, lat]`. The 255-stand sample parcel is
about 350 KB as one event. Tools that list stands always send the unit outlines first; if those
can't be fetched, nothing goes on the map.

The map's "Eraldised" checkbox gets the stand polygons without a model call:

```sh
curl -b jar http://localhost:8000/api/map/stands/21401:001:0123
# 200 {"cadastral_id": "...", "geojson": <FeatureCollection, empty if no stands>}
# 422 invalid cadastral number, 503 the forest register did not respond
```

It runs the `list_forest_stands` tool with the same WFS client and cache as the chat, so the
forest register is asked once whichever comes first. For a property, the checkbox asks for the
stands of all its units, by any one unit's number (the panel uses the smallest):

```sh
curl -b jar http://localhost:8000/api/map/property-stands/28401:001:0640
# 200 the same shape; each stand feature has its cadastral_id. A unit without a property
#     gives its own stands.
# 422 invalid cadastral number, 409 the property has more than MAX_PROPERTY_UNITS units,
# 503 the cadastre or the forest register did not respond (the detail says which)
```

The map popup gets one stand's composition the same way, also without a model call:

```sh
curl -b jar http://localhost:8000/api/map/stands/21401:001:0123/SJ286-14
# 200 {"cadastral_id", "stand", "area_ha", "mean_age", "inventory_date", "storeys": [...]}
# 422 invalid cadastral number or stand name, 404 no such stand, 409 several stands with
# this name, 503 the forest register did not respond
```

### Finding land by name, and whole properties (spec 07)

- `find_properties(name, place?)`: properties (kinnistud) by the name of their units, narrowed by
  a municipality, settlement or county. Exact name with case variants; a name prefix only as a
  fallback when a place is given. Matches are grouped by property: one match is shown at once,
  2–`SEARCH_MAX_PROPERTIES` (8) become a numbered list with a `matches` map event, more ask for
  a place. At most `SEARCH_FETCH_LIMIT` (200) units are read per search (the WFS `count`).
- `get_property(cadastral_id, property_id)`: the whole property, from any of its units or from
  its property number (give one, '' for the other): totals, a unit list (at most
  `MAX_UNITS_IN_RESULT`, 30) and the map (units plus the outer boundary, made with shapely).
  `get_cadastral_unit` also reports how many units the unit's property has.
- `list_property_stands(cadastral_id, property_id)`: the stands of every unit of the property in
  one result, each with its unit; refuses properties with more than `MAX_PROPERTY_UNITS` (20)
  units.

The property number (`kinnistu`) is the land register's kinnistu number (confirmed, see
`docs/data-notes.md` §1.2): the bot shows it and takes it as input. Cadastral numbers remain the
main key: the map and the stand links work with them.

### Nature protection (spec 08, spec 09)

`tools/protection.py` looks up what lies within `PROTECTION_RADIUS_M` (500 m) of a unit or a
property in 14 layers of the EELIS WFS (Keskkonnaagentuur): kaitsealad and their zones,
hoiualad, Natura 2000 sites, vääriselupaigad, protected single objects and their zones, the
sites of category III protected species (animals, plants, fungi and lichens) and forest
compensation zones (`toetus_mets`: zones where a nature-protection forest compensation is paid,
often the only public trace of a species protection site). One
`BBOX` request per layer, all at once, through the shared WFS client and cache; the box is the
land's bounds grown by the radius, written with a fixed float format, so nothing from the user
reaches the filter. Each feature is measured against the land in local metres (shapely): it
`overlaps` only if it reaches more than `PROTECTION_EDGE_M` (5 m) into the land, otherwise it
`borders` (within 5 m) or is `nearby`. **A failed layer fails the whole lookup**, so the bot
never reports "nothing protected" because a layer was missing. See `docs/data-notes.md` §6.

- `get_cadastral_unit` and `get_property` add a `protection` summary to their result (after
  `property_unit_count` / `units_truncated`): the areas (overlapping first, at most
  `MAX_PROTECTION_AREAS`), key habitat counts, the objects (at most `MAX_PROTECTION_OBJECTS`);
  then `compensation_zones` (the ones on the land, largest first, each with `in_listed_area`:
  whether at least `PROTECTION_LISTED_AREA_SHARE` of it lies in the public strict zones,
  limited zones, kaitsealad and hoiualad), `compensation_zones_nearby` (a count), `species`
  (one per species on the land: its largest share and latest observation, at most
  `MAX_PROTECTION_SPECIES`), `species_truncated` and `species_nearby` (distinct species with
  sites only nearby); never geometry, `liik_id` or a species site's `kr_kood`. EELIS down: `{"error": "service_unavailable", …}` and the tool still answers;
  a property over `MAX_PROPERTY_UNITS`: `{"skipped": "too_many_units"}`; no geometry: `null`.
  When something was found, the tool adds `Citation("Keskkonnaagentuur, EELIS")` to its
  `citations`.
- The map gets the layer from two endpoints, never as a `map` event:

```sh
curl -b jar http://localhost:8000/api/map/protection/21401:001:0123
curl -b jar http://localhost:8000/api/map/property-protection/28401:001:0640   # any unit of it
# 200 {"cadastral_id": "...", "geojson": <FeatureCollection, empty if nothing within 500 m>}
#     properties: kind, label, name, relation, distance_m, overlap_pct; code, manager, zone,
#     protected_area, contract, habitat_type, zone_width_m, species_latin, taxon, observed,
#     area_type, in_listed_area only when they have a value
# 422 invalid cadastral number, 409 the property has more than MAX_PROPERTY_UNITS units,
# 503 EELIS or the cadastre did not respond (the detail says which)
```

  `relation` and `overlap_pct` are measured against the scope's land, so the property endpoint
  can differ from the unit endpoint for the same area. A tool run and the endpoint for the same
  land send the same requests, so EELIS is asked once.

Settings (`.env`, defaults in `config.py`): `EELIS_WFS_URL`, `PROTECTION_RADIUS_M` (500),
`PROTECTION_EDGE_M` (5), `MAX_PROTECTION_AREAS` (15), `MAX_PROTECTION_OBJECTS` (10),
`MAX_PROTECTION_SPECIES` (10), `PROTECTION_LISTED_AREA_SHARE` (0.9).

### Forest notifications (spec 13)

`tools/notifications.py` looks up the valid forest notifications (metsateatised) on a unit or a
property in `metsaregister:teatis` (the forest register WFS, `FOREST_WFS_URL`). Like protection,
it is not a tool of its own. **Found by shape, not by number:** one `BBOX` request with the
land's bounds (no radius, fixed float format, the same helpers as protection), then a row is
kept only if its polygon reaches more than `PROTECTION_EDGE_M` (5 m) into the land, so
neighbours' notifications that only touch the boundary are dropped, and notifications filed
under a former cadastral number are still found (`filed_for`). Rows valid until before today
are dropped. The request lists its fields, so the decision text (`otsuse_pohjendus`) is never
fetched. See `docs/data-notes.md` §7.

- `get_cadastral_unit` and `get_property` add a `notifications` summary to their result (after
  `protection`), looked up at the same time as protection: `count`, `area_ha`, `volume_m3` (the
  known volumes) and `volume_missing`, `by_work_type` (largest area first), `valid_until`
  (first and last), and `items` (at most `MAX_NOTIFICATIONS`, then `items_truncated`; each
  with `number`, `cadastral_id`, `filed_for` only when it differs, `stand`, `work_type`,
  `area_ha`, `volume_m3`, `decided`, `valid_until`). Never geometry, the work code or the
  decision text. Register down: `{"error": "service_unavailable", …}` and the tool still
  answers; a property over `MAX_PROPERTY_UNITS`: `{"skipped": "too_many_units"}`; no
  geometry: `null`. When something was found, the tool adds
  `Citation("Keskkonnaagentuur, metsaregister")` after its own and before EELIS's.
- The map gets the layer from two endpoints, never as a `map` event:

```sh
curl -b jar http://localhost:8000/api/map/notifications/86301:004:0446
curl -b jar http://localhost:8000/api/map/property-notifications/86301:004:0445   # any unit of it
# 200 {"cadastral_id": "...", "geojson": <FeatureCollection, empty if none>}
#     properties: number, cadastral_id, filed_for (only when set), stand, work_type,
#     work_code, group (clear_cut | regeneration | tending | other), area_ha, volume_m3,
#     decided, valid_until; the polygon is the notification's own
# 422 invalid cadastral number, 409 the property has more than MAX_PROPERTY_UNITS units,
# 503 the forest register or the cadastre did not respond (the detail says which)
```

  A tool run and the endpoint for the same land send the same request, so the register is
  asked once.

Setting: `MAX_NOTIFICATIONS` (30), the items listed for the model.

### Where am I, and opening without the model (spec 15)

"Kus ma olen?" in the frontend sends the phone's position to `units-near` and opens the chosen
unit or its property on the map without a model call. Only the cadastre is asked (one `BBOX`
request around the point, see `docs/data-notes.md` §1.3). The position is never logged.

```sh
curl -b jar "http://localhost:8000/api/map/units-near?lon=24.494205&lat=58.209985"
# 200 {"units": [{"cadastral_id", "address", "place", "property_id", "area_ha", "inside",
#      "distance_m"}], "fetched_at"}: the units containing the point (inside, 0 m) first,
#      then those within 50 m by distance, at most 5; no geometry; [] when none
# 422 "Asukoht ei ole Eestis." (also for a missing or non-numeric value),
# 503 the cadastre did not respond
# 422 invalid cadastral number, 404 no such unit or (property) a unit without a property
# number, 503 the cadastre did not respond
```

At startup the app loads the forest register code lists (species, site types, ownership forms,
storeys). If the service is down, it starts anyway and the forest tools retry the load (at most
once per minute); until then they show raw codes.

## Accounts and saved chats

Users register and log in with an email and a password (argon2id hashes). The session is an
HttpOnly cookie, `sookurg_session`, backed by the `sessions` table (only the SHA-256 of the token
is stored; fixed lifetime `SESSION_TTL_DAYS`, `Secure` from `SESSION_COOKIE_SECURE`).

Only the emails in `ALLOWED_EMAILS` (comma-separated, case-insensitive; empty means no one) can
use an account: register answers `403` for any other email, login answers the usual `401` "Vale
e-post või parool.", and a session whose user is not in the list counts as logged out (so
removing an email ends that user's sessions at once). Set it in `.env` for local use too.

Every error
before streaming is JSON `{"detail": "<Estonian text>"}`. If Postgres is down, endpoints that need
it answer `503 {"detail": "Andmebaas pole kättesaadav."}` and log one `db_unavailable` line; the
app itself starts without the database, but the chat and the map endpoints check the session,
so they answer 503 too.

Mutating endpoints (the auth POSTs, conversation PATCH/DELETE, the chat) reject a request
whose `Origin` header is present and differs from the request's own origin: `403 "Päring tuli
võõralt lehelt."`. This also covers register and login (against login CSRF). The frontend's dev
proxy keeps the browser's `Host`, which is what makes this pass, so don't add `changeOrigin`
there. Over HTTPS (`DEV_HTTPS=1`, for a phone) the proxy also sends `X-Forwarded-Proto`, which
uvicorn trusts from 127.0.0.1, so the backend sees the browser's `https` scheme. Behind another
proxy (a host's TLS edge), uvicorn must trust that proxy's headers too (`--forwarded-allow-ips`),
or every mutating request gets this 403. curl sends no `Origin`, so the examples below work as they are.

```sh
# -c saves the cookie, -b sends it
curl -c jar -X POST http://localhost:8000/api/auth/register \
  -H "Content-Type: application/json" -d '{"email":"oliver@example.ee","password":"salasõna123"}'
# 201 {"id", "email"}; 422 bad email or a password not 8–128 chars; 403 the email is not in
# ALLOWED_EMAILS; 409 the email is taken. The frontend has no register page: this is the way
# to create an account (on Railway, against the frontend's domain).
curl -c jar -X POST http://localhost:8000/api/auth/login \
  -H "Content-Type: application/json" -d '{"email":"oliver@example.ee","password":"salasõna123"}'
# 200 {"id", "email"}; 401 "Vale e-post või parool." (the same for an unknown email)
curl -b jar http://localhost:8000/api/auth/me
# 200 {"id", "email"}; 401 "Palun logi sisse." when logged out
curl -b jar -c jar -X POST http://localhost:8000/api/auth/logout
# always 204; deletes the session and clears the cookie
```

The conversations API needs the session (401 otherwise). Another user's conversation, or a
malformed ID, is answered like a missing one: `404 "Vestlust ei leitud."`.

```sh
curl -b jar "http://localhost:8000/api/conversations?q=boniteet"
# 200 [{"id", "title", "created_at", "updated_at"}], newest first, at most
# CONVERSATION_LIST_LIMIT; q (optional, max 200 chars) matches the title or any message
curl -b jar http://localhost:8000/api/conversations/<id>
# 200 {"id", "title", "created_at", "updated_at",
#      "messages": [{"role", "content", "error", "stopped", "sources", "stands_scope"}],
#      "map_events": [...],   # the final map state: at most one event per layer, in order
#      "measurements": {...} | null}   # null when none, or measured in another scope than
#                                      # the chat's final map scope
curl -b jar -X PATCH http://localhost:8000/api/conversations/<id> \
  -H "Content-Type: application/json" -d '{"title":"Minu mets"}'
# 200 the summary; 422 "Pealkiri peab olema 1–100 märki pikk."
curl -b jar -X DELETE http://localhost:8000/api/conversations/<id>   # 204
curl -b jar -X DELETE http://localhost:8000/api/conversations        # 204, deletes all
curl -b jar -X DELETE http://localhost:8000/api/conversations/<id>/last-turn
# 204, for "Proovi uuesti": only when the last answer has an error and was not stopped,
# otherwise 409 "Viimast vastust ei saa uuesti küsida."
curl -b jar -X PUT http://localhost:8000/api/conversations/<id>/measurements \
  -H "Content-Type: application/json" \
  -d '{"version":3,"scope":"ky:21401:001:0123","lines":[{"points":[[24.51,58.06],[24.52,58.07]]}],"areas":[],"notes":[]}'
# 204; replaces the chat's measurements (spec 11 §4.1); lines, areas and notes all empty store
# NULL. Doesn't change updated_at. 422 "Mõõtmised on vigased." for any bad shape, version != 3,
# a non-finite number, more than MAX_LINES lines, MAX_AREAS areas or MAX_NOTES notes, the other
# limits of history/measurements.py, or a body over MEASUREMENTS_MAX_BYTES (2 MB)
curl -b jar -X POST http://localhost:8000/api/conversations/open-map \
  -H "Content-Type: application/json" \
  -d '{"conversation_id":null,"kind":"property","cadastral_id":"21401:001:0123"}'
# 200 {"conversation": {"id", "title"}, "title", "events", "citations"}: opens the unit or its
# property (the map events get_cadastral_unit / get_property would emit, scope ky:… /
# kinnistu:…; cadastre only) and stores it as a map note (role "map"); null starts a chat
# named after the note. 404 another user's chat, 409 "Vestlust muudeti samal ajal. Proovi
# uuesti.", 422 a bad number, 404 an unknown unit or one without a property, 503 the cadastre
# did not respond; nothing stored on an error
```

### `POST /api/chat`

Every chat is saved. `ChatRequest` takes only the new message; the server loads and stores the
history. Both keys are required (send `"conversation_id": null` to start a new conversation)
and nothing else is accepted (else a 422). It needs a session: without one the answer is `401`
before any model call.

```jsonc
{ "conversation_id": "3f0c…" | null, "message": "Aga kvartal?" }
```

401, 404, 409 ("Selles vestluses on vastus juba pooleli.": another tab is
answering in it), 422 and 503 come back as plain responses before any streaming. The stream then
starts with a `conversation` event, `{"id": "3f0c…", "title": "…"}`, also for an existing
conversation, followed by the usual events.

```sh
curl -N -b jar -X POST http://localhost:8000/api/chat \
  -H "Content-Type: application/json" -d '{"conversation_id":null,"message":"Mis on boniteet?"}'
```

`app/history/turn.py` wraps `run_turn`, which knows nothing about any of this:

1. It creates the conversation when the ID is `null`, titled from the message (at most 60
   chars, cut at a word boundary).
2. It builds the model history from the stored rows (`history/rules.py:build_history`).
3. Before calling the model, it stores the user message and an assistant placeholder
   (`content=""`, `error="Vastus jäi pooleli."`).
4. On `done`, it overwrites the placeholder with the text, sources, `stands_scope` (the scope of
   the answer's `stands` event, for stand links), `map` events and the last error.
5. When the client goes away ("Peata"), it saves what arrived so far with `stopped=true`. The
   write runs as a shielded task, so the cancellation doesn't cut it off.

If the server died mid-answer, the placeholder stays; `last-turn` accepts it, so the answer can
be retried.

## Layout

```
app/
  main.py            # app, lifespan (logging, Anthropic client, WFS client, code lists,
                     # DB engine), routers, the 503 handler
  config.py          # settings from .env (defaults here; .env overrides)
  auth.py            # password hashing (argon2), session tokens, the session cookie
  codes.py           # forest register code lists (kl_*) + development classes; lazy reload
  logging.py         # JSON-lines logging
  api/
    chat.py          # POST /api/chat: the two request shapes, SSE encoding
    auth.py          # /api/auth: register, login, logout, me
    conversations.py # /api/conversations: list and search, get, rename, delete, last-turn
    errors.py        # DatabaseUnavailable -> 503 "Andmebaas pole kättesaadav."
    map.py           # GET /api/map/stands/{cadastral_id}[/{stand}],
                     # /api/map/property-stands/{cadastral_id}: stand polygons and one
                     # stand's composition for the map; /api/map/protection/{cadastral_id}
                     # and /api/map/property-protection/{cadastral_id}: the protection layer;
                     # /api/map/notifications/{cadastral_id} and
                     # /api/map/property-notifications/{cadastral_id}: the notification layer
    deps.py          # shared dependencies (Anthropic client, ToolDeps, repos, current user,
                     # the Origin check); tests override them
  agent/             # UI-independent: yields events, knows nothing about HTTP
    chat.py          # run_turn(): the tool-use loop around streamed Claude calls
    events.py        # TextEvent, StatusEvent, MapEvent, SourceEvent, ErrorEvent, DoneEvent,
                     # ConversationEvent (yielded by the history layer, not the agent)
    messages.py      # ChatRequest / ChatMessage + history validation
    prompts/system.md
  tools/
    base.py          # Tool, ToolOutput (model_result / is_error / map / citations), MapUpdate,
                     # Citation, ToolDeps
    registry.py      # TOOLS list -> definitions for Claude, lookup by name
    validation.py    # shared input checks: cadastral numbers, property numbers, names and
                     # places (only validated values go into CQL)
    units.py         # cadastre lookups shared by the unit and property tools, Property
    geometry.py      # a property's outer boundary (shapely union)
    property_search.py    # name and place variants, the search's CQL filters
    cadastral_unit.py     # get_cadastral_unit
    forest_stands.py      # list_forest_stands
    stand_composition.py  # get_stand_composition
    find_properties.py    # find_properties
    get_property.py       # get_property
    property_stands.py    # list_property_stands
    protection.py         # the EELIS protection lookup (not a tool): summary for the unit
                          # and property tools, FeatureCollection for the map endpoints
    notifications.py      # the forest notification lookup (not a tool), the same way
  db/                # the only place with SQL
    engine.py        # async engine + session factory (created at startup, connects lazily)
    models.py        # users, sessions, conversations, messages
    repo.py          # UserRepo / ConversationRepo protocols + Postgres implementations
  history/           # saved chats, on top of the agent
    rules.py         # make_title, build_history, final_map_events (pure)
    turn.py          # a saved turn: run_turn wrapped with loading and storing the history
  wfs/
    client.py        # WfsClient.get_features(): GeoJSON, optional filter and propertyName,
                     # timeout, one retry, logging
    cache.py         # in-memory TTL cache keyed by the full request URL
alembic/             # migrations; env.py reads DATABASE_URL from the settings
tests/               # no test calls the Anthropic API or the live services
  conftest.py        # fake Anthropic client; fixture_server: a fake WFS over the fixtures;
                     # the `api` client with the fake repos injected; log_in(api, fake_db)
  fakes.py           # in-memory FakeDb + repos with Postgres's behaviour; `down`,
                     # `conflict_next_append`, sync seeding (add_user/add_session/add_conversation)
  test_repo_contract.py  # one set of repo tests: the fakes always, Postgres with TEST_DATABASE_URL
  fixtures/kataster/ # saved cadastre responses
  fixtures/metsaregister/  # saved forest register responses (stands, composition, kl_*;
                           # teatis_<sample>.json, for which the fake WFS emulates BBOX)
  fixtures/eelis/    # saved EELIS responses, <layer>_<sample>.json; the fake WFS emulates BBOX
```

## The agent loop

Each user turn runs `run_turn()`: stream Claude's answer, append its full content (thinking, text
and `tool_use` blocks) unchanged, run any requested tools concurrently, yield a `map` event and
then a `source` event per citation, for each tool output (in `tool_use`
order), send all `tool_result` blocks back
in one user message, repeat. At most `MAX_TOOL_CALLS_PER_TURN` (6) tool calls per turn;
after that, tool calls get an error result, and if the model still insists the turn ends with an
`error` event. Tool calls live only inside one turn: the browser sends text-only history.

Log lines (JSON on stdout): one `llm_call` per model request (with `iteration`, `tool_calls`), one
`tool_call` per tool run, one `wfs_request` per WFS lookup (with `cache_hit`), one `map` per map
event (`layer`, `scope`, `feature_count`, `bytes`; no coordinates), one `map_stands` per request
to the stands endpoint, one `map_property_stands` per request to the property stands endpoint,
one `map_stand` per request to the composition endpoint, and one `map_protection` /
`map_property_protection` per request to the protection endpoints, and one `map_notifications` /
`map_property_notifications` per request to the notification endpoints (both with
`feature_count`). Also one
`chat_request` per chat (`conversation_id`, `message_count`); `auth_register`,
`auth_login` and `auth_logout` with `user_id` and the status (never the email or the password);
one `db_unavailable` per request that couldn't reach Postgres; and `history_save_failed` /
`history_save_skipped` when a saved answer couldn't be stored.

## How to add a tool

1. Add a module in `app/tools/`, e.g. `forest_stands.py`, that builds a `Tool`:
   - `name`, `description` (English, for the model) and `input_schema` (JSON Schema with
     `required` and `additionalProperties: false`; tools are sent with `strict: true` and
     `eager_input_streaming: true`).
   - `status_message(input) -> str`: the Estonian status line shown while it runs.
   - `async run(input, deps) -> ToolOutput`. **Validate the input yourself first** (eager input
     streaming skips the API's validation), and only put validated values into CQL filters.
     Return compact JSON in `model_result` with `source` and `fetched_at`, or `error` + `message`
     with `is_error=True`. Put any geometry in `map` (a tuple of `MapUpdate`s: layer, scope,
     FeatureCollection, and the cadastral number in a `ky:` scope; `unit_map()` builds one),
     never in `model_result`; each reaches the browser as a `map` event. Never send stands
     without their unit outlines.
     For found data, set `citations` (a tuple of `Citation`s: source name and an Estonian
     date note); each reaches the browser as a `source` event, after the tool's `map` events.
   - Use `deps.wfs` (shared client with cache and retry), `deps.settings` and `deps.codes`
     (code lists; call `deps.codes.ensure_loaded(...)` before using them).
2. Add it to `TOOLS` in `app/tools/registry.py`.
3. Mention it in `app/agent/prompts/system.md` (what it can answer, how to cite it).
4. Test it with saved fixtures in `tests/fixtures/` and `tests.conftest.make_wfs` (an
   `httpx.MockTransport`).

## The database layer

Routers and `history/turn.py` depend on the `UserRepo` and `ConversationRepo` protocols in
`app/db/repo.py`, through `get_user_repo` / `get_conversation_repo` in `api/deps.py`; tests swap
in the fakes from `tests/fakes.py`. Every conversation lookup is scoped by `user_id`.

- The repos take an injectable `clock=` (default `utc_now`), so tests are deterministic.
  `create_session(token_hash, user_id, ttl)` gets the lifetime and computes `expires_at` itself.
- `get_conversation(..., map_events=False)` skips the large GeoJSON when only the text history
  is needed (a saved turn). List and search never select `map_events` or `measurements`.
- `set_measurements` returns False for a missing or another user's conversation and leaves
  `updated_at` alone, so measuring doesn't reorder the sidebar.
- A connection failure raises `DatabaseUnavailable`, which `api/errors.py` turns into the 503.
- `append_turn` raises `TurnConflict` when two tabs store a turn at the same position.

Repository tests go in `tests/test_repo_contract.py`. Every case runs against the fakes and,
when `TEST_DATABASE_URL` is set, against Postgres too (each test in a rolled-back transaction;
the schema comes from `alembic upgrade head` once per session):

```sh
TEST_DATABASE_URL=postgresql+asyncpg://sookurg:sookurg@localhost:5432/sookurg_test uv run pytest
```

## How to add a migration

1. Change the models in `app/db/models.py`, and the repos and fakes to match.
2. With Postgres running and migrated to the previous head:
   `uv run alembic revision --autogenerate -m "add something"`. `alembic.ini` has no URL;
   `alembic/env.py` reads `DATABASE_URL` from the settings. A post-write hook runs ruff on the
   new file in `alembic/versions/`.
3. Read the generated file and fix what autogenerate misses (renames, server defaults, check
   constraints), then run `uv run alembic upgrade head`.
4. Run the tests with `TEST_DATABASE_URL` set: the migration smoke test goes up, down and up
   again.
