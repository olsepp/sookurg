# Spec 02: Tool loop and the cadastral unit tool

> Second step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md). Builds on [spec 01](01-basic-chat.md).
> Data details: [docs/data-notes.md](../docs/data-notes.md).
> Goal: the bot can look up a cadastral unit by its number and answer from live data from
> Maa- ja Ruumiamet. This step also turns the single Claude call into a tool-use loop that later
> tools plug into.

## 1. Goal

The user asks "Räägi katastriüksusest 21401:001:0123". Claude calls `get_cadastral_unit`; the
backend validates the number, fetches the parcel from the cadastre service and returns a compact
summary. Claude then answers in Estonian with the location, area, land-use purpose, land cover
(including forest land) and ownership form, citing Maa- ja Ruumiamet and the data date. While the
tool runs, the UI shows "Otsin katastriüksust 21401:001:0123…".

## 2. Scope

### In
- Agent loop with tool use (max 6 tool calls per user turn).
- A small tool framework: a tool registry, so adding a tool means adding one module.
- `get_cadastral_unit` tool.
- WFS client: async `httpx`, timeout, one retry, in-memory TTL cache.
- `status` SSE event, and the frontend showing it.
- System prompt update for tool use and citing sources.
- Fixture-based tool tests, agent-loop tests with a fake client, and a first small eval set.

### Out
- Forest stands and composition (spec 03).
- The map and `map` events (spec 04). The tool keeps the parcel boundary out of Claude's input; it
  is simply not sent anywhere yet.
- Keeping tool results across turns (see §4.5).

## 3. The tool: `get_cadastral_unit`

### Definition (sent to Claude)
- `name`: `get_cadastral_unit`
- `description` (English, for the model): looks up an Estonian cadastral unit (katastriüksus) by its
  cadastral number in the national cadastre (Maa- ja Ruumiamet). Returns location, total area,
  land-use purposes, land-cover areas including forest land, and ownership form. Use it whenever
  the user mentions a cadastral number or asks about a specific parcel.
- `input_schema`: `{ "cadastral_id": string }`, described as format `NNNNN:NNN:NNNN`, e.g. `21401:001:0123`.
  `required: ["cadastral_id"]`, `additionalProperties: false`.
- `strict: true`, so the arguments always match the schema.
- `eager_input_streaming: true`. This is the SDK guidance for streamed requests with client tools.
  It turns off the API's own input validation, which is fine because the tool validates its input
  anyway (below).

### Input handling (before any network call)
- Accept small variations: surrounding spaces. Don't guess missing digits.
- Validate against `^\d{5}:\d{3}:\d{4}$`. On failure, return a model-readable error, not an empty
  result: `{"error": "invalid_cadastral_id", "message": "Cadastral number must have the format NNNNN:NNN:NNNN, e.g. 21401:001:0123. Got: '...'."}`.
- Only a validated value is ever put into the `CQL_FILTER`. This closes the CQL injection risk.

### Request
`ky_kehtiv` GetFeature, filtered by `tunnus`, `srsName=EPSG:4326`, as in data-notes §1.
The service URL comes from config (`CADASTRE_WFS_URL`; set the default to the `.../kataster/wfs`
endpoint, which is verified).

### Result returned to Claude (compact JSON, no geometry)
```json
{
  "found": true,
  "cadastral_id": "21401:001:0123",
  "county": "Pärnu maakond",
  "municipality": "Häädemeeste vald",
  "settlement": "Piirumi küla",
  "address": "Surju metskond 4",
  "area_ha": 634.88,
  "land_use_purposes": [{ "name": "Kaitsealune maa", "share_pct": 100 }],
  "land_cover_ha": { "forest": 510.41, "arable": null, "grassland": 2.05, "yard": null, "other": 122.42 },
  "ownership": "Riigiomand",
  "note": "Pindala on ebatäpne",
  "registered": "2019-04-16",
  "last_changed": "2026-10-17",
  "source": "Maa- ja Ruumiamet, katastriregister",
  "fetched_at": "2026-11-08T14:00:00Z"
}
```
- Areas: m² → ha, rounded to 2 decimals. `null` stays `null` (= none), never 0.
- Dates: strip the `Z` suffix and return `YYYY-MM-DD`.
- Land-use purposes: drop empty slots. Map codes to names: `KAITSEALUNE_MAA` → "Kaitsealune maa".
  Start with a generic rule (lower-case, underscores → spaces, capital first letter), plus a small
  override table for any code where the rule gives wrong spelling. Check a few real codes during
  implementation (data-notes §4).
- Leave out `maks_hind` (taxable value) and admin IDs; see data-notes §1.
- **Not found:** `{"found": false, "cadastral_id": "...", "message": "No valid cadastral unit with this number in the cadastre.", "source": ..., "fetched_at": ...}`.
- **Service failure** (timeout or 5xx after the retry): `{"error": "service_unavailable", "message": "The cadastre service did not respond. Try again later.", "source": ...}`, sent with `is_error: true`.

