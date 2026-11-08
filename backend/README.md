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

The response is a Server-Sent Events stream: `text` events (`{"delta": "..."}`), an optional
`error` event (`{"message": "..."}`), and always a final `done` event.

## Layout

```
app/
  main.py            # app, lifespan (logging, Anthropic client), routers
  config.py          # settings from .env
  logging.py         # JSON-lines logging
  api/chat.py        # POST /api/chat: validation + SSE encoding
  agent/             # UI-independent: yields events, knows nothing about HTTP
    chat.py          # run_turn(): one streamed Claude call
    events.py        # TextEvent, ErrorEvent, DoneEvent
    messages.py      # ChatRequest / ChatMessage + history validation
    prompts/system.md
```
