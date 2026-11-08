# Spec 01: Basic chat (LLM only, no tools, no map)

> First implementation step towards [forest-chatbot-spec.md](../forest-chatbot-spec.md).
> Goal: a working end-to-end chat. The browser streams answers from Claude through the FastAPI backend.
> Claude answers general forestry questions in Estonian from its own knowledge. There is no registry data yet.

## 1. Goal

A user opens the web page, types a question ("Mis on kasvukohatüüp?"), and sees an Estonian answer stream in token by token. The conversation can continue over several turns. Everything goes through the backend; the browser never talks to Anthropic.

This step sets up the parts that later steps build on:
- the `/api/chat` SSE contract
- a UI-independent agent module that yields events
- the system prompt file
- the frontend's streaming chat panel

## 2. Scope

### In
- `POST /api/chat` endpoint that streams events over SSE.
- An agent module that calls Claude once per user turn (streaming) with a system prompt and the conversation history.
- System prompt (Estonian-only, forestry assistant, honest about not having parcel data yet).
- Structured JSON logging of each model call.
- Single-page chat UI: message list, input, streamed answer, Markdown rendering, error display.
- Chat history in browser memory only.
- Backend tests with a fake LLM client (no real API calls in tests).

### Out (later specs)
- Tools, registry data and the WFS client.
- The map panel.
- Docker / Docker Compose. This step runs locally with `fastapi dev` and `vite dev`.
- Eval set (comes with the tools, when there is something to evaluate against).
- Auth, persistence, rate limiting.

## 3. API contract

### Request
`POST /api/chat`, `Content-Type: application/json`

```json
{
  "messages": [
    { "role": "user", "content": "Mis on eraldis?" },
    { "role": "assistant", "content": "Eraldis on ..." },
    { "role": "user", "content": "Aga kvartal?" }
  ]
}
```

Validation (Pydantic), returns `422` on failure before anything streams:
- `messages` is non-empty and its last item has `role: "user"`.
- Roles are only `user` / `assistant` and they alternate, starting with `user`.
- `content` is a non-empty string, at most 4,000 characters.
- At most 40 messages. The limits live in config.

Text-only history is enough for this step. When tools arrive, the history format will need to carry tool blocks. That's a later spec's problem; keep the request model in one place so it is easy to change.

### Response
`Content-Type: text/event-stream`. Each event is `event: <type>\ndata: <json>\n\n`.

| Event | Data | When |
| --- | --- | --- |
| `text` | `{"delta": "..."}` | each text chunk from Claude |
| `error` | `{"message": "..."}` (Estonian, user-facing) | API error, refusal, missing API key, etc. The stream then ends with `done`. |
| `done` | `{}` | always last |

`status` and `map` from the main spec are not used yet. The frontend should ignore unknown event types so they can be added later without breaking it.

If `ANTHROPIC_API_KEY` is not set, the endpoint still returns a stream. It contains one `error` event ("API võti puudub serveri seadistuses.") and then `done`. The UI then shows the problem instead of a broken request.

## 4. Backend design

### Layout (new files)
```
backend/app/
  main.py               # include the chat router
  config.py             # + max_tokens, effort, history limits, log level
  logging.py            # JSON log formatter, setup function
  api/
    chat.py             # POST /api/chat: validate, call agent, encode SSE
  agent/
    events.py           # TextEvent, ErrorEvent, DoneEvent (Pydantic models)
    chat.py             # run_turn(messages, client) -> AsyncIterator[Event]
    prompts/
      system.md         # the system prompt, loaded once at startup
```

### Separation (from the main spec's key principles)
- `agent/` knows nothing about HTTP or SSE. `run_turn` takes the history and an Anthropic client, and yields event objects.
- `api/chat.py` is the only place that turns events into SSE text.
- The Anthropic client is created once (app lifespan) and injected via a FastAPI dependency. Tests override that dependency with a fake.