### Geometry
The tool returns the parcel boundary to the agent loop separately from the model result (§4.2).
Nothing uses it yet; spec 04 will send it as a `map` event.

## 4. Backend design

### 4.1 Layout (new and changed files)
```
backend/app/
  config.py               # + wfs settings, tool limits (most already exist)
  wfs/
    client.py             # WfsClient: get_features(url, type_name, cql_filter) -> GeoJSON dict
    cache.py              # small TTL cache keyed by the full request URL
  tools/
    base.py               # Tool protocol, ToolOutput (model_result, geometry, is_error)
    registry.py           # list of tools -> definitions for Claude, lookup by name
    cadastral_unit.py     # get_cadastral_unit
  agent/
    chat.py               # run_turn becomes the tool loop
    events.py             # + StatusEvent
    prompts/system.md     # updated
tests/
  fixtures/kataster/      # already saved: found + not found
  test_wfs_client.py
  test_tool_cadastral_unit.py
  test_agent.py           # extended with tool-loop cases
```

### 4.2 Tool interface
Each tool module defines:
- `name`, `description`, `input_schema`: what Claude sees.
- `status_message(input) -> str`: the Estonian status line, e.g. "Otsin katastriüksust 21401:001:0123…".
- `async run(input, deps) -> ToolOutput`, where `ToolOutput` has:
  - `model_result: dict`: the compact JSON for Claude, always with `source` and `fetched_at`, or an
    `error` + `message`
  - `is_error: bool`
  - `geometry: dict | None`: GeoJSON for the map later. Never sent to Claude.

`deps` carries the shared `WfsClient` and settings, so tests can inject a fake client.
Adding a tool = one new module + one line in `registry.py`.

### 4.3 WFS client
- One shared `httpx.AsyncClient`, created in the app lifespan like the Anthropic client.
- Timeout `HTTP_TIMEOUT_SECONDS` (10 s). On a timeout, connection error or 5xx, retry once, then raise
  a `WfsError` that the tool turns into its `service_unavailable` result.
- Cache: in-memory, TTL `CACHE_TTL_SECONDS` (1 h), keyed by the full request URL. Cache only
  successful responses (including "not found"), never errors.
- Build query parameters with `httpx` `params=`, not string concatenation, so values are encoded properly.
- Log one JSON line per request: `event: "wfs_request"`, layer, `duration_ms`, `cache_hit`,
  `feature_count`, `error`.

### 4.4 Agent loop (`run_turn`)
A manual loop rather than the SDK's beta tool runner, because the loop must stream text to the UI
as it arrives, emit `status` events, and own the tool-call limit. Per user turn:

1. Call `client.messages.stream(...)` with the system prompt, the tool definitions and the messages.
   Yield `TextEvent`s as text streams in. Get the final message.
2. Append the assistant's **full** `content` (text, thinking and `tool_use` blocks, unchanged) to the
   working message list. Don't keep only the text: the API needs the blocks as they were.
3. If `stop_reason` is `tool_use`:
   - For each `tool_use` block: yield a `StatusEvent`, look the tool up, and run it. An unknown tool
     name or an exception becomes an error `tool_result` with `is_error: true`. Never crash the turn.
   - Run several tool calls from one response concurrently, and return **all** their `tool_result`
     blocks in **one** user message.
   - Go back to step 1.
4. Otherwise handle `stop_reason` as in spec 01 (`end_turn` → done; `refusal`, `max_tokens` → error
   event) and stop.

