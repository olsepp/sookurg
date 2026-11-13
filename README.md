# Sookurg

A chatbot that answers questions about Estonian forests, in Estonian. The goal is to answer
questions about a specific land parcel and its forest stands from live public registry data;
see [forest-chatbot-spec.md](forest-chatbot-spec.md). Implementation goes in small steps, each
described in [specs/](specs/).

Current state ([spec 04](specs/04-map.md)): a streaming chat that answers general forestry
questions and, through tools, looks up a cadastral unit by its number in the live cadastre
(Maa- ja Ruumiamet) and its forest stands and their species composition in the forest register
(Keskkonnaagentuur). After a lookup, the "Näita kaardil" button opens a map panel next to the chat
with the parcel boundary, its stands (the "Eraldised" checkbox) and the stand being discussed
highlighted, on Maa- ja Ruumiamet basemaps. Geometry goes to the browser only, never to the model.

| Folder | What |
| --- | --- |
| [backend/](backend/) | FastAPI + Anthropic SDK. `POST /api/chat` streams the answer as Server-Sent Events; `GET /api/map/stands/{cadastral_id}` serves stand polygons to the map. |
| [frontend/](frontend/) | SvelteKit chat UI with an OpenLayers map panel. The dev server proxies `/api` to the backend; the browser loads only the basemap tiles from outside. |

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