### LLM call
- Use the official SDK's async client: `AsyncAnthropic`, `client.messages.stream(...)`, `stream.text_stream`. Once the stream ends, use `get_final_message()` for `stop_reason` and `usage`.
- Model comes from config. **Default: `claude-haiku-5-5`** ($0.10 / $0.50 per million input / output tokens, for prompts up to 100K tokens). It's cheap and fast, which suits a general-knowledge chat. Switching to `claude-sonnet-5-5` ($2 / $10) or `claude-opus-5-5` ($4 / $20) is a one-line `.env` change. Revisit the choice once tools and an eval set exist.
- `output_config={"effort": "medium"}` by default (configurable). Medium is also Haiku 5.5's default, but send it explicitly so the setting is visible and stays the same if the model changes. Haiku 5.5 thinks adaptively by default; don't send a `thinking` parameter. Expect a short pause before the first text token.
- `max_tokens`: 8,000 (configurable).
- No `temperature` / `top_p`; current models reject them.
- **Refusals:** check `stop_reason` on the final message. On `"refusal"`, send an `error` event with a neutral Estonian message. Haiku 5.5 has no server-side refusal fallback, so this check is the whole handling.
- On `stop_reason == "max_tokens"`, send an `error` event saying the answer was cut short.
- **Errors:** catch the SDK's typed exceptions most-specific first (`AuthenticationError`, `RateLimitError`, `APIStatusError`, `APIConnectionError`). Map each to a short Estonian message and log the details. Never send raw exception text to the browser. The SDK already retries 429/5xx twice; don't add another retry layer.

### System prompt (`agent/prompts/system.md`)
Written in English (the model follows English instructions reliably), instructing Estonian output. Requirements for this step:
- Always answer in Estonian, even if the user writes in another language.
- Role: an assistant for Estonian private forest owners and forestry professionals. Explain concepts, terms and regulations in general terms.
- **No parcel data yet:** the bot can't look up cadastral units or stands. If the user gives a cadastral number or asks about a specific parcel, say that lookups are not supported yet. Never invent parcel facts.
- General knowledge only: no felling recommendations for a specific forest, no timber value estimates. For authoritative or current rules, point to Keskkonnaamet, Keskkonnaagentuur and register.metsad.ee.
- Say when it's unsure. Don't present uncertain legal details (e.g. exact felling-age limits) as fact.
- Keep answers short by default; Markdown is allowed (lists, tables, bold).
- Glossary of Estonian forestry terms, so the wording is correct: eraldis, kvartal, rinne, peapuuliik, enamuspuuliik, kasvukohatüüp, boniteet, täius, liitus, tagavara, metsateatis, raieküpsus, uuendusraie, harvendusraie, sanitaarraie, metsaregister, katastriüksus, katastritunnus.

Keep the prompt static: no timestamps or per-request content. That keeps it cacheable when tools make the prompt bigger later.

### Logging
`app/logging.py` sets up one JSON-lines logger on stdout. For each model call, log one record with:
- `event: "llm_call"`, `model`, `duration_ms`
- `input_tokens`, `output_tokens`, `stop_reason`
- `message_count` (history length)
- `error` (if any)

Don't log message content by default. Add a `LOG_MESSAGE_CONTENT=false` flag for debugging.

### Config additions (`.env.example` too)
`ANTHROPIC_MODEL=claude-haiku-5-5`, `ANTHROPIC_EFFORT=medium`, `ANTHROPIC_MAX_TOKENS=8000`, `CHAT_MAX_MESSAGES=40`, `CHAT_MAX_MESSAGE_CHARS=4000`, `LOG_LEVEL=INFO`, `LOG_MESSAGE_CONTENT=false`.

## 5. Frontend design

### Dev wiring
- `vite.config.ts`: `server.proxy` sends `/api` to `http://localhost:8000`. The browser only sees one origin, so no CORS is needed.
- The backend URL for the proxy comes from an env var (`BACKEND_URL`, default `http://localhost:8000`) so Docker can override it later.

### Layout
One page (`src/routes/+page.svelte`), full height:
- **Header:** app name ("Metsaandmete abiline"), a "Uus vestlus" button that clears the history.
- **Message list:** user messages right-aligned, assistant messages left-aligned and rendered as Markdown (Tailwind `prose`). Auto-scroll to the bottom while streaming.
- **Input:** textarea; Enter sends, Shift+Enter adds a new line. Disabled while an answer streams; a "Peata" (stop) button aborts the request.
- **Empty state:** short intro text plus 2–3 example questions as clickable chips.
- All UI text in Estonian.

Leave room on the right for the map (e.g. a centred chat column with a max width). The two-panel layout comes with the map spec.

### Code structure
```
frontend/src/lib/
  chat/
    sse.ts              # parse an SSE byte stream into {event, data} objects
    sse.spec.ts         # unit tests for the parser
    api.ts              # streamChat(messages, signal): AsyncIterable<ChatEvent>
    types.ts            # ChatMessage, ChatEvent
    store.svelte.ts     # chat state ($state): messages, streaming flag, error; send(), stop(), reset()
  components/
    ChatPanel.svelte
    MessageList.svelte
    Message.svelte      # renders Markdown for assistant messages
    ChatInput.svelte
```