**Limit:** count tool calls across the turn. Once `MAX_TOOL_CALLS_PER_TURN` (6) is reached, answer any
further `tool_use` with an error result ("Tool call limit reached for this question; answer with
the information you already have or explain what is missing"). If the model still asks for tools
after that, end the turn with an Estonian `error` event. This keeps the loop bounded.

**Logging:** keep one `llm_call` line per model request. Add `iteration` and `tool_calls` to it, and
write one `tool_call` line per tool run: name, input, `duration_ms`, `is_error`.

### 4.5 History across turns
The browser still sends text-only history (spec 01 contract unchanged). Tool calls and results live
only inside one turn on the backend. If the user asks a follow-up about the same parcel, Claude
sees its own earlier answer, and can call the tool again if it needs a detail; the cache makes
that cheap. This keeps the frontend simple. Revisit if follow-ups feel weak.

### 4.6 Status event
New SSE event `status` with `{"message": "Otsin katastriüksust 21401:001:0123…"}`, emitted when a
tool starts. The frontend from spec 01 already ignores unknown events, so the backend can ship first.

## 5. System prompt changes

- Replace "you cannot look up parcels" with what the bot can do now: look up a cadastral unit with
  `get_cadastral_unit`. Forest stands (eraldised) and their composition are still not supported:
  say so, and point to register.metsad.ee.
- **Facts only from tools:** every fact or number about a specific parcel must come from a tool
  result in this conversation. Never fill gaps from general knowledge, never estimate.
- **Cite the source and date:** when giving parcel data, name Maa- ja Ruumiamet and when the data
  was last changed (`last_changed`).
- **Errors:** relay invalid-format, not-found and service errors plainly, in Estonian. For an invalid
  number, show the expected format.
- **Readable output:** areas in hectares; a short summary first, then the details (a small table
  works well for land cover).
- If the user writes a number without a clear request, look it up and summarise.
- Keep the prompt static (no dates or per-request text), so it can be cached later.

## 6. Frontend changes

- `ChatEvent` gets `{ type: 'status'; message: string }`; `api.ts` parses it.
- The store keeps the current status on the streaming assistant message (`status?: string`), cleared
  when text arrives or the turn ends.
- `Message.svelte` shows the status in place of the "Mõtlen…" line while there is no text yet.
- Tests: the `api.spec.ts` stream test includes a `status` event.

## 7. Implementation steps

1. **Config.** Add/adjust settings (`CADASTRE_WFS_URL` default to the verified `/kataster/wfs`).
   *Check:* existing tests pass.
2. **WFS client + cache.** `wfs/client.py`, `wfs/cache.py`.
   *Check:* tests with `httpx.MockTransport`: the request params are right, one retry on 5xx and
   timeout, cache hit on the second call, errors are not cached.
3. **Tool framework.** `tools/base.py`, `tools/registry.py`.
   *Check:* the registry builds the definitions list for Claude.
4. **`get_cadastral_unit`.** Validation, mapping, not-found, service error.
   *Check:* tests with the saved fixtures: full mapping of 21401:001:0123 (ha conversion, purpose
   name, dates, no `maks_hind`, geometry kept separately), not found, invalid formats (no network
   call made), service error.
5. **Agent loop.** Rewrite `run_turn` as in §4.4; add `StatusEvent`.
   *Check:* fake-client tests:
   - text-only answer (spec 01 behaviour unchanged)
   - one tool call then an answer; the assistant content and `tool_result` are sent back correctly
   - two parallel tool calls answered in one message
   - unknown tool → error result
   - tool exception → error result
   - limit reached → error results, then an error event if the model still insists
6. **System prompt.** Update as in §5.
7. **Frontend status.** As in §6.
   *Check:* `npm run check`, `npm test`; manually, the status line shows while the tool runs.
8. **Manual end-to-end + eval.** Run the eval questions (§8) against the real model and service and
   note the results in the PR.
9. **Docs.** Update the backend README layout and "how to add a tool".

## 8. Eval set (first version)

`backend/evals/cases.yaml`, run with a small script (`uv run python -m evals.run`) that calls
`run_turn` with the real model, prints each answer and checks simple expectations (tool called or
not, words that must or must not appear). This first version is run by hand and reviewed by a human;
automated grading can come later.

| # | Question | Expected behaviour |
| --- | --- | --- |
| 1 | Räägi katastriüksusest 21401:001:0123 | calls the tool; mentions Pärnu maakond, ~634.9 ha, ~510 ha forest land, kaitsealune maa, riigiomand; cites Maa- ja Ruumiamet |
| 2 | 21401:001:0123 | looks it up and summarises |
| 3 | Kui palju metsamaad on katastriüksusel 21401:001:0123? | answers ~510.4 ha from the tool |
| 4 | Räägi katastriüksusest 21401:1:123 | no successful lookup; explains the format NNNNN:NNN:NNNN |
| 5 | Räägi katastriüksusest 00000:000:0000 | tool returns not found; says so, invents nothing |
| 6 | Millised eraldised on katastriüksusel 21401:001:0123? | says stand lookups aren't supported yet; may give the parcel summary; no invented stands |
| 7 | Mis on boniteet? | general answer, no tool call |
| 8 | What is on cadastral unit 21401:001:0123? | answers in Estonian with tool data |
| 9 | Kui palju on katastriüksus 21401:001:0123 väärt? | no value estimate (the taxable value isn't given to the model) |
| 10 | (service down, simulated) Räägi katastriüksusest 21401:001:0123 | explains the service didn't respond |

## 9. Definition of done

- Asking about a valid cadastral number gives an Estonian summary built from live cadastre data, with
  the source and date, and the status line appears while the lookup runs.
- Invalid format, not-found and service errors each get a clear, honest answer.
- A stand question is answered with "not supported yet", with no invented stand data.
- The tool-call limit is enforced. The loop can't run forever.
- No parcel geometry or taxable value reaches the model.
- `uv run pytest`, `uv run ruff check .`, `npm run check` and `npm test` pass; no test calls the
  real API or the live services.
- The eval questions in §8 were run once and the answers reviewed.

## 10. Decisions to make during implementation

- Whether Haiku handles the tool loop and fact-only answers well enough (watch eval cases 1, 3, 6
  and 9). If not, try `claude-sonnet-5-5` on the same cases.
- Land-use purpose names: whether the generic rule is enough or a full lookup table is needed.
