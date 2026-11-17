# Sookurg

A chatbot that answers questions about Estonian forests, in Estonian. The goal is to answer
questions about a specific land parcel and its forest stands from live public registry data;
see [forest-chatbot-spec.md](forest-chatbot-spec.md). Implementation goes in small steps, each
described in [specs/](specs/).

Current state ([spec 06](specs/06-chat-history.md)): a streaming chat that answers general
forestry questions and, through tools, looks up a cadastral unit by its number in the live
cadastre (Maa- ja Ruumiamet) and its forest stands and their species composition in the forest
register (Keskkonnaagentuur). After a lookup, the "Näita kaardil" button opens a map panel next
to the chat with the parcel boundary, its stands (the "Eraldised" checkbox) and the stand being
discussed highlighted, on Maa- ja Ruumiamet basemaps. Geometry goes to the browser only, never to
the model.

Users can create an account (email and password) and log in. A logged-in user's chats are saved
in Postgres, turn by turn, with their sources lines and map: a sidebar lists them by date, and
they can be reopened at `/c/<id>`, continued, renamed, searched and deleted. Without logging in
the chat works as before, in memory only. If Postgres is down, the app still starts and the
anonymous chat keeps working.

| Folder | What |
| --- | --- |
| [backend/](backend/) | FastAPI + Anthropic SDK. `POST /api/chat` streams the answer as Server-Sent Events; `GET /api/map/stands/{cadastral_id}` serves stand polygons to the map; `/api/auth/*` and `/api/conversations` handle accounts and saved chats (Postgres, SQLAlchemy, Alembic). |
| [frontend/](frontend/) | SvelteKit chat UI with an OpenLayers map panel and a chat history sidebar. The dev server proxies `/api` to the backend; the browser loads only the basemap tiles from outside. |
| [docker-compose.yml](docker-compose.yml) | Postgres for local development (only the database runs in Docker). |

## Run locally

Needs [uv](https://docs.astral.sh/uv/), Node.js and Docker.

```sh
# Postgres on localhost:5432 (databases `sookurg` and `sookurg_test`, user and password `sookurg`;
# local development only)
docker compose up -d db

# Terminal 1: backend on http://localhost:8000
cd backend
uv sync
cp .env.example .env        # set ANTHROPIC_API_KEY
uv run alembic upgrade head # create or update the tables; not run automatically
uv run fastapi dev app/main.py

# Terminal 2: frontend on http://localhost:5173
cd frontend
npm install
npm run dev
```

If the backend runs elsewhere, set `BACKEND_URL` for the frontend dev server
(default `http://localhost:8000`). The database URL is `DATABASE_URL` in `backend/.env`; the
default matches `docker-compose.yml`.

## Checks

```sh
cd backend  && uv run pytest && uv run ruff check . && uv run ruff format --check .
cd frontend && npm run check && npm run lint && npm test
```

`uv run pytest` needs no running services: the API tests use in-memory fakes for the database.
The repository contract tests and the migration smoke test also run against Postgres when
`TEST_DATABASE_URL` points to the test database (they are skipped otherwise):

```sh
cd backend
TEST_DATABASE_URL=postgresql+asyncpg://sookurg:sookurg@localhost:5432/sookurg_test uv run pytest
```
