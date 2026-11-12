# Sookurg

A chatbot that answers questions about Estonian forests, in Estonian. The goal is to answer
questions about a specific land parcel and its forest stands from live public registry data;
see [forest-chatbot-spec.md](forest-chatbot-spec.md). Implementation goes in small steps, each
described in [specs/](specs/).

Current state ([spec 02](specs/02-cadastral-unit-tool.md)): a streaming chat that answers general
forestry questions, and looks up a cadastral unit by its number in the live cadastre
(Maa- ja Ruumiamet) through a tool. Forest stands and the map come in later specs.

| Folder | What |
| --- | --- |
| [backend/](backend/) | FastAPI + Anthropic SDK. `POST /api/chat` streams the answer as Server-Sent Events. |
| [frontend/](frontend/) | SvelteKit chat UI. The dev server proxies `/api` to the backend. |

## Run locally

Needs [uv](https://docs.astral.sh/uv/) and Node.js.

```sh
# Terminal 1: backend on http://localhost:8000
cd backend
uv sync
cp .env.example .env        # set ANTHROPIC_API_KEY
uv run fastapi dev app/main.py

# Terminal 2: frontend on http://localhost:5173
cd frontend
npm install
npm run dev
```

If the backend runs elsewhere, set `BACKEND_URL` for the frontend dev server
(default `http://localhost:8000`).

## Checks

```sh
cd backend  && uv run pytest && uv run ruff check . && uv run ruff format --check .
cd frontend && npm run check && npm run lint && npm test
```