### Streaming
- `EventSource` only supports GET, so use `fetch` + `response.body.getReader()` + a small SSE parser (`sse.ts`). Write and test the parser by hand rather than adding a dependency. It must handle events split across chunks.
- On `text`, append the delta to the current assistant message. On `error`, show the message in the chat (styled as an error) and keep it out of the history sent back to the backend. On `done`, finish.
- Abort with an `AbortController` for the stop button. A partial answer stays visible and is kept in the history.
- A non-2xx response (e.g. 422) shows a generic error.

### Markdown
`marked` to parse and `DOMPurify` to sanitise before `{@html}`. Model output is untrusted, so never render it unsanitised. Re-render the whole message on each delta. That's fine at chat sizes.

## 6. Implementation steps

Each step is small and ends in something you can check.

1. **Config + logging.** Add the new settings and `.env.example` entries. Add `app/logging.py` and call it at startup.
   *Check:* `uv run pytest` passes; startup prints JSON logs.
2. **Events + SSE encoding.** `agent/events.py` with the three event models, and a `to_sse(event) -> str` helper in `api/`.
   *Check:* unit test for the SSE string format.
3. **Request model + validation.** Pydantic models for the chat request with the rules in §3.
   *Check:* unit tests for valid history, wrong last role, non-alternating roles, too long, too many.
4. **System prompt.** Write `agent/prompts/system.md` and a loader that reads it once.
   *Check:* test that it loads and is non-empty.
5. **Agent `run_turn`.** Stream from Claude, yield `TextEvent`s, then a final `DoneEvent`. Map refusals, `max_tokens` and SDK errors to `ErrorEvent`, and log the call.
   *Check:* tests with a fake client covering a normal stream, a refusal, a `max_tokens` cutoff and an API error.
6. **`POST /api/chat` endpoint.** Wire request → `run_turn` → `StreamingResponse`. Handle the missing-key case. Inject the client via a dependency.
   *Check:* `TestClient` test with the fake client asserts the SSE output. Then a manual test with a real key:
   `curl -N -X POST localhost:8000/api/chat -H "Content-Type: application/json" -d '{"messages":[{"role":"user","content":"Mis on eraldis?"}]}'`
7. **Frontend cleanup + proxy.** Remove the template examples (`vitest-examples`, welcome page). Add the Vite proxy and install `marked` and `dompurify`.
   *Check:* `npm run check` passes; `fetch('/api/health')` works from the dev page.
8. **SSE parser + API client.** `sse.ts`, `api.ts`, `types.ts`, with parser unit tests (split chunks, multiple events per chunk, unknown event types).
   *Check:* `npm test` passes.
9. **Chat state + components.** `store.svelte.ts` and the four components; static rendering first, then wire up streaming.
   *Check:* manual: ask a question, the answer streams in, a follow-up question uses the context.
10. **Polish.** Empty state with example questions, stop button, "Uus vestlus", error display, auto-scroll, narrow-screen layout.
    *Check:* manual pass through the checks in §7.
11. **Docs.** Update `backend/README.md` and add a root `README.md`: how to run both servers locally.

## 7. Definition of done

- With `ANTHROPIC_API_KEY` in `backend/.env`, `uv run fastapi dev app/main.py` plus `npm run dev` gives a working chat at `http://localhost:5173`.
- A forestry question in Estonian gets a streamed Estonian answer rendered as Markdown.
- A question in English still gets an Estonian answer.
- A follow-up question uses the earlier conversation.
- Asking about a cadastral number (e.g. "Räägi katastriüksusest 12345:678:9012") gives an honest "not supported yet" answer with no invented data.
- Stopping mid-answer works, and the chat stays usable.
- A missing or invalid API key, or the backend being down, shows a clear Estonian error in the UI.
- Each model call writes one JSON log line with token counts and duration.
- `uv run pytest`, `uv run ruff check .`, `npm run check` and `npm test` pass. No test calls the real API.

## 8. Decisions to make during implementation

- Effort level: start at `medium`. Try `low` if answers are slow to start, and `high` if they feel shallow; note the latency difference.
- Whether Haiku's Estonian is good enough. If the wording or terminology is clearly off, compare with `claude-sonnet-5-5` on the same questions.
